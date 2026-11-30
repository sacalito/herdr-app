import Foundation
import NIOCore
import NIOPosix

/// SSH inside Cloudflare Access, like `cloudflared access ssh --hostname X --service-token-id .. --service-token-secret ..`:
/// wss://<hostname> with the service token headers, then binary WebSocket messages carry the raw SSH TCP bytes.
/// Citadel needs a NIO channel, so a socketpair joins the two: one end is the SSH channel, the other end is pumped
/// to and from the URLSessionWebSocketTask. Nothing listens on a port.
final class CfWebSocketBridge: NSObject, URLSessionWebSocketDelegate, @unchecked Sendable {
  private let hostname: String
  private let clientId: String
  private let clientSecret: String

  private let lock = NSLock()
  private var session: URLSession?
  private var task: URLSessionWebSocketTask?
  private var openContinuation: CheckedContinuation<Void, Error>?
  private var pipeEnd: Channel?
  private var closed = false

  init(hostname: String, clientId: String, clientSecret: String) {
    self.hostname = hostname
    self.clientId = clientId
    self.clientSecret = clientSecret
  }

  /// Opens the WebSocket, then returns the NIO channel the SSH client runs on.
  func open(group: EventLoopGroup) async throws -> Channel {
    var host = hostname
    for prefix in ["https://", "wss://"] where host.hasPrefix(prefix) { host.removeFirst(prefix.count) }
    while host.hasSuffix("/") { host.removeLast() }
    guard let url = URL(string: "wss://\(host)/") else { throw SshFailure("cf", "bad Cloudflare hostname \(hostname)") }

    var request = URLRequest(url: url)
    request.timeoutInterval = 20
    request.setValue(clientId, forHTTPHeaderField: "Cf-Access-Client-Id")
    request.setValue(clientSecret, forHTTPHeaderField: "Cf-Access-Client-Secret")

    let session = URLSession(configuration: .ephemeral, delegate: self, delegateQueue: nil)
    let task = session.webSocketTask(with: request)
    task.maximumMessageSize = 16 << 20
    lock.withLock {
      self.session = session
      self.task = task
    }

    try await withCheckedThrowingContinuation { (c: CheckedContinuation<Void, Error>) in
      lock.withLock { openContinuation = c }
      task.resume()
    }

    var fds: [Int32] = [-1, -1]
    guard socketpair(AF_UNIX, SOCK_STREAM, 0, &fds) == 0 else {
      close()
      throw SshFailure("net", "socketpair failed (errno \(errno))")
    }
    do {
      let pipe = try await ClientBootstrap(group: group)
        .channelInitializer { [weak self] ch in
          ch.pipeline.addHandler(ToWebSocket(bridge: self))
        }
        .withConnectedSocket(fds[1]).get()
      lock.withLock { pipeEnd = pipe }
      receive()
      return try await ClientBootstrap(group: group).withConnectedSocket(fds[0]).get()
    } catch {
      close()
      throw SshFailure("net", "local pipe failed (\(error))")
    }
  }

  /// WebSocket -> SSH, one message at a time, in order.
  private func receive() {
    let task = lock.withLock { self.task }
    task?.receive { [weak self] result in
      guard let self else { return }
      switch result {
      case .success(let message):
        let data: Data
        switch message {
        case .data(let d): data = d
        case .string(let s): data = Data(s.utf8)
        @unknown default: data = Data()
        }
        if let pipe = self.lock.withLock({ self.pipeEnd }), !data.isEmpty {
          pipe.writeAndFlush(ByteBuffer(bytes: data), promise: nil)
        }
        self.receive()
      case .failure:
        self.close()
      }
    }
  }

  /// SSH -> WebSocket.
  fileprivate func send(_ data: Data) {
    let task = lock.withLock { self.task }
    task?.send(.data(data)) { [weak self] error in
      if error != nil { self?.close() }
    }
  }

  func close() {
    let (task, session, pipe, cont): (URLSessionWebSocketTask?, URLSession?, Channel?, CheckedContinuation<Void, Error>?) =
      lock.withLock {
        if closed { return (nil, nil, nil, nil) }
        closed = true
        let out = (self.task, self.session, self.pipeEnd, self.openContinuation)
        self.openContinuation = nil
        return out
      }
    cont?.resume(throwing: SshFailure("net", "closed"))
    task?.cancel(with: .normalClosure, reason: nil)
    session?.invalidateAndCancel() // also drops the session's strong reference to us
    pipe?.close(promise: nil)
  }

  // MARK: URLSession delegate

  func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocol: String?) {
    let c = lock.withLock { () -> CheckedContinuation<Void, Error>? in
      defer { openContinuation = nil }
      return openContinuation
    }
    c?.resume()
  }

  func urlSession(
    _ session: URLSession, webSocketTask: URLSessionWebSocketTask,
    didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?
  ) {
    close()
  }

  /// Access answers a bad token with a redirect to its login page: see it, don't follow it.
  func urlSession(
    _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void
  ) {
    completionHandler(nil)
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    let c = lock.withLock { () -> CheckedContinuation<Void, Error>? in
      defer { openContinuation = nil }
      return openContinuation
    }
    if let c {
      let code = (task.response as? HTTPURLResponse)?.statusCode
      c.resume(throwing: CfWebSocketBridge.classify(code: code, error: error))
    }
    close()
  }

  static func classify(code: Int?, error: Error?) -> SshFailure {
    switch code {
    case .some(401), .some(403):
      return SshFailure("cf", "Cloudflare Access refused the service token (HTTP \(code!))")
    case .some(let c) where (300..<400).contains(c):
      return SshFailure("cf", "Cloudflare Access sent its login page (HTTP \(c)): service token not accepted")
    case .some(let c) where c != 101:
      return SshFailure("net", "WebSocket upgrade failed (HTTP \(c))")
    default:
      return SshFailure("net", "cannot reach the Cloudflare hostname (\(error?.localizedDescription ?? "closed"))")
    }
  }
}

private final class ToWebSocket: ChannelInboundHandler, @unchecked Sendable {
  typealias InboundIn = ByteBuffer
  private weak var bridge: CfWebSocketBridge?

  init(bridge: CfWebSocketBridge?) {
    self.bridge = bridge
  }

  func channelRead(context: ChannelHandlerContext, data: NIOAny) {
    let buffer = unwrapInboundIn(data)
    if buffer.readableBytes > 0 { bridge?.send(Data(buffer.readableBytesView)) }
  }

  func channelInactive(context: ChannelHandlerContext) {
    bridge?.close()
    context.fireChannelInactive()
  }

  func errorCaught(context: ChannelHandlerContext, error: Error) {
    bridge?.close()
    context.close(promise: nil)
  }
}
