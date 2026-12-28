import java.util.Properties
import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("rust")
}

val tauriProperties = Properties().apply {
    val propFile = file("tauri.properties")
    if (propFile.exists()) {
        propFile.inputStream().use { load(it) }
    }
}

android {
    compileSdk = 37
    namespace = "app.akari.anime"
    defaultConfig {
        manifestPlaceholders["usesCleartextTraffic"] = "true"
        applicationId = "app.akari.anime"
        minSdk = 24
        targetSdk = 34
        versionCode = tauriProperties.getProperty("tauri.android.versionCode", "450").toInt()
        versionName = tauriProperties.getProperty("tauri.android.versionName", "4.5.0")
    }
    signingConfigs {
        create("akariRelease") {
            val signingFile = file(System.getProperty("user.home") + "/.config/akari/signing.properties")
            val signingProps = Properties().apply {
                if (signingFile.exists()) {
                    signingFile.inputStream().use { load(it) }
                }
            }
            val ksPath = System.getenv("AKARI_KEYSTORE_PATH")
                ?: signingProps.getProperty("storeFile")
                ?: (System.getProperty("user.home") + "/.local/share/akari-android-release.jks")
            val ksPass = System.getenv("AKARI_KEYSTORE_PASS")
                ?: signingProps.getProperty("storePassword")
            val kAlias = System.getenv("AKARI_KEY_ALIAS")
                ?: signingProps.getProperty("keyAlias")
                ?: "akari"
            val kPass = System.getenv("AKARI_KEY_PASS")
                ?: signingProps.getProperty("keyPassword")
                ?: ksPass
            val ks = file(ksPath)
            if (ks.exists() && !ksPass.isNullOrBlank()) {
                storeFile = ks
                storePassword = ksPass
                keyAlias = kAlias
                keyPassword = kPass
            }
        }
    }
    buildTypes {
        getByName("debug") {
            manifestPlaceholders["usesCleartextTraffic"] = "true"
            isDebuggable = true
            isJniDebuggable = true
            isMinifyEnabled = false
            packaging {
                jniLibs.keepDebugSymbols.add("*/arm64-v8a/*.so")
                jniLibs.keepDebugSymbols.add("*/armeabi-v7a/*.so")
                jniLibs.keepDebugSymbols.add("*/x86/*.so")
                jniLibs.keepDebugSymbols.add("*/x86_64/*.so")
            }
        }
        getByName("release") {
            manifestPlaceholders["usesCleartextTraffic"] = "true"
            signingConfig = signingConfigs.getByName("akariRelease")
            isMinifyEnabled = false
            proguardFiles(
                *fileTree(".") {
                  include("**/*.pro")
                  exclude("build/**")
                }.files.toTypedArray()
            )
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_1_8
        targetCompatibility = JavaVersion.VERSION_1_8
    }
    buildFeatures {
        buildConfig = true
    }
}

kotlin {
    compilerOptions {
        jvmTarget = JvmTarget.JVM_1_8
    }
}

rust {
    rootDirRel = "../../../"
}

dependencies {
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("androidx.appcompat:appcompat:1.7.1")
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("com.google.android.material:material:1.12.0")
    implementation("androidx.lifecycle:lifecycle-process:2.10.0")
    implementation("androidx.credentials:credentials:1.3.0")
    implementation("androidx.credentials:credentials-play-services-auth:1.3.0")
    implementation("com.google.android.libraries.identity.googleid:googleid:1.1.1")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.8.1")
    testImplementation("junit:junit:4.13.2")
    androidTestImplementation("androidx.test.ext:junit:1.1.4")
    androidTestImplementation("androidx.test.espresso:espresso-core:3.5.0")
}

apply(from = file("tauri.build.gradle.kts"))
