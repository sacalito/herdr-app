package dev.sacal.sacherd.ssh

import com.hierynomus.sshj.userauth.keyprovider.OpenSSHKeyV1KeyFile
import net.schmizz.sshj.userauth.password.PasswordFinder
import net.schmizz.sshj.userauth.password.Resource

object KeyCheck {
  /** "type AAAA... comment" of an OpenSSH private key; with a passphrase, also checks it decrypts. */
  fun publicKeyOf(privateKey: String, passphrase: String?): String {
    val c = OpenSshKeys.parse(privateKey)
    if (c.encrypted && !passphrase.isNullOrEmpty()) {
      val file = OpenSSHKeyV1KeyFile()
      file.init(OpenSshKeys.normalize(privateKey), null, object : PasswordFinder {
        override fun reqPassword(resource: Resource<*>?): CharArray = passphrase.toCharArray()
        override fun shouldRetry(resource: Resource<*>?) = false
      })
      try {
        file.private
      } catch (e: Exception) {
        throw SshException("auth", "wrong passphrase (${e.message})", e)
      }
    }
    return OpenSshKeys.publicLine(c.publicBlob, OpenSshKeys.comment(c))
  }
}
