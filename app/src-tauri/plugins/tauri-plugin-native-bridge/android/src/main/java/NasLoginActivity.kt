package com.mybooks.native_bridge

import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.SslErrorHandler
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.ImageButton
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import org.json.JSONArray
import org.json.JSONObject

/**
 * Dedicated Android activity for the NAS remote-login page.
 *
 * The previous implementation opened the login page through a second Tauri
 * `WebviewWindow`, which on Android is backed by the same single-Activity /
 * single-WebView model as the main window: creating it called
 * `activity.setContentView(...)` and replaced the main app WebView, and
 * `WebviewWindow::destroy()` never restored it or finished the activity, so
 * the login page could not be closed. Running the login page in a real
 * separate activity keeps the Tauri main window untouched and makes closing
 * just `finish()`.
 *
 * Closing captures every cookie visible to Android's app-wide CookieManager
 * for all hosts/URLs visited during the login flow (including redirect and
 * dynamic relay domains) and returns them through `setResult`; the plugin's
 * `open_nas_login` command resolves the original JS invoke with them.
 */
class NasLoginActivity : AppCompatActivity() {
    private lateinit var webView: WebView
    private lateinit var progressBar: ProgressBar
    private lateinit var titleView: TextView
    private lateinit var urlView: TextView
    private lateinit var errorView: TextView
    private var initialHost: String = ""
    private var currentUrl: String = ""

    private val visitedLock = Any()
    private val visitedHosts = LinkedHashSet<String>()
    private val visitedUrls = LinkedHashSet<String>()
    private var resultSent = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val targetUrl = intent.getStringExtra(EXTRA_URL)?.trim().orEmpty()
        val parsed = try {
            Uri.parse(targetUrl)
        } catch (_: Exception) {
            null
        }
        val host = parsed?.host?.lowercase().orEmpty()
        if (parsed == null || parsed.scheme?.lowercase() != "https" || host.isEmpty()) {
            finishWithResult()
            return
        }
        initialHost = host
        currentUrl = targetUrl
        val initialTitle = intent.getStringExtra(EXTRA_TITLE)?.takeIf { it.isNotBlank() } ?: host
        val userAgent = intent.getStringExtra(EXTRA_USER_AGENT)?.takeIf { it.isNotBlank() }

        WindowCompat.setDecorFitsSystemWindows(window, false)
        WindowInsetsControllerCompat(window, window.decorView).apply {
            isAppearanceLightStatusBars = true
            isAppearanceLightNavigationBars = true
        }

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.WHITE)
        }
        val toolbar = buildToolbar(initialTitle)
        progressBar = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
            isIndeterminate = true
            visibility = View.GONE
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(3),
            )
        }
        val content = FrameLayout(this).apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                0,
                1f,
            )
        }
        webView = WebView(this).apply {
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                javaScriptCanOpenWindowsAutomatically = false
                setSupportMultipleWindows(false)
                allowFileAccess = false
                allowContentAccess = false
                userAgentString = userAgent ?: userAgentString
            }
        }
        CookieManager.getInstance().setAcceptCookie(true)
        CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true)

        errorView = TextView(this).apply {
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.CENTER,
            ).apply {
                marginStart = dp(24)
                marginEnd = dp(24)
            }
            gravity = Gravity.CENTER
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
            setTextColor(Color.parseColor("#333333"))
            setPadding(dp(16), dp(16), dp(16), dp(16))
            setBackgroundColor(Color.WHITE)
            visibility = View.GONE
        }

        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                val url = request?.url?.toString() ?: return true
                return handleNavigation(url)
            }

            @Suppress("DEPRECATION", "OVERRIDE_DEPRECATION")
            override fun shouldOverrideUrlLoading(view: WebView?, url: String?): Boolean {
                return handleNavigation(url)
            }

            override fun shouldInterceptRequest(
                view: WebView?,
                request: WebResourceRequest?,
            ): WebResourceResponse? {
                recordUrl(request?.url?.toString())
                return null
            }

            override fun onPageStarted(view: WebView?, url: String?, favicon: android.graphics.Bitmap?) {
                super.onPageStarted(view, url, favicon)
                recordUrl(url)
                updateCurrentUrl(url)
                progressBar.visibility = View.VISIBLE
                errorView.visibility = View.GONE
                view?.evaluateJavascript(FORCE_SAME_WINDOW_LINKS_SCRIPT, null)
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                recordUrl(url)
                updateCurrentUrl(url)
                progressBar.visibility = View.GONE
            }

            override fun doUpdateVisitedHistory(view: WebView?, url: String?, isReload: Boolean) {
                super.doUpdateVisitedHistory(view, url, isReload)
                recordUrl(url)
                updateCurrentUrl(url)
            }

            override fun onReceivedError(
                view: WebView?,
                request: WebResourceRequest?,
                error: WebResourceError?,
            ) {
                super.onReceivedError(view, request, error)
                if (request?.isForMainFrame == true) {
                    progressBar.visibility = View.GONE
                    showError(getString(R.string.nas_login_load_failed, error?.description ?: ""))
                }
            }

            override fun onReceivedSslError(view: WebView?, handler: SslErrorHandler?, error: android.net.http.SslError?) {
                val errorHost = error?.url?.let { hostOf(it) }.orEmpty()
                // Mirror the app's existing accept-invalid-certs behavior for
                // the configured NAS host only; redirected hosts must present
                // a valid certificate.
                if (errorHost.isNotEmpty() && errorHost == initialHost) {
                    handler?.proceed()
                } else {
                    handler?.cancel()
                    progressBar.visibility = View.GONE
                    showError(getString(R.string.nas_login_ssl_failed, errorHost.ifEmpty { initialHost }))
                }
            }
        }
        webView.webChromeClient = object : WebChromeClient() {
            override fun onReceivedTitle(view: WebView?, title: String?) {
                super.onReceivedTitle(view, title)
                if (!title.isNullOrBlank()) {
                    titleView.text = title
                }
            }
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (::webView.isInitialized && webView.canGoBack()) {
                    webView.goBack()
                } else {
                    finishWithResult()
                }
            }
        })

        content.addView(webView)
        content.addView(errorView)
        root.addView(toolbar)
        root.addView(progressBar)
        root.addView(content)

        ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout(),
            )
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }

        setContentView(root)
        recordUrl(targetUrl)
        webView.loadUrl(targetUrl)
    }

    private fun buildToolbar(title: String): View {
        val toolbar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setBackgroundColor(Color.WHITE)
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(56),
            )
            setPadding(dp(16), 0, dp(4), 0)
            elevation = dp(2).toFloat()
        }
        titleView = TextView(this).apply {
            text = title
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
            setTextColor(Color.parseColor("#222222"))
            maxLines = 1
            ellipsize = android.text.TextUtils.TruncateAt.END
            setMaxWidth(dp(120))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            )
        }
        urlView = TextView(this).apply {
            text = currentUrl
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            setTextColor(Color.parseColor("#888888"))
            maxLines = 1
            ellipsize = android.text.TextUtils.TruncateAt.END
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                marginStart = dp(8)
            }
        }
        val copyButton = ImageButton(this).apply {
            setImageResource(R.drawable.ic_nas_login_copy)
            setColorFilter(Color.parseColor("#333333"))
            contentDescription = getString(R.string.nas_login_copy_url)
            setBackgroundColor(Color.TRANSPARENT)
            setPadding(dp(12), dp(12), dp(12), dp(12))
            layoutParams = LinearLayout.LayoutParams(dp(48), dp(48))
            setOnClickListener { copyCurrentUrl() }
        }
        val closeButton = ImageButton(this).apply {
            setImageResource(android.R.drawable.ic_menu_close_clear_cancel)
            setColorFilter(Color.parseColor("#333333"))
            contentDescription = getString(R.string.nas_login_close)
            setBackgroundColor(Color.TRANSPARENT)
            setPadding(dp(12), dp(12), dp(12), dp(12))
            layoutParams = LinearLayout.LayoutParams(dp(48), dp(48))
            setOnClickListener { finishWithResult() }
        }
        toolbar.addView(titleView)
        toolbar.addView(urlView)
        toolbar.addView(copyButton)
        toolbar.addView(closeButton)
        return toolbar
    }

    private fun handleNavigation(url: String?): Boolean {
        if (url.isNullOrBlank()) return true
        val uri = try {
            Uri.parse(url)
        } catch (_: Exception) {
            return true
        }
        val scheme = uri.scheme?.lowercase()
        if (scheme == "http" || scheme == "https") {
            recordUrl(url)
            updateCurrentUrl(url)
            return false
        }
        return scheme != "about"
    }

    private fun updateCurrentUrl(url: String?) {
        if (url.isNullOrBlank()) return
        val scheme = try {
            Uri.parse(url).scheme?.lowercase()
        } catch (_: Exception) {
            null
        }
        if (scheme != "http" && scheme != "https") return
        currentUrl = url
        if (::urlView.isInitialized) {
            urlView.text = url
        }
    }

    private fun copyCurrentUrl() {
        if (currentUrl.isBlank()) return
        val clipboard = getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager ?: return
        clipboard.setPrimaryClip(ClipData.newPlainText("url", currentUrl))
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            Toast.makeText(this, R.string.nas_login_url_copied, Toast.LENGTH_SHORT).show()
        }
    }

    private fun recordUrl(url: String?) {
        if (url.isNullOrBlank()) return
        val uri = try {
            Uri.parse(url)
        } catch (_: Exception) {
            return
        }
        val scheme = uri.scheme?.lowercase()
        if (scheme != "http" && scheme != "https") return
        val host = uri.host?.lowercase()?.takeIf { it.isNotEmpty() } ?: return
        val normalizedUrl = uri.buildUpon().fragment(null).build().toString()
        synchronized(visitedLock) {
            visitedHosts.add(host)
            if (visitedUrls.size < MAX_TRACKED_URLS) {
                visitedUrls.add(normalizedUrl)
            }
        }
    }

    private fun showError(message: String) {
        errorView.text = message
        errorView.visibility = View.VISIBLE
    }

    private fun finishWithResult() {
        if (resultSent) return
        resultSent = true
        val payload = captureCookiesJson()
        var lastUrl = currentUrl
        if (::webView.isInitialized) {
            webView.url?.takeIf { it.isNotBlank() }?.let { candidate ->
                val scheme = try {
                    Uri.parse(candidate).scheme?.lowercase()
                } catch (_: Exception) {
                    null
                }
                if (scheme == "http" || scheme == "https") {
                    lastUrl = candidate
                }
            }
        }
        val data = Intent().apply {
            putExtra(EXTRA_RESULT, payload)
            if (lastUrl.isNotBlank()) {
                putExtra(EXTRA_LAST_URL, lastUrl)
            }
        }
        setResult(Activity.RESULT_OK, data)
        finish()
    }

    /**
     * Collect cookies for every host/URL seen during the login flow. Android's
     * `CookieManager` has no "list all cookies" API, so querying each visited
     * origin/URL (plus each visited host's root URL) is the closest complete
     * capture; this covers NAS portals that log in on one host and set the
     * session cookie on a redirected relay/dynamic-domain host.
     */
    private fun captureCookiesJson(): String {
        val manager = CookieManager.getInstance()
        try {
            manager.flush()
        } catch (_: Exception) {
            // flush is best-effort; getCookie below reads the in-memory store.
        }
        val urls: List<String>
        val hosts: List<String>
        synchronized(visitedLock) {
            urls = visitedUrls.toList()
            hosts = visitedHosts.toList()
        }
        val cookiesByHost = LinkedHashMap<String, LinkedHashMap<String, String>>()

        fun ingest(url: String) {
            val uri = try {
                Uri.parse(url)
            } catch (_: Exception) {
                return
            }
            val scheme = uri.scheme?.lowercase()
            if (scheme != "http" && scheme != "https") return
            val host = uri.host?.lowercase()?.takeIf { it.isNotEmpty() } ?: return
            val header = try {
                manager.getCookie(url)
            } catch (_: Exception) {
                null
            } ?: return
            val target = cookiesByHost.getOrPut(host) { LinkedHashMap() }
            for (pair in header.split(';')) {
                val equals = pair.indexOf('=')
                if (equals <= 0) continue
                val name = pair.substring(0, equals).trim()
                val value = pair.substring(equals + 1).trim()
                if (name.isNotEmpty()) {
                    target[name] = value
                }
            }
        }

        urls.forEach(::ingest)
        hosts.forEach { ingest("https://$it/") }

        val result = JSONArray()
        for ((host, cookies) in cookiesByHost) {
            for ((name, value) in cookies) {
                result.put(
                    JSONObject()
                        .put("name", name)
                        .put("value", value)
                        .put("domain", host),
                )
            }
        }
        return result.toString()
    }

    override fun onDestroy() {
        if (::webView.isInitialized) {
            (webView.parent as? ViewGroup)?.removeView(webView)
            webView.stopLoading()
            webView.destroy()
        }
        super.onDestroy()
    }

    private fun dp(value: Int): Int {
        return (value * resources.displayMetrics.density).toInt()
    }

    private fun hostOf(url: String): String {
        return try {
            Uri.parse(url).host?.lowercase().orEmpty()
        } catch (_: Exception) {
            ""
        }
    }

    companion object {
        const val EXTRA_URL = "nas_login_url"
        const val EXTRA_TITLE = "nas_login_title"
        const val EXTRA_USER_AGENT = "nas_login_user_agent"
        const val EXTRA_RESULT = "nas_login_result"
        const val EXTRA_LAST_URL = "nas_login_last_url"
        private const val MAX_TRACKED_URLS = 256

        private const val FORCE_SAME_WINDOW_LINKS_SCRIPT = """(function () {
  window.open = function (url) {
    if (url) { window.location.href = url; }
    return null;
  };
  var stripBlankTargets = function () {
    document.querySelectorAll('a[target="_blank"]').forEach(function (a) {
      a.removeAttribute('target');
    });
  };
  document.addEventListener('DOMContentLoaded', stripBlankTargets);
  document.addEventListener('click', function (event) {
    var anchor = event.target && event.target.closest && event.target.closest('a[target="_blank"]');
    if (anchor) anchor.removeAttribute('target');
  }, true);
})();"""
    }
}
