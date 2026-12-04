import ExpoModulesCore
import UIKit

struct ConnectOptions: Record {
  @Field var host: String = ""
  @Field var port: Int = 22
  @Field var user: String = ""
  @Field var command: String = "hc connect"
  @Field var transport: String = "ssh"
  @Field var cfHostname: String? = nil
  @Field var hostKey: String? = nil
  @Field var privateKey: String = ""
  @Field var passphrase: String? = nil
  @Field var cfClientId: String? = nil
  @Field var cfClientSecret: String? = nil

  func options() -> SshOptions {
    SshOptions(
      host: host, port: port, user: user, command: command, transport: transport, cfHostname: cfHostname,
      hostKey: hostKey, privateKey: privateKey, passphrase: passphrase, cfClientId: cfClientId,
      cfClientSecret: cfClientSecret
    )
  }
}

private final class Registry: @unchecked Sendable {
  private let lock = NSLock()
  private var conns: [String: SshConnection] = [:]
  func set(_ id: String, _ c: SshConnection) { lock.withLock { conns[id] = c } }
  func get(_ id: String) -> SshConnection? { lock.withLock { conns[id] } }
  func remove(_ id: String) { _ = lock.withLock { conns.removeValue(forKey: id) } }
  var isEmpty: Bool { lock.withLock { conns.isEmpty } }
  func removeAll() -> [SshConnection] {
    lock.withLock {
      let all = Array(conns.values)
      conns.removeAll()
      return all
    }
  }
}

private final class WeakRef<T: AnyObject>: @unchecked Sendable {
  weak var value: T?
  init(_ value: T) { self.value = value }
}

/// JS error message = "<kind>: <detail>", code = kind.
private func exception(_ error: Error) -> Exception {
  let f = (error as? SshFailure) ?? SshFailure("net", "\(error)")
  return Exception(name: "SshError", description: f.description, code: f.kind)
}

/// Short app switches keep SSH alive: iOS gives a backgrounded app ~30 s of run time when it asks for it.
/// Begun when the app enters the background with connections open, ended on foreground or when iOS expires it.
/// Main thread only.
private final class BackgroundGrace: @unchecked Sendable {
  private var task: UIBackgroundTaskIdentifier = .invalid

  func begin() {
    guard task == .invalid else { return }
    task = UIApplication.shared.beginBackgroundTask(withName: "sacherd-ssh") { [weak self] in
      self?.end() // expired: iOS suspends us now; the keepalive notices a dead link after resume
    }
  }

  func end() {
    guard task != .invalid else { return }
    UIApplication.shared.endBackgroundTask(task)
    task = .invalid
  }
}

public class SacherdSshModule: Module {
  private let conns = Registry()
  private let grace = BackgroundGrace()
  private var escapeObserver: NSObjectProtocol?
  private var newTabObserver: NSObjectProtocol?

  public func definition() -> ModuleDefinition {
    Name("SacherdSsh")

    Events("onData", "onClose", "onEscape", "onNewTab")

    // Esc closes a pop-up on the Mac (KeyCommands.swift): JS arms it while one is open
    Function("setEscapeArmed") { (on: Bool) in
      DispatchQueue.main.async { sacherdEscapeArmed = on }
    }

    // Cmd+T = a new terminal tab on the Mac (KeyCommands.swift): JS arms it while the desktop tab strip is up
    Function("setNewTabArmed") { (on: Bool) in
      DispatchQueue.main.async { sacherdNewTabArmed = on }
    }

    OnCreate {
      self.escapeObserver = NotificationCenter.default.addObserver(forName: sacherdEscapeNotification, object: nil, queue: .main) { [weak self] _ in
        self?.sendEvent("onEscape", [:])
      }
      self.newTabObserver = NotificationCenter.default.addObserver(forName: sacherdNewTabNotification, object: nil, queue: .main) { [weak self] _ in
        self?.sendEvent("onNewTab", [:])
      }
    }

    OnDestroy {
      if let o = self.escapeObserver { NotificationCenter.default.removeObserver(o) }
      if let o = self.newTabObserver { NotificationCenter.default.removeObserver(o) }
      self.conns.removeAll().forEach { $0.close() }
      let grace = self.grace
      DispatchQueue.main.async { grace.end() }
    }

    OnAppEntersBackground {
      let grace = self.grace
      let open = !self.conns.isEmpty
      DispatchQueue.main.async { if open { grace.begin() } }
    }

    OnAppEntersForeground {
      let grace = self.grace
      DispatchQueue.main.async { grace.end() }
    }

    AsyncFunction("connect") { (id: String, options: ConnectOptions) async throws -> String in
      let opts = options.options()
      let conns = self.conns
      let module = WeakRef(self)
      let conn = SshConnection(
        onData: { data in
          module.value?.sendEvent("onData", ["id": id, "data": data])
        },
        onClose: { reason in
          conns.remove(id)
          module.value?.sendEvent("onClose", ["id": id, "reason": reason])
        }
      )
      conns.set(id, conn)
      do {
        return try await conn.open(opts)
      } catch {
        conns.remove(id)
        throw exception(error)
      }
    }

    Function("write") { (id: String, data: Data) in
      self.conns.get(id)?.write(data)
    }

    Function("close") { (id: String) in
      self.conns.get(id)?.close()
    }

    AsyncFunction("generateKey") { (comment: String) -> [String: String] in
      let key = OpenSshKeys.generateEd25519(comment: comment)
      return ["privateKey": key.privateKey, "publicKey": key.publicKey]
    }

    AsyncFunction("publicKeyOf") { (privateKey: String, passphrase: String?) throws -> String in
      do {
        let c = try OpenSshKeys.parse(privateKey)
        if c.encrypted, let passphrase, !passphrase.isEmpty {
          _ = try ParsedKey(text: privateKey, passphrase: passphrase) // checks the passphrase
        }
        return OpenSshKeys.publicLine(blob: c.publicBlob, comment: OpenSshKeys.comment(c))
      } catch {
        throw exception(error)
      }
    }
  }
}
