// JVM checks of the Android SSH code (../android/src/main/java minus the Expo module class) against a
// throwaway local sshd. Run with ./run.sh (CI: .github/workflows/ci.yml, job native-android).
plugins {
  kotlin("jvm") version "2.2.0"
  application
}
repositories { mavenCentral() }
dependencies {
  implementation("com.hierynomus:sshj:0.41.2")
  implementation("org.bouncycastle:bcprov-jdk18on:1.84")
  implementation("com.squareup.okhttp3:okhttp:4.9.2")
  implementation("com.squareup.okhttp3:mockwebserver:4.9.2")
  implementation("org.slf4j:slf4j-nop:2.0.17")
}
kotlin { jvmToolchain(21) }
sourceSets {
  main {
    kotlin {
      srcDir("../android/src/main/java")
      exclude("**/SacherdSshModule.kt")
    }
  }
}
application { mainClass.set("MainKt") }
