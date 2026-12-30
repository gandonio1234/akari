package app.akari.anime

import android.annotation.SuppressLint
import android.content.ComponentName
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebSettings
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.core.content.FileProvider
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.credentials.CredentialManager
import androidx.credentials.CustomCredential
import androidx.credentials.GetCredentialRequest
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.NoCredentialException
import androidx.lifecycle.lifecycleScope
import com.google.android.libraries.identity.googleid.GetGoogleIdOption
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.io.File

class MainActivity : TauriActivity() {
  private var akariWebView: WebView? = null
  private var pendingApkPath: String? = null

  private val iconAliases = mapOf(
    "classic" to ".IconClassic",
    "kaneki" to ".IconKaneki",
    "gojo" to ".IconGojo",
    "emerald" to ".IconEmerald",
    "sakura" to ".IconSakura",
    "obsidian" to ".IconObsidian",
    "frieren" to ".IconFrieren",
    "sukuna" to ".IconSukuna",
    "jinwoo" to ".IconJinwoo",
    "makima" to ".IconMakima",
    "luffy" to ".IconLuffy",
    "zerotwo" to ".IconZeroTwo",
  )

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_PORTRAIT

    // Route hardware/gesture Back button into Akari UI (exit fullscreen -> close reader -> back -> minimize)
    onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        val wv = akariWebView
        if (wv == null) {
          moveTaskToBack(true)
          return
        }
        wv.evaluateJavascript("(function(){try{return window.__akariBack ? Boolean(window.__akariBack()) : false;}catch(e){return false;}})()") { res ->
          if (res != "true") {
            runOnUiThread { moveTaskToBack(true) }
          }
        }
      }
    })
  }

  override fun onResume() {
    super.onResume()
    // Automatically resume APK installation right after the user grants "Install unknown apps"!
    val path = pendingApkPath
    if (path != null) {
      val canInstall = Build.VERSION.SDK_INT < Build.VERSION_CODES.O || packageManager.canRequestPackageInstalls()
      if (canInstall) {
        pendingApkPath = null
        launchApkInstallerUi(File(path))
      }
    }
  }

  private fun notifyWebInstallError(msg: String) {
    val wv = akariWebView ?: return
    val quoted = JSONObject.quote(msg)
    runOnUiThread {
      wv.evaluateJavascript(
        "if(window.__akariInstallError){window.__akariInstallError($quoted);}",
        null
      )
    }
  }

  private fun launchApkInstallerUi(file: File) {
    runOnUiThread {
      try {
        if (!file.exists()) {
          notifyWebInstallError("Файл APK не найден на устройстве.")
          return@runOnUiThread
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !packageManager.canRequestPackageInstalls()) {
          pendingApkPath = file.absolutePath
          val permIntent = Intent(
            Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
            Uri.parse("package:$packageName")
          )
          startActivity(permIntent)
          notifyWebInstallError("Разрешите установку для Akari — после возврата установщик откроется автоматически.")
          return@runOnUiThread
        }
        val apkUri = FileProvider.getUriForFile(
          this@MainActivity,
          "$packageName.fileprovider",
          file
        )
        val installIntent = Intent(Intent.ACTION_VIEW).apply {
          setDataAndType(apkUri, "application/vnd.android.package-archive")
          addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        startActivity(installIntent)
      } catch (e: Throwable) {
        notifyWebInstallError("Не удалось открыть установщик APK: ${e.localizedMessage ?: e.javaClass.simpleName}")
      }
    }
  }

  @SuppressLint("SetJavaScriptEnabled")
  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    akariWebView = webView
    webView.settings.apply {
      mediaPlaybackRequiresUserGesture = false
      mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
      domStorageEnabled = true
      useWideViewPort = true
      loadWithOverviewMode = true
      builtInZoomControls = false
      displayZoomControls = false
    }
    webView.addJavascriptInterface(AkariAndroidBridge(), "AkariAndroid")
  }

  private fun sendGoogleSignInResult(idToken: String?, errorMsg: String?) {
    val wv = akariWebView ?: return
    val tokenJs = if (idToken != null) JSONObject.quote(idToken) else "null"
    val errJs = if (errorMsg != null) JSONObject.quote(errorMsg) else "null"
    runOnUiThread {
      wv.evaluateJavascript(
        "if(window.__akariGoogleSignIn){window.__akariGoogleSignIn($tokenJs,$errJs);}",
        null
      )
    }
  }

  private inner class AkariAndroidBridge {
    @JavascriptInterface
    fun setFullscreen(enabled: Boolean) {
      runOnUiThread {
        val controller = WindowCompat.getInsetsController(window, window.decorView)
        if (enabled) {
          controller.systemBarsBehavior =
            WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
          controller.hide(WindowInsetsCompat.Type.systemBars())
          requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
          window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        } else {
          controller.show(WindowInsetsCompat.Type.systemBars())
          requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
          window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        }
      }
    }

    @JavascriptInterface
    fun setKeepScreenOn(enabled: Boolean) {
      runOnUiThread {
        if (enabled) {
          window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        } else {
          window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        }
      }
    }

    @JavascriptInterface
    fun setAppIcon(iconId: String): Boolean {
      return try {
        val targetKey = if (iconAliases.containsKey(iconId)) iconId else "classic"
        val pm = applicationContext.packageManager
        // Enable target alias first so Android launcher always sees an active entry
        val targetName = iconAliases[targetKey]!!
        pm.setComponentEnabledSetting(
          ComponentName(applicationContext, "$packageName$targetName"),
          PackageManager.COMPONENT_ENABLED_STATE_ENABLED,
          PackageManager.DONT_KILL_APP
        )
        for ((key, alias) in iconAliases) {
          if (key != targetKey) {
            pm.setComponentEnabledSetting(
              ComponentName(applicationContext, "$packageName$alias"),
              PackageManager.COMPONENT_ENABLED_STATE_DISABLED,
              PackageManager.DONT_KILL_APP
            )
          }
        }
        true
      } catch (_: Throwable) {
        false
      }
    }

    @JavascriptInterface
    fun signInWithGoogle(webClientId: String) {
      lifecycleScope.launch {
        try {
          val credentialManager = CredentialManager.create(this@MainActivity)
          val googleIdOption = GetGoogleIdOption.Builder()
            .setFilterByAuthorizedAccounts(false)
            .setServerClientId(webClientId)
            .setAutoSelectEnabled(false)
            .build()
          val request = GetCredentialRequest.Builder()
            .addCredentialOption(googleIdOption)
            .build()
          val result = credentialManager.getCredential(
            request = request,
            context = this@MainActivity
          )
          val cred = result.credential
          if (cred is CustomCredential &&
            cred.type == GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL
          ) {
            val googleCred = GoogleIdTokenCredential.createFrom(cred.data)
            sendGoogleSignInResult(googleCred.idToken, null)
          } else {
            sendGoogleSignInResult(null, "Не удалось получить токен Google.")
          }
        } catch (_: GetCredentialCancellationException) {
          sendGoogleSignInResult(null, "Вход через Google отменён.")
        } catch (_: NoCredentialException) {
          sendGoogleSignInResult(
            null,
            "На устройстве не найдено доступных Google-аккаунтов. Добавьте почту Google в настройках Android или войдите по почте и паролю."
          )
        } catch (e: Throwable) {
          sendGoogleSignInResult(
            null,
            "Ошибка Google-входа: ${e.localizedMessage ?: e.javaClass.simpleName}"
          )
        }
      }
    }

    @JavascriptInterface
    fun openExternalUrl(url: String): Boolean {
      return try {
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url)).apply {
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        startActivity(intent)
        true
      } catch (_: Throwable) {
        false
      }
    }

    @JavascriptInterface
    fun installApk(filePath: String): Boolean {
      val file = File(filePath)
      if (!file.exists()) return false
      launchApkInstallerUi(file)
      return true
    }
  }
}
