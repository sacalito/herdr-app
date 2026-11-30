import Citadel
import Crypto
import Foundation
import NIOSSH

/// An error the JS side sorts by its kind: "auth", "hostkey", "net" or "cf".
struct SshFailure: Error, CustomStringConvertible {
  let kind: String
  let detail: String
  init(_ kind: String, _ detail: String) {
    self.kind = kind
    self.detail = detail
  }
  var description: String { "\(kind): \(detail)" }
}

/// Reads SSH wire strings (uint32 length + bytes).
struct SshReader {
  let bytes: [UInt8]
  var pos: Int

  init(_ bytes: [UInt8], at pos: Int = 0) {
    self.bytes = bytes
    self.pos = pos
  }

  mutating func uint32() throws -> UInt32 {
    guard pos + 4 <= bytes.count else { throw SshFailure("auth", "private key is damaged (short read)") }
    let v = bytes[pos..<pos + 4].reduce(UInt32(0)) { ($0 << 8) | UInt32($1) }
    pos += 4
    return v
  }

  mutating func data() throws -> [UInt8] {
    let n = Int(try uint32())
    guard n >= 0, pos + n <= bytes.count else { throw SshFailure("auth", "private key is damaged (length past end)") }
    let out = Array(bytes[pos..<pos + n])
    pos += n
    return out
  }

  mutating func string() throws -> String {
    String(decoding: try data(), as: UTF8.self)
  }
}

struct SshWriter {
  var bytes: [UInt8] = []
  mutating func uint32(_ v: UInt32) {
    bytes += [UInt8(v >> 24 & 0xff), UInt8(v >> 16 & 0xff), UInt8(v >> 8 & 0xff), UInt8(v & 0xff)]
  }
  mutating func data(_ d: [UInt8]) {
    uint32(UInt32(d.count))
    bytes += d
  }
  mutating func string(_ s: String) { data(Array(s.utf8)) }
}

/// OpenSSH key files ("openssh-key-v1"): the parts we need without decrypting, and ed25519 key generation.
enum OpenSshKeys {
  static let begin = "-----BEGIN OPENSSH PRIVATE KEY-----"
  static let end = "-----END OPENSSH PRIVATE KEY-----"
  static let magic = Array("openssh-key-v1\0".utf8)

  struct Container {
    let cipher: String
    let kdf: String
    /// the public key blob, as in authorized_keys
    let publicBlob: [UInt8]
    /// encrypted unless cipher == "none"
    let privateSection: [UInt8]

    var encrypted: Bool { cipher != "none" }
    var keyType: String {
      var r = SshReader(publicBlob)
      return (try? r.string()) ?? "?"
    }
  }

  /// Trim, drop \r: what Citadel's parser expects.
  static func normalize(_ text: String) -> String {
    text.replacingOccurrences(of: "\r", with: "").trimmingCharacters(in: .whitespacesAndNewlines) + "\n"
  }

  static func parse(_ text: String) throws -> Container {
    let t = normalize(text)
    guard let b = t.range(of: begin), let e = t.range(of: end), b.upperBound <= e.lowerBound else {
      throw SshFailure("auth", "not an OpenSSH private key (-----BEGIN OPENSSH PRIVATE KEY-----)")
    }
    let b64 = t[b.upperBound..<e.lowerBound].filter { !$0.isWhitespace }
    guard let decoded = Data(base64Encoded: String(b64)) else {
      throw SshFailure("auth", "private key is not valid base64")
    }
    let data = [UInt8](decoded)
    guard data.count > magic.count, Array(data[0..<magic.count]) == magic else {
      throw SshFailure("auth", "not an openssh-key-v1 private key")
    }
    var r = SshReader(data, at: magic.count)
    let cipher = try r.string()
    let kdf = try r.string()
    _ = try r.data() // kdf options
    let n = try r.uint32()
    guard n == 1 else { throw SshFailure("auth", "key files with \(n) keys are not supported") }
    let pub = try r.data()
    let priv = try r.data()
    return Container(cipher: cipher, kdf: kdf, publicBlob: pub, privateSection: priv)
  }

  /// The comment of an unencrypted key; nil when encrypted or unknown type.
  static func comment(_ c: Container) -> String? {
    if c.encrypted { return nil }
    var r = SshReader(c.privateSection)
    do {
      _ = try r.uint32(); _ = try r.uint32()
      switch try r.string() {
      case "ssh-ed25519": _ = try r.data(); _ = try r.data()
      case "ssh-rsa": for _ in 0..<6 { _ = try r.data() } // n e d iqmp p q
      case "ecdsa-sha2-nistp256", "ecdsa-sha2-nistp384", "ecdsa-sha2-nistp521": for _ in 0..<3 { _ = try r.data() }
      default: return nil
      }
      return try r.string()
    } catch {
      return nil
    }
  }

  static func publicLine(blob: [UInt8], comment: String?) -> String {
    var r = SshReader(blob)
    let type = (try? r.string()) ?? "?"
    let line = "\(type) \(Data(blob).base64EncodedString())"
    guard let comment, !comment.trimmingCharacters(in: .whitespaces).isEmpty else { return line }
    return "\(line) \(comment.trimmingCharacters(in: .whitespaces))"
  }

  /// Same as `ssh-keygen -lf`: SHA256:<base64 without padding> of the key blob.
  static func fingerprint(_ blob: [UInt8]) -> String {
    let digest = Data(SHA256.hash(data: blob)).base64EncodedString()
    return "SHA256:" + digest.trimmingCharacters(in: CharacterSet(charactersIn: "="))
  }

  /// Fingerprint of a host key as NIOSSH hands it over.
  static func fingerprint(_ key: NIOSSHPublicKey) -> String? {
    let parts = String(openSSHPublicKey: key).split(separator: " ")
    guard parts.count >= 2, let blob = Data(base64Encoded: String(parts[1])) else { return nil }
    return fingerprint([UInt8](blob))
  }

  /// New ed25519 key: (OpenSSH private key, unencrypted; "ssh-ed25519 AAAA... comment").
  static func generateEd25519(comment: String) -> (privateKey: String, publicKey: String) {
    let key = Curve25519.Signing.PrivateKey()
    let seed = [UInt8](key.rawRepresentation)
    let pub = [UInt8](key.publicKey.rawRepresentation)

    var blob = SshWriter()
    blob.string("ssh-ed25519")
    blob.data(pub)

    let check = UInt32.random(in: .min ... .max)
    var section = SshWriter()
    section.uint32(check)
    section.uint32(check)
    section.string("ssh-ed25519")
    section.data(pub)
    section.data(seed + pub)
    section.string(comment)
    var pad: UInt8 = 1
    while section.bytes.count % 8 != 0 {
      section.bytes.append(pad)
      pad += 1
    }

    var file = SshWriter()
    file.bytes += magic
    file.string("none")
    file.string("none")
    file.data([])
    file.uint32(1)
    file.data(blob.bytes)
    file.data(section.bytes)

    let b64 = Data(file.bytes).base64EncodedString()
    var text = begin + "\n"
    var i = b64.startIndex
    while i < b64.endIndex {
      let j = b64.index(i, offsetBy: 70, limitedBy: b64.endIndex) ?? b64.endIndex
      text += String(b64[i..<j]) + "\n"
      i = j
    }
    text += end + "\n"
    return (text, publicLine(blob: blob.bytes, comment: comment))
  }
}

/// A private key ready for Citadel. iOS limits: RSA signs with ssh-rsa (SHA-1), which OpenSSH 8.8+ refuses by
/// default; encrypted keys need aes128-ctr / aes256-ctr + bcrypt (ssh-keygen's default); ECDSA only unencrypted.
enum ParsedKey {
  case ed25519(Curve25519.Signing.PrivateKey)
  case rsa(Insecure.RSA.PrivateKey)
  case p256(P256.Signing.PrivateKey)
  case p384(P384.Signing.PrivateKey)
  case p521(P521.Signing.PrivateKey)

  init(text: String, passphrase: String?) throws {
    let c = try OpenSshKeys.parse(text)
    let pass = (passphrase?.isEmpty == false) ? passphrase : nil
    if c.encrypted {
      guard pass != nil else { throw SshFailure("auth", "the key is protected by a passphrase") }
      guard c.kdf == "bcrypt", c.cipher == "aes256-ctr" || c.cipher == "aes128-ctr" else {
        throw SshFailure("auth", "key encryption \(c.cipher)/\(c.kdf) is not supported on iOS")
      }
    }
    let norm = OpenSshKeys.normalize(text)
    let decryptionKey = pass.map { Data($0.utf8) }
    do {
      switch c.keyType {
      case "ssh-ed25519":
        self = .ed25519(try Curve25519.Signing.PrivateKey(sshEd25519: norm, decryptionKey: decryptionKey))
      case "ssh-rsa":
        self = .rsa(try Insecure.RSA.PrivateKey(sshRsa: norm, decryptionKey: decryptionKey))
      case "ecdsa-sha2-nistp256", "ecdsa-sha2-nistp384", "ecdsa-sha2-nistp521":
        if c.encrypted {
          throw SshFailure("auth", "passphrase-protected ECDSA keys are not supported on iOS; use ed25519")
        }
        self = try ParsedKey.ecdsa(c)
      default:
        throw SshFailure("auth", "\(c.keyType) keys are not supported")
      }
    } catch let e as SshFailure {
      throw e
    } catch {
      throw SshFailure("auth", c.encrypted ? "wrong passphrase" : "cannot read the \(c.keyType) key (\(error))")
    }
  }

  /// Unencrypted ECDSA: check, check, type, curve, Q, mpint d, comment.
  private static func ecdsa(_ c: OpenSshKeys.Container) throws -> ParsedKey {
    var r = SshReader(c.privateSection)
    let c1 = try r.uint32(), c2 = try r.uint32()
    guard c1 == c2 else { throw SshFailure("auth", "private key is damaged (check bytes)") }
    let type = try r.string()
    _ = try r.string() // curve
    _ = try r.data() // Q
    var d = try r.data()
    while d.first == 0 { d.removeFirst() }
    func padded(_ n: Int) -> Data { Data(repeating: 0, count: max(0, n - d.count)) + Data(d) }
    switch type {
    case "ecdsa-sha2-nistp256": return .p256(try P256.Signing.PrivateKey(rawRepresentation: padded(32)))
    case "ecdsa-sha2-nistp384": return .p384(try P384.Signing.PrivateKey(rawRepresentation: padded(48)))
    default: return .p521(try P521.Signing.PrivateKey(rawRepresentation: padded(66)))
    }
  }

  func method(user: String) -> SSHAuthenticationMethod {
    switch self {
    case .ed25519(let k): return .ed25519(username: user, privateKey: k)
    case .rsa(let k): return .rsa(username: user, privateKey: k)
    case .p256(let k): return .p256(username: user, privateKey: k)
    case .p384(let k): return .p384(username: user, privateKey: k)
    case .p521(let k): return .p521(username: user, privateKey: k)
    }
  }

  var isRSA: Bool {
    if case .rsa = self { return true }
    return false
  }
}
