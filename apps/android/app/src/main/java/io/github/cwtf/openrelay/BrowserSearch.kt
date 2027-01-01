package io.github.cwtf.openrelay

import android.app.Activity
import android.app.AlertDialog
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.webkit.CookieManager
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.util.concurrent.ExecutorService

private const val SEARCH_HOST = "html.duckduckgo.com"

internal fun validSearchQuery(query: String) =
    query.isNotBlank() && query.length <= 180 && query.none { it.isISOControl() || it in ":/\\@!！" }

/** Only the recent results of this reader may be requested as HTML. */
internal class SearchLinks {
    private val urls = linkedSetOf<String>()

    fun remember(rows: JSONArray) {
        for (index in 0 until minOf(5, rows.length())) {
            val value = rows.getJSONObject(index).getString("url")
            val uri = URI(value)
            val host = uri.host ?: continue
            if (uri.scheme != "https" || uri.userInfo != null || uri.port != -1 || '.' !in host ||
                ':' in host || host.substringAfterLast('.').all(Char::isDigit) ||
                host.substringAfterLast('.') in setOf("localhost", "local", "internal", "lan", "home", "arpa") ||
                host == "reddit.com" || host.endsWith(".reddit.com")) continue
            urls.add(value)
            if (urls.size > 100) urls.remove(urls.first())
        }
    }

    operator fun contains(url: String) = url in urls
    fun clear() = urls.clear()
}

/** A temporary DuckDuckGo WebView with no page or reader message channels. */
internal class BrowserSearch(private val activity: Activity, private val network: ExecutorService) {
    private val handler = Handler(Looper.getMainLooper())
    private val links = SearchLinks()
    private val pending = mutableMapOf<String, () -> Unit>()
    private val script by lazy {
        activity.assets.open("openrelay/assets/search.js").bufferedReader().use { it.readText() }
    }

    fun close() {
        pending.values.toList().forEach { it() }
        links.clear()
    }

    fun handle(method: String, args: JSONObject, reply: (Any?) -> Unit) {
        val id = args.getString("id")
        if (method == "web.cancel") {
            pending[id]?.invoke()
            return reply(JSONObject.NULL)
        }
        require(id !in pending)
        when (method) {
            "web.search" -> search(id, args.getString("query"), reply)
            "web.read" -> read(id, args.getString("url"), reply)
            else -> throw IllegalArgumentException("Unknown search method")
        }
    }

    private fun search(id: String, query: String, reply: (Any?) -> Unit) {
        require(validSearchQuery(query))
        val target = Uri.Builder().scheme("https").authority(SEARCH_HOST).path("/html/")
            .appendQueryParameter("q", query).build()
        val extract = script + "\nOpenRelaySearch(" + JSONObject.quote(query) + ")"
        val page = WebView(activity)
        var dialog: AlertDialog? = null
        val timeout = Runnable { pending[id]?.invoke() }
        fun finish(rows: JSONArray?) {
            if (pending.remove(id) == null) return
            handler.removeCallbacks(timeout)
            dialog?.dismiss()
            (page.parent as? android.view.ViewGroup)?.removeView(page)
            page.stopLoading()
            page.destroy()
            reply(rows)
        }
        pending[id] = { finish(null) }
        page.settings.apply {
            javaScriptEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            setSupportMultipleWindows(false)
        }
        CookieManager.getInstance().setAcceptThirdPartyCookies(page, false)
        page.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
                request.url.scheme != "https" || request.url.authority != SEARCH_HOST

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (request.isForMainFrame) handler.post(timeout)
            }

            override fun onPageFinished(view: WebView, url: String?) {
                if (id !in pending) return
                if (url != target.toString()) return finish(null)
                view.evaluateJavascript(extract) { raw ->
                    if (id !in pending) return@evaluateJavascript
                    when (val result = runCatching { JSONTokener(raw).nextValue() }.getOrNull()) {
                        "challenge" -> if (dialog == null) {
                            handler.removeCallbacks(timeout)
                            handler.postDelayed(timeout, 90_000)
                            dialog = AlertDialog.Builder(activity)
                                .setTitle("DuckDuckGo verification")
                                .setView(page)
                                .setNegativeButton("Skip search") { _, _ -> finish(null) }
                                .setOnCancelListener { finish(null) }
                                .show()
                        }
                        is JSONArray -> finish(runCatching { links.remember(result); result }.getOrNull())
                        else -> finish(null)
                    }
                }
            }
        }
        handler.postDelayed(timeout, 15_000)
        page.loadUrl(target.toString())
    }

    private fun read(id: String, url: String, reply: (Any?) -> Unit) {
        require(url in links)
        // HttpURLConnection has no WebView cookies. Never follow a redirect to a new destination.
        val connection = URL(url).openConnection() as HttpURLConnection
        val task = network.submit {
            val result = runCatching {
                connection.instanceFollowRedirects = false
                connection.useCaches = false
                connection.connectTimeout = 12_000
                connection.readTimeout = 12_000
                require(connection.responseCode == 200 &&
                    connection.contentType?.substringBefore(';')?.trim().equals("text/html", true))
                connection.inputStream.bufferedReader().use { reader ->
                    val buffer = CharArray(8192)
                    buildString {
                        while (length < 1_000_000 && !Thread.currentThread().isInterrupted) {
                            val count = reader.read(buffer, 0, minOf(buffer.size, 1_000_000 - length))
                            if (count < 0) break
                            append(buffer, 0, count)
                        }
                    }
                }
            }.getOrNull()
            connection.disconnect()
            handler.post { if (pending.remove(id) != null) reply(result) }
        }
        pending[id] = {
            pending.remove(id)
            task.cancel(true)
            network.execute { connection.disconnect() }
            reply(null)
        }
    }
}
