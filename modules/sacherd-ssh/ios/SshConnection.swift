import Citadel
import Foundation
import NIOCore
import NIOPosix
import NIOSSH

struct SshOptions: Sendable {
  let host: String
  let port: Int
  let user: String
  let command: String
  let transport: String // "ssh" | "cloudflare"
  let cfHostname: String?
  let hostKey: String?
  let privateKey: String
  let passphrase: String?
  let cfClientId: String?
  let cfClientSecret: String?
}

private struct HostKeyMismatch: Error {}

/// Records the server's host key fingerprint and refuses it when it is not the saved one.
private final class HostKeyCheck: NIOSSHClientServerAuthenticationDelegate, @unchecked Sendable {
  let expected: String?
  private let lock = NSLock()
  private var _seen: String?
  private var _mismatch = false
  var seen: String? { lock.withLock { _seen } }
  var mismatch: Bool { lock.withLock { _mismatch } }

  init(expected: String?) {
    self.expected = expected
  }

  func validateHostKey(hostKey: NIOSSHPublicKey, validationCompletePromise: EventLoopPromise<Void>) {
    let fp = OpenSshKeys.fingerprint(hostKey)
    let bad = fp == nil || (expected != nil && expected != fp)
    lock.withLock {
      _seen = fp
      _mismatch = bad
    }
    if bad {
      validationCompletePromise.fail(HostKeyMismatch())
    } else {
      validationCompletePromise.succeed(())
    }
  }
}

private final class Once<T>: @unchecked Sendable {
  private let lock = NSLock()
  private var value: T?
  func set(_ v: T) { lock.withLock { if value == nil { value = v } } }
  func get() -> T? { lock.withLock { value } }
}

/// One SSH connection running one command (exec channel, no PTY). Callbacks come from NIO threads, in order.
final class SshConnection: @unchecked Sendable {
  private let onData: @Sendable (Data) -> Void
  private let onClose: @Sendable (String) -> Void

  private let lock = NSLock()
  private var client: SSHClient?
  private var bridge: CfWebSocketBridge?
  private var input: AsyncStream<Data>.Continuation?
  private var runTask: Task<Void, Never>?
  private var started = false
  private var finished = false
  private var stderrTail = Data()

  init(onData: @escaping @Sendable (Data) -> Void, onClose: @escaping @Sendable (String) -> Void) {
    self.onData = onData
    self.onClose = onClose
  }

  /// Returns the host key fingerprint once the command runs; throws SshFailure.
  func open(_ o: SshOptions) async throws -> String {
    do {
      return try await doOpen(o)
    } catch let e as SshFailure {
      cleanup()
      throw e
    } catch {
      cleanup()
      throw SshFailure("net", "\(error)")
    }
  }

  private func doOpen(_ o: SshOptions) async throws -> String {
    let key = try ParsedKey(text: o.privateKey, passphrase: o.passphrase)
    let check = HostKeyCheck(expected: o.hostKey)
    let group = MultiThreadedEventLoopGroup.singleton

    let channel: Channel
    if o.transport == "cloudflare" {
      let b = CfWebSocketBridge(hostname: o.cfHostname ?? "", clientId: o.cfClientId ?? "", clientSecret: o.cfClientSecret ?? "")
      lock.withLock { bridge = b }
      channel = try await b.open(group: group)
    } else {
      do {
        channel = try await ClientBootstrap(group: group)
          .connectTimeout(.seconds(15))
          .channelOption(ChannelOptions.socketOption(.tcp_nodelay), value: 1)
          .connect(host: o.host, port: o.port).get()
      } catch {
        throw SshFailure("net", "cannot reach \(o.host):\(o.port) (\(error))")
      }
    }

    let user = o.user
    let settings = SSHClientSettings(
      host: o.host,
      port: o.port,
      authenticationMethod: { key.method(user: user) },
      hostKeyValidator: .custom(check)
    )
    let client: SSHClient
    do {
      client = try await SSHClient.connect(on: channel, settings: settings)
    } catch {
      channel.close(promise: nil)
      if check.mismatch {
        throw SshFailure("hostkey", "host key is \(check.seen ?? "unknown"), expected \(o.hostKey ?? "")")
      }
      switch error {
      case SSHClientError.allAuthenticationOptionsFailed:
        let rsa = key.isRSA ? " (RSA on iOS signs with ssh-rsa/SHA-1, refused by OpenSSH 8.8+; use ed25519)" : ""
        throw SshFailure("auth", "key refused for \(user)\(rsa)")
      case SSHClientError.unsupportedPrivateKeyAuthentication:
        throw SshFailure("auth", "the server does not accept public keys for \(user)")
      case ChannelError.connectTimeout:
        throw SshFailure("net", "SSH login timed out")
      default:
        throw SshFailure("net", "SSH handshake failed (\(error))")
      }
    }

    let (stream, continuation) = AsyncStream<Data>.makeStream()
    lock.withLock {
      self.client = client
      self.input = continuation
      self.started = true
    }
    let command = o.command
    let task = Task { [self] in await self.run(client: client, command: command, input: stream) }
    lock.withLock { runTask = task }
    return check.seen ?? ""
  }

  private func run(client: SSHClient, command: String, input: AsyncStream<Data>) async {
    let outcome = Once<String>()
    do {
      try await client.withExec(command) { inbound, outbound in
        do {
          try await withThrowingTaskGroup(of: Void.self) { group in
            group.addTask {
              for await chunk in input {
                try await outbound.write(ByteBuffer(bytes: chunk))
              }
            }
            for try await out in inbound {
              switch out {
              case .stdout(let buffer):
                if buffer.readableBytes > 0 { self.onData(Data(buffer.readableBytesView)) }
              case .stderr(let buffer):
                self.appendStderr(Data(buffer.readableBytesView))
              }
            }
            group.cancelAll()
          }
          outcome.set(client.isConnected ? "exit 0" : "net: connection dropped")
        } catch let e as SSHClient.CommandFailed {
          outcome.set("exit \(e.exitCode)")
        }
      }
    } catch {
      outcome.set("net: connection dropped (\(error))")
    }
    var reason = outcome.get() ?? "net: connection closed"
    if reason.hasPrefix("exit"), let err = lastStderrLine() { reason += ": \(err)" }
    finish(reason)
  }

  private func appendStderr(_ d: Data) {
    lock.withLock {
      stderrTail.append(d)
      if stderrTail.count > 2048 { stderrTail = stderrTail.suffix(2048) }
    }
  }

  private func lastStderrLine() -> String? {
    let text = lock.withLock { String(decoding: stderrTail, as: UTF8.self) }
    return text.split(whereSeparator: \.isNewline).last { !$0.trimmingCharacters(in: .whitespaces).isEmpty }.map(String.init)
  }

  func write(_ data: Data) {
    let c = lock.withLock { finished ? nil : input }
    if !data.isEmpty { c?.yield(data) }
  }

  /// Close from the app side; onClose("closed") follows.
  func close() {
    finish("closed")
  }

  private func finish(_ reason: String) {
    let wasStarted: Bool? = lock.withLock {
      if finished { return nil }
      finished = true
      return started
    }
    guard let wasStarted else { return }
    if wasStarted { onClose(reason) }
    cleanup()
  }

  private func cleanup() {
    let (client, bridge, input, task) = lock.withLock { (self.client, self.bridge, self.input, self.runTask) }
    input?.finish()
    task?.cancel()
    bridge?.close()
    if let client {
      Task { try? await client.close() }
    }
  }
}
