package dev.sacal.sacherd.ssh

import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import java.util.concurrent.ConcurrentHashMap
import kotlin.concurrent.thread

class ConnectOptions : Record {
  @Field val host: String = ""
  @Field val port: Int = 22
  @Field val user: String = ""
  @Field val command: String = "hc connect"
  @Field val transport: String = "ssh"
  @Field val cfHostname: String? = null
  @Field val hostKey: String? = null
  @Field val privateKey: String = ""
  @Field val passphrase: String? = null
  @Field val cfClientId: String? = null
  @Field val cfClientSecret: String? = null

  fun toOptions() = SshConnection.Options(
    host, port, user, command, transport, cfHostname, hostKey, privateKey, passphrase, cfClientId, cfClientSecret,
  )
}

class SacherdSshModule : Module() {
  private val conns = ConcurrentHashMap<String, SshConnection>()

  override fun definition() = ModuleDefinition {
    Name("SacherdSsh")

    Events("onData", "onClose")

    OnDestroy {
      conns.values.forEach { it.close() }
      conns.clear()
    }

    // Blocking network work on its own thread, not the shared module queue.
    AsyncFunction("connect") { id: String, options: ConnectOptions, promise: Promise ->
      thread(name = "sacherd-ssh-connect", isDaemon = true) {
        val conn = SshConnection(
          options.toOptions(),
          onData = { bytes -> sendEvent("onData", mapOf("id" to id, "data" to bytes)) },
          onClose = { reason ->
            conns.remove(id)
            sendEvent("onClose", mapOf("id" to id, "reason" to reason))
          },
        )
        conns[id] = conn
        try {
          promise.resolve(conn.open())
        } catch (e: SshException) {
          conns.remove(id)
          promise.reject(e.kind, e.message, e)
        } catch (e: Throwable) {
          conns.remove(id)
          promise.reject("net", "net: ${e.message ?: e.javaClass.simpleName}", e)
        }
      }
    }

    Function("write") { id: String, data: ByteArray ->
      conns[id]?.write(data)
    }

    Function("close") { id: String ->
      conns[id]?.close()
    }

    AsyncFunction("generateKey") { comment: String ->
      Crypto.install()
      val (priv, pub) = OpenSshKeys.generateEd25519(comment)
      mapOf("privateKey" to priv, "publicKey" to pub)
    }

    AsyncFunction("publicKeyOf") { privateKey: String, passphrase: String? ->
      Crypto.install()
      KeyCheck.publicKeyOf(privateKey, passphrase)
    }
  }
}
