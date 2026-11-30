package dev.sacal.sacherd.ssh

import net.schmizz.keepalive.KeepAliveProvider
import net.schmizz.keepalive.KeepAliveRunner
import net.schmizz.sshj.DefaultConfig
import net.schmizz.sshj.SSHClient
import net.schmizz.sshj.common.Buffer
import net.schmizz.sshj.connection.channel.direct.Session
import net.schmizz.sshj.transport.TransportException
import net.schmizz.sshj.transport.verification.HostKeyVerifier
import net.schmizz.sshj.userauth.UserAuthException
import net.schmizz.sshj.userauth.keyprovider.KeyProvider
import net.schmizz.sshj.userauth.password.PasswordFinder
import net.schmizz.sshj.userauth.password.Resource
import java.io.IOException
import java.security.PublicKey
import java.util.concurrent.Executors
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.concurrent.thread

/**
 * One SSH connection running one command (exec channel, no PTY). Plain JVM code (sshj + OkHttp), no Android
 * API, so it also runs in a JVM test. Callbacks come from background threads, in order per stream.
 */
class SshConnection(
  private val opts: Options,
  private val onData: (ByteArray) -> Unit,
  private val onClose: (String) -> Unit,
) {
  data class Options(
    val host: String,
    val port: Int,
    val user: String,
    val command: String,
    val transport: String, // "ssh" | "cloudflare"
    val cfHostname: String?,
    val hostKey: String?,
    val privateKey: String,
    val passphrase: String?,
    val cfClientId: String?,
    val cfClientSecret: String?,
    /** tests only: WebSocket URL instead of https://<cfHostname>/ */
    val cfUrl: String? = null,
    /** whole connect (TCP/WebSocket + handshake + auth + exec) must finish within this */
    val connectTimeoutMs: Long = 20_000,
    /** keepalive@openssh.com every N s; `keepaliveMissed` unanswered in a row = dead link */
    val keepaliveSeconds: Int = 20,
    val keepaliveMissed: Int = 2,
  )

  private val started = AtomicBoolean(false)
  private val finished = AtomicBoolean(false)
  private val timedOut = AtomicBoolean(false)
  private val writes = LinkedBlockingQueue<ByteArray>()
  private val stderrTail = StringBuilder()
  @Volatile private var ssh: SSHClient? = null
  @Volatile private var session: Session? = null
  @Volatile private var cmd: Session.Command? = null
  @Volatile private var tunnel: CfTunnel? = null

  private class Verifier(private val expected: String?) : HostKeyVerifier {
    @Volatile var seen: String? = null
    @Volatile var mismatch = false

    override fun verify(hostname: String, port: Int, key: PublicKey): Boolean {
      val fp = OpenSshKeys.fingerprint(Buffer.PlainBuffer().putPublicKey(key).compactData)
      seen = fp
      if (expected != null && expected != fp) {
        mismatch = true
        return false
      }
      return true
    }

    override fun findExistingAlgorithms(hostname: String, port: Int): List<String> = emptyList()
  }

  /** Blocking. Returns the host key fingerprint once the command runs; throws SshException.
   *  The whole connect is bounded by `connectTimeoutMs`: past it everything is torn down ("net: connect timed out"). */
  fun open(): String {
    val watchdog = TIMER.schedule({
      if (!started.get() && timedOut.compareAndSet(false, true)) cleanup()
    }, opts.connectTimeoutMs, TimeUnit.MILLISECONDS)
    try {
      val fp = doOpen()
      if (timedOut.get()) throw SshException("net", "connect timed out")
      return fp
    } catch (e: Throwable) {
      cleanup()
      if (timedOut.get()) throw SshException("net", "connect timed out", e)
      throw when (e) {
        is SshException -> e
        is UserAuthException -> SshException("auth", "key refused for ${opts.user} (${e.message})", e)
        is IOException -> SshException("net", "${e.message ?: e.javaClass.simpleName}", e)
        else -> SshException("net", "${e.javaClass.simpleName}: ${e.message}", e)
      }
    } finally {
      watchdog.cancel(false)
    }
  }

  private fun doOpen(): String {
    Crypto.install()
    val config = DefaultConfig()
    // keepalive@openssh.com requests the server must answer (the default HEARTBEAT only sends IGNORE: no detection)
    config.keepAliveProvider = KeepAliveProvider.KEEP_ALIVE
    val client = SSHClient(config)
    ssh = client
    val keys = loadKeys(client)

    var host = opts.host
    var port = opts.port
    if (opts.transport == "cloudflare") {
      val t = CfTunnel(opts.cfHostname ?: "", opts.cfClientId ?: "", opts.cfClientSecret ?: "", opts.cfUrl)
      tunnel = t
      port = t.open()
      host = "127.0.0.1"
    }

    val verifier = Verifier(opts.hostKey)
    client.addHostKeyVerifier(verifier)
    client.connectTimeout = 15_000
    // sshj starts the keepalive thread in connect() only when the interval is already set
    client.connection.keepAlive.keepAliveInterval = opts.keepaliveSeconds
    (client.connection.keepAlive as? KeepAliveRunner)?.maxAliveCount = opts.keepaliveMissed
    try {
      client.connect(host, port)
    } catch (e: TransportException) {
      if (verifier.mismatch) {
        throw SshException("hostkey", "host key is ${verifier.seen}, expected ${opts.hostKey}", e)
      }
      throw SshException("net", "SSH handshake failed (${e.message})", e)
    } catch (e: IOException) {
      throw SshException("net", "cannot reach ${opts.host}:${opts.port} (${e.message ?: e.javaClass.simpleName})", e)
    }
    if (timedOut.get()) throw SshException("net", "connect timed out")

    try {
      client.authPublickey(opts.user, keys)
    } catch (e: UserAuthException) {
      throw SshException("auth", "key refused for ${opts.user}", e)
    }

    if (timedOut.get()) throw SshException("net", "connect timed out")
    val s = client.startSession()
    session = s
    val c = s.exec(opts.command)
    cmd = c
    started.set(true)

    thread(name = "sacherd-ssh-err", isDaemon = true) { drainStderr(c) }
    thread(name = "sacherd-ssh-write", isDaemon = true) { writeLoop(c) }
    thread(name = "sacherd-ssh-read", isDaemon = true) { readLoop(c) }
    return verifier.seen ?: ""
  }

  private fun loadKeys(client: SSHClient): KeyProvider {
    val container = OpenSshKeys.parse(opts.privateKey) // clear error for non-OpenSSH text
    if (container.encrypted && opts.passphrase.isNullOrEmpty()) {
      throw SshException("auth", "the key is protected by a passphrase")
    }
    val finder = object : PasswordFinder {
      override fun reqPassword(resource: Resource<*>?): CharArray? = opts.passphrase?.toCharArray()
      override fun shouldRetry(resource: Resource<*>?) = false
    }
    val kp = client.loadKeys(OpenSshKeys.normalize(opts.privateKey), null, finder)
    try {
      kp.private // decrypt now: wrong passphrase is an auth error before any network
    } catch (e: Exception) {
      val why = if (container.encrypted) "wrong passphrase" else "cannot read the ${container.keyType} key"
      throw SshException("auth", "$why (${e.message})", e)
    }
    return kp
  }

  private fun readLoop(c: Session.Command) {
    var reason: String? = null
    val buf = ByteArray(64 * 1024)
    try {
      val input = c.inputStream
      while (true) {
        val n = input.read(buf)
        if (n < 0) break
        var total = n
        // coalesce what is already here into one event
        while (total < buf.size && input.available() > 0) {
          val m = input.read(buf, total, buf.size - total)
          if (m <= 0) break
          total += m
        }
        if (total > 0) onData(buf.copyOf(total))
      }
    } catch (e: Exception) {
      reason = dropReason(e)
    }
    finish(reason ?: exitReason(c))
  }

  /** sshj's keepalive kills the transport with "Did not receive any keep-alive response ..." */
  private fun dropReason(e: Throwable): String {
    var t: Throwable? = e
    while (t != null) {
      if (t.message?.contains("keep-alive") == true) return "net: keepalive timeout"
      t = t.cause
    }
    return "net: connection dropped (${e.message ?: e.javaClass.simpleName})"
  }

  private fun exitReason(c: Session.Command): String {
    try { c.join(3, TimeUnit.SECONDS) } catch (_: Exception) {}
    val status = c.exitStatus
    val err = synchronized(stderrTail) { stderrTail.toString().trim().lines().lastOrNull { it.isNotBlank() } }
    val base = if (status != null) "exit $status" else "net: connection closed"
    return if (err.isNullOrBlank()) base else "$base: $err"
  }

  private fun drainStderr(c: Session.Command) {
    val buf = ByteArray(4096)
    try {
      val input = c.errorStream
      while (true) {
        val n = input.read(buf)
        if (n < 0) break
        synchronized(stderrTail) {
          stderrTail.append(String(buf, 0, n, Charsets.UTF_8))
          if (stderrTail.length > 2048) stderrTail.delete(0, stderrTail.length - 2048)
        }
      }
    } catch (_: Exception) {
    }
  }

  private fun writeLoop(c: Session.Command) {
    try {
      val out = c.outputStream
      while (true) {
        val first = writes.take()
        if (first === STOP) break
        out.write(first)
        // batch whatever else is queued, then one flush
        while (true) {
          val next = writes.poll() ?: break
          if (next === STOP) { out.flush(); return }
          out.write(next)
        }
        out.flush()
      }
    } catch (e: Exception) {
      finish("net: write failed (${e.message ?: e.javaClass.simpleName})")
    }
  }

  fun write(bytes: ByteArray) {
    if (!finished.get() && bytes.isNotEmpty()) writes.put(bytes)
  }

  /** Close from the app side; onClose("closed") follows. */
  fun close() {
    if (!started.get()) {
      cleanup()
      return
    }
    finish("closed")
  }

  private fun finish(reason: String) {
    if (!finished.compareAndSet(false, true)) return
    if (started.get()) onClose(reason)
    thread(name = "sacherd-ssh-close", isDaemon = true) { cleanup() }
  }

  private fun cleanup() {
    writes.put(STOP)
    try { cmd?.close() } catch (_: Exception) {}
    try { session?.close() } catch (_: Exception) {}
    try { ssh?.disconnect() } catch (_: Exception) {}
    try { tunnel?.close() } catch (_: Exception) {}
  }

  companion object {
    private val STOP = ByteArray(0)
    private val TIMER = Executors.newSingleThreadScheduledExecutor { r ->
      Thread(r, "sacherd-ssh-timer").apply { isDaemon = true }
    }
  }
}
