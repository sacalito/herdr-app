package dev.sacal.sacherd.ssh

import org.bouncycastle.crypto.params.Ed25519PrivateKeyParameters
import org.bouncycastle.util.encoders.Base64
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.security.MessageDigest
import java.security.SecureRandom

/** An error the JS side sorts by its kind: "auth", "hostkey", "net" or "cf". */
class SshException(val kind: String, detail: String, cause: Throwable? = null) :
  Exception("$kind: $detail", cause)

/** OpenSSH key files ("openssh-key-v1"): the parts we need without decrypting, and ed25519 key generation. */
object OpenSshKeys {
  private const val BEGIN = "-----BEGIN OPENSSH PRIVATE KEY-----"
  private const val END = "-----END OPENSSH PRIVATE KEY-----"
  private val MAGIC = "openssh-key-v1\u0000".toByteArray(Charsets.US_ASCII)

  class Container(
    val cipher: String,
    val kdf: String,
    /** the public key blob, as in authorized_keys */
    val publicBlob: ByteArray,
    /** encrypted unless cipher == "none" */
    val privateSection: ByteArray,
  ) {
    val keyType: String get() = Reader(publicBlob).string()
    val encrypted: Boolean get() = cipher != "none"
  }

  /** Trim, drop \r, keep the BEGIN/END lines: what the SSH libraries expect. */
  fun normalize(text: String): String = text.replace("\r", "").trim() + "\n"

  fun parse(text: String): Container {
    val t = normalize(text)
    val begin = t.indexOf(BEGIN)
    val end = t.indexOf(END)
    if (begin < 0 || end < begin) {
      throw SshException("auth", "not an OpenSSH private key (-----BEGIN OPENSSH PRIVATE KEY-----)")
    }
    val b64 = t.substring(begin + BEGIN.length, end).filter { !it.isWhitespace() }
    val data = try {
      Base64.decode(b64)
    } catch (e: Exception) {
      throw SshException("auth", "private key is not valid base64", e)
    }
    try {
      if (data.size < MAGIC.size || !data.copyOfRange(0, MAGIC.size).contentEquals(MAGIC)) {
        throw SshException("auth", "not an openssh-key-v1 private key")
      }
      val r = Reader(data, MAGIC.size)
      val cipher = r.string()
      val kdf = r.string()
      r.bytes() // kdf options
      val n = r.uint32()
      if (n != 1L) throw SshException("auth", "key files with $n keys are not supported")
      val pub = r.bytes()
      val priv = r.bytes()
      return Container(cipher, kdf, pub, priv)
    } catch (e: SshException) {
      throw e
    } catch (e: Exception) {
      throw SshException("auth", "private key is damaged (${e.message})", e)
    }
  }

  /** The comment of an unencrypted key, null when encrypted or unknown type. */
  fun comment(c: Container): String? {
    if (c.encrypted) return null
    return try {
      val r = Reader(c.privateSection)
      r.uint32(); r.uint32() // check ints
      when (r.string()) {
        "ssh-ed25519" -> { r.bytes(); r.bytes() }
        "ssh-rsa" -> repeat(6) { r.bytes() } // n e d iqmp p q
        "ecdsa-sha2-nistp256", "ecdsa-sha2-nistp384", "ecdsa-sha2-nistp521" -> repeat(3) { r.bytes() } // curve Q d
        else -> return null
      }
      r.string()
    } catch (e: Exception) {
      null
    }
  }

  fun publicLine(blob: ByteArray, comment: String?): String {
    val type = Reader(blob).string()
    val line = "$type ${Base64.toBase64String(blob)}"
    return if (comment.isNullOrBlank()) line else "$line ${comment.trim()}"
  }

  /** Same as `ssh-keygen -lf`: SHA256:<base64 without padding> of the key blob. */
  fun fingerprint(blob: ByteArray): String {
    val digest = MessageDigest.getInstance("SHA-256").digest(blob)
    return "SHA256:" + Base64.toBase64String(digest).trimEnd('=')
  }

  /** New ed25519 key: (OpenSSH private key, unencrypted; "ssh-ed25519 AAAA... comment"). */
  fun generateEd25519(comment: String): Pair<String, String> {
    val random = SecureRandom()
    val priv = Ed25519PrivateKeyParameters(random)
    val seed = priv.encoded
    val pub = priv.generatePublicKey().encoded

    val blob = Writer().string("ssh-ed25519").bytes(pub).toByteArray()

    val check = random.nextInt()
    val section = Writer()
      .int(check).int(check)
      .string("ssh-ed25519")
      .bytes(pub)
      .bytes(seed + pub)
      .string(comment)
    var pad = 1
    while (section.size() % 8 != 0) section.byte(pad++)

    val file = Writer()
      .raw(MAGIC)
      .string("none").string("none").bytes(ByteArray(0))
      .int(1)
      .bytes(blob)
      .bytes(section.toByteArray())
      .toByteArray()

    val b64 = Base64.toBase64String(file)
    val text = StringBuilder(BEGIN).append('\n')
    b64.chunked(70).forEach { text.append(it).append('\n') }
    text.append(END).append('\n')
    return text.toString() to publicLine(blob, comment)
  }

  class Reader(private val data: ByteArray, start: Int = 0) {
    private val buf: ByteBuffer = ByteBuffer.wrap(data).also { it.position(start) }
    fun uint32(): Long = buf.int.toLong() and 0xffffffffL
    fun bytes(): ByteArray {
      val n = uint32()
      if (n > buf.remaining()) throw IllegalStateException("length $n past end")
      return ByteArray(n.toInt()).also { buf.get(it) }
    }
    fun string(): String = String(bytes(), Charsets.UTF_8)
  }

  private class Writer : ByteArrayOutputStream() {
    fun int(v: Int) = apply { write(ByteBuffer.allocate(4).putInt(v).array()) }
    fun bytes(b: ByteArray) = apply { int(b.size); write(b) }
    fun string(s: String) = bytes(s.toByteArray(Charsets.UTF_8))
    fun raw(b: ByteArray) = apply { write(b) }
    fun byte(v: Int) = apply { write(v) }
  }
}
