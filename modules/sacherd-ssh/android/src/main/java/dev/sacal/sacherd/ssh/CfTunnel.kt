package dev.sacal.sacherd.ssh

import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.CountDownLatch
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

/**
 * SSH inside Cloudflare Access, like `cloudflared access ssh --hostname X --service-token-id .. --service-token-secret ..`:
 * wss://<hostname> with the service token headers, then binary WebSocket messages carry the raw SSH TCP bytes.
 * sshj needs a socket, so this listens on 127.0.0.1:<random>, takes one connection and pipes it to the WebSocket.
 */
class CfTunnel(
  private val hostname: String,
  private val clientId: String,
  private val clientSecret: String,
  /** tests only: e.g. http://127.0.0.1:<port>/ */
  private val urlOverride: String? = null,
) {
  private val http = OkHttpClient.Builder()
    .connectTimeout(15, TimeUnit.SECONDS)
    .readTimeout(0, TimeUnit.MILLISECONDS)
    .writeTimeout(30, TimeUnit.SECONDS)
    .pingInterval(20, TimeUnit.SECONDS)
    .followRedirects(false) // Access answers a bad token with a redirect to its login page: see it, don't follow it
    .followSslRedirects(false)
    .build()

  private val inbound = LinkedBlockingQueue<ByteArray>()
  @Volatile private var ws: WebSocket? = null
  @Volatile private var server: ServerSocket? = null
  @Volatile private var socket: Socket? = null
  @Volatile private var closed = false
  private val opened = CountDownLatch(1)

  /** Opens the WebSocket (blocking) and returns the local port sshj connects to. */
  fun open(): Int {
    var failure: SshException? = null
    val url = urlOverride ?: "https://" + hostname.removePrefix("https://").removePrefix("wss://").trimEnd('/') + "/"
    val request = Request.Builder()
      .url(url)
      .header("Cf-Access-Client-Id", clientId)
      .header("Cf-Access-Client-Secret", clientSecret)
      .build()

    ws = http.newWebSocket(request, object : WebSocketListener() {
      override fun onOpen(webSocket: WebSocket, response: Response) {
        opened.countDown()
      }

      override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
        inbound.put(bytes.toByteArray())
      }

      override fun onMessage(webSocket: WebSocket, text: String) {
        inbound.put(text.toByteArray(Charsets.UTF_8))
      }

      override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
        webSocket.close(1000, null)
        inbound.put(EOF)
      }

      override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
        inbound.put(EOF)
      }

      override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
        if (opened.count > 0) {
          failure = classify(t, response)
          opened.countDown()
        } else {
          inbound.put(EOF)
        }
      }
    })

    if (!opened.await(20, TimeUnit.SECONDS)) {
      close()
      throw SshException("net", "timed out opening wss://$hostname")
    }
    failure?.let { close(); throw it }
    if (closed) throw SshException("net", "closed while opening wss://$hostname")

    val srv = ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"))
    server = srv
    thread(name = "sacherd-cf-accept", isDaemon = true) {
      try {
        srv.soTimeout = 20_000
        val s = srv.accept()
        socket = s
        s.tcpNoDelay = true
        try { srv.close() } catch (_: Exception) {}
        if (closed) { s.close(); return@thread }
        thread(name = "sacherd-cf-down", isDaemon = true) { pumpDown(s) }
        pumpUp(s)
      } catch (e: Exception) {
        close()
      }
    }
    return srv.localPort
  }

  /** local socket -> WebSocket */
  private fun pumpUp(s: Socket) {
    val buf = ByteArray(32 * 1024)
    try {
      val input = s.getInputStream()
      while (true) {
        val n = input.read(buf)
        if (n < 0) break
        if (n == 0) continue
        if (ws?.send(buf.toByteString(0, n)) != true) break
      }
    } catch (_: Exception) {
    }
    close()
  }

  /** WebSocket -> local socket */
  private fun pumpDown(s: Socket) {
    try {
      val out = s.getOutputStream()
      while (true) {
        val chunk = inbound.take()
        if (chunk === EOF) break
        out.write(chunk)
        out.flush()
      }
    } catch (_: Exception) {
    }
    close()
  }

  fun close() {
    if (closed) return
    closed = true
    opened.countDown() // wake open() when the connect watchdog closes us
    ws?.close(1000, null)
    try { socket?.close() } catch (_: Exception) {}
    try { server?.close() } catch (_: Exception) {}
    inbound.put(EOF)
    http.dispatcher.executorService.shutdown()
  }

  companion object {
    private val EOF = ByteArray(0)

    fun classify(t: Throwable, response: Response?): SshException {
      val code = response?.code
      response?.close()
      return when {
        code == 401 || code == 403 ->
          SshException("cf", "Cloudflare Access refused the service token (HTTP $code)", t)
        code != null && code in 300..399 ->
          SshException("cf", "Cloudflare Access sent its login page (HTTP $code): service token not accepted", t)
        code != null -> SshException("net", "WebSocket upgrade failed (HTTP $code)", t)
        else -> SshException("net", "cannot reach the Cloudflare hostname (${t.message ?: t.javaClass.simpleName})", t)
      }
    }
  }
}
