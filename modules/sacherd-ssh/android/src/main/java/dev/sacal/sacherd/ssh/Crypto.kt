package dev.sacal.sacherd.ssh

import org.bouncycastle.jce.provider.BouncyCastleProvider
import java.security.Security

/** Android ships a cut-down "BC" provider without X25519/Ed25519: swap in the full BouncyCastle for sshj. */
object Crypto {
  @Volatile private var done = false

  @Synchronized
  fun install() {
    if (done) return
    val current = Security.getProvider(BouncyCastleProvider.PROVIDER_NAME)
    if (current == null || current.javaClass.name != BouncyCastleProvider::class.java.name) {
      Security.removeProvider(BouncyCastleProvider.PROVIDER_NAME)
      Security.addProvider(BouncyCastleProvider())
    }
    done = true
  }
}
