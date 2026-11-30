// JVM checks of the Android SSH code against a throwaway local sshd (see run.sh). Exit 1 on any failure.
// args: <sshd port> <sshd host key SHA256 fp> <dir with user / enc / ecdsa / rsa keys> <user>

import dev.sacal.sacherd.ssh.KeyCheck
import dev.sacal.sacherd.ssh.OpenSshKeys
import dev.sacal.sacherd.ssh.SshConnection
import dev.sacal.sacherd.ssh.SshException
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okio.ByteString
import okio.ByteString.Companion.toByteString
import java.io.File
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

var failures = 0

fun check(name: String, ok: Boolean, detail: String = "") {
  println((if (ok) "ok   " else "FAIL ") + name + if (detail.isEmpty()) "" else " -> $detail")
  if (!ok) failures++
}

fun expectError(name: String, prefix: String, block: () -> Unit) {
  try {
    block()
    check(name, false, "no error")
  } catch (e: SshException) {
    check(name, e.message!!.startsWith(prefix), e.message!!)
  }
}

class Session(o: SshConnection.Options) {
  val out = StringBuilder()
  var bytes = 0L
  val closed = LinkedBlockingQueue<String>()
  val conn = SshConnection(o, onData = { b -> synchronized(out) { bytes += b.size; if (out.length < 4096) out.append(String(b)) } }, onClose = { closed.put(it) })
  val fingerprint: String = conn.open()
  fun waitFor(n: Long, seconds: Long = 15): Boolean {
    val end = System.nanoTime() + seconds * 1_000_000_000
    while (System.nanoTime() < end) {
      if (synchronized(out) { bytes } >= n) return true
      Thread.sleep(10)
    }
    return false
  }
  fun text() = synchronized(out) { out.toString() }
}

fun main(args: Array<String>) {
  val port = args[0].toInt()
  val hostFp = args[1]
  val dir = File(args[2])
  val user = args[3]
  fun key(n: String) = File(dir, n).readText()
  fun opts(k: String = key("user"), command: String = "cat", p: Int = port) =
    SshConnection.Options("127.0.0.1", p, user, command, "ssh", null, null, k, null, null, null)

  // keys
  val (priv, pub) = OpenSshKeys.generateEd25519("phone")
  val genFile = File(dir, "gen").apply { writeText(priv); setReadable(false, false); setReadable(true, true) }
  val fromKeygen = ProcessBuilder("ssh-keygen", "-y", "-f", genFile.path).start().inputStream.bufferedReader().readText().trim()
  check("generated key accepted by ssh-keygen", fromKeygen == pub, pub)
  check("publicKeyOf(generated)", KeyCheck.publicKeyOf(priv, null) == pub)
  check("publicKeyOf(encrypted, right passphrase)",
    KeyCheck.publicKeyOf(key("enc"), "test-pass") == key("enc.pub").trim().split(" ").take(2).joinToString(" "))
  expectError("publicKeyOf(encrypted, wrong passphrase)", "auth: ") { KeyCheck.publicKeyOf(key("enc"), "nope") }

  // exec over plain TCP
  val hello = "{\"jsonrpc\":\"2.0\",\"id\":0,\"method\":\"hello\"}\n"
  Session(opts()).apply {
    check("host key fingerprint = ssh-keygen -lf", fingerprint == hostFp, fingerprint)
    conn.write(hello.toByteArray())
    check("stdin -> stdout echo", waitFor(hello.length.toLong()) && text() == hello)
    conn.close()
    check("close reason", closed.poll(5, TimeUnit.SECONDS) == "closed")
  }
  Session(opts(command = "echo oops >&2; exit 3")).apply {
    check("exit code + stderr", closed.poll(10, TimeUnit.SECONDS) == "exit 3: oops")
  }
  val t0 = System.nanoTime()
  Session(opts(command = "head -c 8388608 /dev/zero")).apply {
    val done = waitFor(8388608, 30)
    val ms = (System.nanoTime() - t0) / 1_000_000
    check("8 MB through exec", done, "${bytes} bytes in $ms ms")
    closed.poll(5, TimeUnit.SECONDS)
  }
  expectError("wrong host key", "hostkey: ") { SshConnection(opts().copy(hostKey = "SHA256:AAAA"), {}, {}).open() }
  Session(opts().copy(hostKey = hostFp)).apply { check("saved host key accepted", fingerprint == hostFp); conn.close() }
  expectError("key not authorized", "auth: ") { SshConnection(opts(priv), {}, {}).open() }
  expectError("encrypted key, no passphrase", "auth: ") { SshConnection(opts(key("enc")), {}, {}).open() }
  expectError("encrypted key, wrong passphrase", "auth: ") { SshConnection(opts(key("enc")).copy(passphrase = "nope"), {}, {}).open() }
  for ((name, k, pass) in listOf(Triple("encrypted ed25519", "enc", "test-pass"), Triple("ecdsa", "ecdsa", null), Triple("rsa (rsa-sha2)", "rsa", null))) {
    try {
      Session(opts(key(k), "echo hi").copy(passphrase = pass)).apply { check("auth with $name", waitFor(3) && text() == "hi\n"); closed.poll(5, TimeUnit.SECONDS) }
    } catch (e: SshException) {
      check("auth with $name", false, e.message!!)
    }
  }
  expectError("nothing listening", "net: ") { SshConnection(opts(p = 1), {}, {}).open() }

  // connect timeout: TCP accepts, server never speaks
  val silent = ServerSocket(0, 5, InetAddress.getByName("127.0.0.1"))
  val held = mutableListOf<Socket>()
  thread(isDaemon = true) { while (true) held += silent.accept() }
  val c0 = System.nanoTime()
  expectError("connect timeout", "net: connect timed out") {
    SshConnection(opts(p = silent.localPort).copy(connectTimeoutMs = 2000), {}, {}).open()
  }
  check("connect timeout fires on time", (System.nanoTime() - c0) / 1_000_000 < 5000, "${(System.nanoTime() - c0) / 1_000_000} ms")

  // keepalive: freeze the server side of one connection, expect "net: keepalive timeout"
  val sshdPid = File(dir, "sshd.pid").readText().trim().toLong()
  val before = ProcessHandle.of(sshdPid).get().descendants().map { it.pid() }.toList().toSet()
  Session(opts(command = "sleep 120").copy(keepaliveSeconds = 1, keepaliveMissed = 2)).apply {
    Thread.sleep(500)
    val mine = ProcessHandle.of(sshdPid).get().descendants().map { it.pid() }.toList().filter { it !in before }
    mine.forEach { ProcessBuilder("kill", "-STOP", "$it").start().waitFor() }
    val k0 = System.nanoTime()
    val reason = closed.poll(20, TimeUnit.SECONDS)
    check("dead link -> keepalive timeout", reason == "net: keepalive timeout", "$reason after ${(System.nanoTime() - k0) / 1_000_000} ms (froze ${mine.size} sshd processes)")
    mine.forEach { ProcessBuilder("kill", "-KILL", "$it").start().waitFor() }
  }

  // Cloudflare path: a local WebSocket server doing what cloudflared does on the far side (WS <-> TCP)
  val server = MockWebServer()
  server.enqueue(MockResponse().withWebSocketUpgrade(object : WebSocketListener() {
    @Volatile var sock: Socket? = null
    override fun onOpen(webSocket: WebSocket, response: Response) {
      val s = Socket("127.0.0.1", port); sock = s
      thread(isDaemon = true) {
        try {
          val buf = ByteArray(32768); val inp = s.getInputStream()
          while (true) { val n = inp.read(buf); if (n < 0) break; webSocket.send(buf.toByteString(0, n)) }
        } catch (_: Exception) {}
        webSocket.close(1000, null)
      }
    }
    override fun onMessage(webSocket: WebSocket, bytes: ByteString) { try { sock?.getOutputStream()?.write(bytes.toByteArray()) } catch (_: Exception) {} }
    override fun onClosing(webSocket: WebSocket, code: Int, reason: String) { sock?.close() }
  }))
  server.enqueue(MockResponse().setResponseCode(403))
  server.enqueue(MockResponse().setResponseCode(302).setHeader("Location", "https://login.example/"))
  server.start()
  val url = server.url("/").toString()
  fun cf() = opts().copy(transport = "cloudflare", cfHostname = "server-1.example", cfClientId = "id", cfClientSecret = "secret", cfUrl = url)
  Session(cf()).apply {
    conn.write(hello.toByteArray())
    check("ssh inside websocket: echo", waitFor(hello.length.toLong()) && text() == hello)
    check("ssh inside websocket: host key", fingerprint == hostFp)
    conn.close()
  }
  val req = server.takeRequest()
  check("service token headers", req.getHeader("Cf-Access-Client-Id") == "id" && req.getHeader("Cf-Access-Client-Secret") == "secret")
  expectError("access 403", "cf: ") { SshConnection(cf(), {}, {}).open() }
  expectError("access 302", "cf: ") { SshConnection(cf(), {}, {}).open() }
  try { server.shutdown() } catch (_: Exception) {}

  println(if (failures == 0) "ALL OK" else "$failures FAILED")
  System.exit(if (failures == 0) 0 else 1)
}
