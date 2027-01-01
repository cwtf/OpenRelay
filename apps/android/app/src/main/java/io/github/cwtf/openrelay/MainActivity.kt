package io.github.cwtf.openrelay

import android.Manifest
import android.app.DownloadManager
import android.content.ActivityNotFoundException
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.Message
import android.provider.MediaStore
import android.provider.DocumentsContract
import android.util.Base64
import android.util.Log
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.webkit.ConsoleMessage
import android.webkit.CookieManager
import android.webkit.URLUtil
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.FrameLayout
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.browser.customtabs.CustomTabColorSchemeParams
import androidx.browser.customtabs.CustomTabsIntent
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.ScriptHandler
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

private const val TAG = "OpenRelay"
private const val READER_HOST = "appassets.androidplatform.net"
private const val READER_ORIGIN = "https://$READER_HOST"
private const val READER_URL = "$READER_ORIGIN/assets/openrelay/reader.html"
/** The reader without Reddit, showing the posts saved for offline reading. */
private const val OFFLINE_URL = "$READER_URL#offline"
private val REDDIT_ORIGINS =
    setOf("https://www.reddit.com", "https://old.reddit.com", "https://reddit.com")
/** Reddit's image hosts, as MEDIA_HOSTS in src/hosts/types.ts. */
private val MEDIA_HOSTS = setOf(
    "i.redd.it",
    "preview.redd.it",
    "external-preview.redd.it",
    "a.thumbs.redditmedia.com",
    "b.thumbs.redditmedia.com",
)
private const val MEDIA_MAX_BYTES = 10 * 1024 * 1024

private fun isReddit(url: Uri) =
    url.scheme == "https" && url.host.let { it == "reddit.com" || it?.endsWith(".reddit.com") == true }

/** The reader's prefs in its storage (`prefs`): the app reads `linksInApp` and `theme`. */
private const val PREFS_KEY = "openrelay:prefs"

/** The reader's list of Lemmy instances in its storage (`lemmy-instances`). */
private const val INSTANCES_KEY = "openrelay:lemmy-instances"
/** Cloud sync's sign-in comes back to this address (registered with each service). */
private const val CLOUD_SCHEME = "io.github.cwtf.openrelay"
private const val CLOUD_REDIRECT = "$CLOUD_SCHEME:/oauth"
private val CLOUD_PROVIDERS = setOf("google", "microsoft", "dropbox", "github")
/** The same list as CLOUD_POST_URLS in src/hosts/types.ts. */
private val CLOUD_POST_URLS = setOf(
    "https://oauth2.googleapis.com/token",
    "https://login.microsoftonline.com/common/oauth2/v2.0/token",
    "https://api.dropboxapi.com/oauth2/token",
    "https://github.com/login/device/code",
    "https://github.com/login/oauth/access_token",
)
/** Cloud sync through a synced folder: the file, and where the picked folder is kept in cloud.json. */
private const val SYNC_FILE = "openrelay-sync.json"
private const val SYNC_FILE_MAX = 1024 * 1024
private const val FOLDER_KEY = "folder:uri"
private val CLOUD_SIGN_IN_HOSTS = setOf("accounts.google.com", "login.microsoftonline.com", "www.dropbox.com")
/** Listed until the list is changed, as DEFAULT_INSTANCES in src/extension/sources.ts. */
private val DEFAULT_INSTANCES = setOf("lemmy.world")
private val INSTANCE_HOST = Regex("^(?!-)[a-z0-9-]{1,63}(?:\\.(?!-)[a-z0-9-]{1,63})+$")

/**
 * The Lemmy instances added in the reader, from its saved settings. The app
 * treats them as it treats Reddit; adding one in the app is the consent.
 */
internal fun listedInstances(saved: JSONObject): Set<String> {
    if (!saved.has(INSTANCES_KEY)) return DEFAULT_INSTANCES
    val list = saved.optJSONArray(INSTANCES_KEY) ?: return emptySet()
    return (0 until list.length())
        .mapNotNull { list.optString(it).takeIf { host -> INSTANCE_HOST.matches(host) } }
        .filter { !it.substringAfterLast('.').all(Char::isDigit) && !isReddit(Uri.parse("https://$it")) }
        .toSet()
}

/**
 * Reddit in one WebView, with OpenRelay's content script, and the reader in a
 * second WebView over it. Reddit's CSP blocks the reader's origin as an iframe,
 * so the two talk through this activity: `openRelayPage` (Reddit's top frame
 * only) and `openRelayNative` (the reader's origin only). Only the reader's
 * channel reaches storage.
 */
class MainActivity : ComponentActivity() {
    private lateinit var redditView: WebView
    private lateinit var readerView: WebView
    private lateinit var toggleButton: Button
    private lateinit var storage: JsonFileStorage
    private lateinit var offline: OfflineFiles
    /**
     * Each account's saved cookies, `"<site key>/<name>"` to a `Cookie` header.
     * Its own file, so the reader's `storage.getAll` never returns them; like
     * the others it isn't backed up (`allowBackup="false"`).
     */
    private lateinit var accounts: JsonFileStorage
    /** Cloud sync's tokens per storage service, as the reader wrote them; never in the reader's storage. */
    private lateinit var cloud: JsonFileStorage
    /** Answers the reader's `cloud.signIn` when the service sends the viewer back. */
    private var cloudSignIn: ((String?) -> Unit)? = null
    /** Answers the reader's `folder.pick` once the system's folder picker closes. */
    private var folderAnswer: ((Uri?) -> Unit)? = null
    private val pickFolder = registerForActivityResult(ActivityResultContracts.OpenDocumentTree()) { uri ->
        folderAnswer?.invoke(uri)
        folderAnswer = null
    }
    private var pageProxy: JavaScriptReplyProxy? = null
    private var readerProxy: JavaScriptReplyProxy? = null
    private var readerShown = false
    /** The reader is showing saved posts because Reddit didn't load. */
    private var offlineShown = false
    private var redditFailed = false
    private var pendingBack: Runnable? = null
    /** The content script and page channel, registered for [pageOrigins]. */
    private var pageScript: ScriptHandler? = null
    private var pageOrigins: Set<String> = REDDIT_ORIGINS
    private val network = Executors.newFixedThreadPool(4)
    private val browserSearch = BrowserSearch(this, network)
    private lateinit var downloads: Downloads
    private val saves = Executors.newSingleThreadExecutor()
    /** The file input waiting on the system picker; it's answered exactly once. */
    private var fileCallback: ValueCallback<Array<Uri>>? = null
    private val pickFile = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        // A multi-select picker can return even one photo in ClipData, which some WebViews ignore.
        val uris = ActivityResultContracts.GetMultipleContents()
            .parseResult(result.resultCode, result.data)
            .filter { it.scheme == "content" }
            .takeIf { it.isNotEmpty() }?.toTypedArray()
        fileCallback?.onReceiveValue(uris)
        fileCallback = null
    }
    /** Answers the reader's `notifications.enable` once Android's prompt is answered. */
    private var notificationsAnswer: ((Boolean) -> Unit)? = null
    private val askNotifications = registerForActivityResult(ActivityResultContracts.RequestPermission()) {
        notificationsAnswer?.invoke(it)
        notificationsAnswer = null
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        storage = JsonFileStorage(File(filesDir, "openrelay-storage.json"))
        offline = OfflineFiles(File(filesDir, "offline"))
        accounts = JsonFileStorage(File(filesDir, "accounts.json"))
        cloud = JsonFileStorage(File(filesDir, "cloud.json"))
        downloads = Downloads(this) { message ->
            runOnUiThread { Toast.makeText(this, message, Toast.LENGTH_SHORT).show() }
        }
        val debuggable = applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0
        WebView.setWebContentsDebuggingEnabled(debuggable)
        CookieManager.getInstance().setAcceptCookie(true)

        redditView = newWebView(debuggable)
        readerView = newWebView(debuggable).apply { visibility = View.GONE }
        // The reader never sends Reddit's cookies (they'd be third-party here).
        CookieManager.getInstance().setAcceptThirdPartyCookies(readerView, false)
        toggleButton = Button(this).apply {
            isAllCaps = false
            setTextColor(Color.parseColor("#17283b"))
            background = GradientDrawable().apply {
                setColor(Color.WHITE)
                setStroke(dp(1), Color.parseColor("#8494a8"))
                cornerRadius = dp(20).toFloat()
            }
            minHeight = 0
            minimumHeight = 0
            setPadding(dp(13), dp(8), dp(13), dp(8))
            elevation = dp(2).toFloat()
            // Shown only over the site's own page (see updateToggle).
            setOnClickListener { sendToPage(JSONObject().put("kind", "toggle")) }
        }
        val root = FrameLayout(this).apply {
            addView(redditView)
            addView(readerView)
            addView(toggleButton, FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.WRAP_CONTENT,
                FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.BOTTOM or Gravity.START,
            ))
        }
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or
                    WindowInsetsCompat.Type.displayCutout() or
                    WindowInsetsCompat.Type.ime(),
            )
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            WindowInsetsCompat.CONSUMED
        }
        setContentView(root)
        updateToggle()

        setUpReader()
        setUpReddit()
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                // The reader closes its own screens first; it answers with "back".
                val reader = readerProxy
                if (!readerShown || reader == null) return hostBack()
                if (pendingBack != null) return
                val fallback = Runnable {
                    pendingBack = null
                    hostBack()
                }
                pendingBack = fallback
                readerView.postDelayed(fallback, BACK_TIMEOUT_MS)
                reader.postMessage(JSONObject().put("kind", "back").toString())
            }
        })
        redditView.loadUrl(intent.dataString?.takeIf { isSite(Uri.parse(it)) } ?: "https://www.reddit.com/")
        InboxNotifications.schedule(this)
    }

    /** A notification opened while the app is running: its page replaces the current one. */
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        val url = intent.data ?: return
        if (url.scheme == CLOUD_SCHEME) {
            cloudSignIn?.invoke(url.toString())
            cloudSignIn = null
            return
        }
        if (isSite(url)) redditView.loadUrl(url.toString())
    }

    private fun newWebView(debuggable: Boolean) = WebView(this).apply {
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.setSupportMultipleWindows(true)
        webChromeClient = object : WebChromeClient() {
            override fun onConsoleMessage(message: ConsoleMessage): Boolean {
                if (debuggable) Log.d(TAG, "console: ${message.message()}")
                return debuggable
            }

            override fun onCreateWindow(
                view: WebView,
                isDialog: Boolean,
                isUserGesture: Boolean,
                resultMsg: Message,
            ): Boolean = isUserGesture && catchNewWindow(resultMsg)

            // Keep the WebView's file types and single/multiple selection mode.
            override fun onShowFileChooser(
                view: WebView,
                callback: ValueCallback<Array<Uri>>,
                params: FileChooserParams,
            ): Boolean {
                fileCallback?.onReceiveValue(null)
                fileCallback = callback
                return try {
                    pickFile.launch(params.createIntent())
                    true
                } catch (error: ActivityNotFoundException) {
                    fileCallback = null
                    false
                }
            }
        }
    }

    // --- The reader ---------------------------------------------------------

    private fun setUpReader() {
        val assetLoader = WebViewAssetLoader.Builder()
            .setDomain(READER_HOST)
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()
        readerView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView,
                request: WebResourceRequest,
            ): WebResourceResponse? {
                // Everything on the reader's host is answered here, never by the network.
                if (request.url.host != READER_HOST) return null
                return assetLoader.shouldInterceptRequest(request.url) ?: notFound()
            }

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                // This WebView only ever shows the reader; links leave it.
                if (request.url.host == READER_HOST) return false
                openUrl(request.url)
                return true
            }
        }
        WebViewCompat.addWebMessageListener(
            readerView,
            "openRelayNative",
            setOf(READER_ORIGIN),
        ) { _: WebView, message: WebMessageCompat, sourceOrigin: Uri, isMainFrame: Boolean, reply: JavaScriptReplyProxy ->
            if (sourceOrigin.toString() != READER_ORIGIN || !isMainFrame) return@addWebMessageListener
            val data = message.data ?: return@addWebMessageListener
            readerProxy = reply
            // Page-bound messages pass through as they are; they can be large.
            if (data.startsWith(POST_PREFIX)) {
                pageProxy?.postMessage(data)
                return@addWebMessageListener
            }
            val request = runCatching { JSONObject(data) }.getOrNull() ?: return@addWebMessageListener
            if (request.optString("kind") == "back") {
                val fallback = pendingBack ?: return@addWebMessageListener
                pendingBack = null
                readerView.removeCallbacks(fallback)
                if (!request.optBoolean("handled")) hostBack()
                return@addWebMessageListener
            }
            if (request.optString("kind") == "online") {
                // The offline reader's "Try Reddit".
                if (offlineShown) {
                    closeReader()
                    redditView.reload()
                }
                return@addWebMessageListener
            }
            if (request.optString("kind") != "rpc") return@addWebMessageListener
            val response = JSONObject().put("kind", "rpc").put("id", request.opt("id"))
            if (request.optString("method").startsWith("web.")) {
                val answer = { value: Any? ->
                    if (value == null) response.put("error", "Web request unavailable")
                    else response.put("value", value)
                    reply.postMessage(response.toString())
                }
                try {
                    browserSearch.handle(request.getString("method"), request.getJSONObject("args"), answer)
                } catch (error: Exception) {
                    answer(null)
                }
                return@addWebMessageListener
            }
            val wayback = request.optString("method") == "wayback.fetch"
            if (wayback || request.optString("method") == "media.fetch") {
                // Off the main thread; the answer goes back on it.
                val url = request.optString("args")
                network.execute {
                    try {
                        response.put("value", if (wayback) fetchWayback(url) else fetchMedia(url))
                    } catch (error: Exception) {
                        response.put("error", error.message ?: "Request failed")
                    }
                    runOnUiThread { reply.postMessage(response.toString()) }
                }
                return@addWebMessageListener
            }
            if (request.optString("method").startsWith("downloads.")) {
                // One at a time, so a video's pieces are written in order.
                val method = request.optString("method")
                val args = request.optJSONObject("args") ?: JSONObject()
                saves.execute {
                    try {
                        response.put("value", downloads.handle(method, args))
                    } catch (error: Exception) {
                        response.put("error", error.message ?: "Download failed")
                    }
                    runOnUiThread { reply.postMessage(response.toString()) }
                }
                return@addWebMessageListener
            }
            if (request.optString("method").startsWith("accounts.")) {
                val args = request.optJSONObject("args") ?: JSONObject()
                val answer = { value: Any?, error: Exception? ->
                    if (error != null) response.put("error", error.message ?: "Request failed")
                    else response.put("value", value ?: JSONObject.NULL)
                    reply.postMessage(response.toString())
                }
                try {
                    handleAccounts(request.optString("method"), args) { answer(it, null) }
                } catch (error: Exception) {
                    answer(null, error)
                }
                return@addWebMessageListener
            }
            if (request.optString("method").let { it.startsWith("cloud.") || it.startsWith("folder.") }) {
                val args = request.optJSONObject("args") ?: JSONObject()
                val answer = { value: Any?, error: Exception? ->
                    if (error != null) response.put("error", error.message ?: "Request failed")
                    else response.put("value", value ?: JSONObject.NULL)
                    runOnUiThread { reply.postMessage(response.toString()) }
                }
                try {
                    handleCloud(request.optString("method"), args, answer)
                } catch (error: Exception) {
                    answer(null, error)
                }
                return@addWebMessageListener
            }
            if (request.optString("method") == "notifications.enable") {
                val answer = { granted: Boolean ->
                    if (granted) InboxNotifications.enable(this)
                    response.put("value", if (granted) "granted" else "declined")
                    reply.postMessage(response.toString())
                }
                when {
                    InboxNotifications.permitted(this) -> answer(true)
                    Build.VERSION.SDK_INT >= 33 && notificationsAnswer == null -> {
                        notificationsAnswer = { granted -> answer(granted && InboxNotifications.permitted(this)) }
                        askNotifications.launch(Manifest.permission.POST_NOTIFICATIONS)
                    }
                    // Turned off in Android's settings, or a prompt is already open.
                    else -> answer(false)
                }
                return@addWebMessageListener
            }
            try {
                response.put("value", handleStorage(request.getString("method"), request.opt("args")))
            } catch (error: Exception) {
                response.put("error", error.message ?: "Request failed")
            }
            reply.postMessage(response.toString())
        }
        WebViewCompat.addDocumentStartJavaScript(readerView, asset("reader-host.js"), setOf(READER_ORIGIN))
    }

    private fun handleStorage(method: String, args: Any?): Any = when (method) {
        "storage.getAll" -> storage.getAll()
        "storage.set" -> storage.set(args as JSONObject).also { instancesChanged() }.let { JSONObject.NULL }
        "storage.remove" -> storage.remove(args as JSONArray).also { instancesChanged() }.let { JSONObject.NULL }
        "offline.get" -> offline.get((args as JSONObject).getString("key"))
        "offline.set" -> (args as JSONObject).let { offline.set(it.getString("key"), it.get("value")) }
            .let { JSONObject.NULL }
        "offline.remove" -> offline.remove(args as JSONArray).let { JSONObject.NULL }
        "notifications.enabled" -> InboxNotifications.enabled(this)
        "notifications.disable" -> InboxNotifications.disable(this).let { JSONObject.NULL }
        else -> throw IllegalArgumentException("Unsupported method")
    }

    // --- Cloud sync ----------------------------------------------------------

    /**
     * `ReaderHost.cloud`: the reader runs the OAuth flows; the app opens the
     * sign-in page in a Custom Tab, takes the answer at [CLOUD_REDIRECT],
     * sends the token requests (only to [CLOUD_POST_URLS]) and keeps the tokens.
     */
    private fun handleCloud(method: String, args: JSONObject, done: (Any?, Exception?) -> Unit) {
        if (method.startsWith("folder.")) return handleFolder(method, args, done)
        val provider = { args.optString("provider").also { require(it == "ai" || it in CLOUD_PROVIDERS) { "Not a storage service" } } }
        when (method) {
            "cloud.ai" -> network.execute {
                try {
                    val url = URL(args.getString("url"))
                    val local = url.protocol == "http" && url.host in setOf("localhost", "127.0.0.1")
                    require((local || url.protocol == "https") && url.userInfo == null &&
                        url.query == null && url.ref == null)
                    val body = if (args.isNull("body")) null else args.getString("body")
                    if (body == null) require(url.path.endsWith("/models") || url.path.endsWith("/api/tags"))
                    else require(body.length <= 512_000 &&
                        listOf("/chat/completions", "/api/chat", "/v1/messages", "/v1/responses").any { url.path.endsWith(it) })
                    done(postJson(url, args.getString("key"), body), null)
                } catch (_: Exception) {
                    done(null, Exception("AI request failed"))
                }
            }
            "cloud.redirect" -> done(CLOUD_REDIRECT, null)
            "cloud.signIn" -> {
                if (!args.optBoolean("interactive")) return done(null, null)
                val url = Uri.parse(args.optString("url"))
                require(url.scheme == "https" && url.host in CLOUD_SIGN_IN_HOSTS) { "Not a sign-in page" }
                cloudSignIn?.invoke(null)
                cloudSignIn = { back -> done(back, null) }
                CustomTabsIntent.Builder().build().launchUrl(this, url)
            }
            "cloud.post" -> {
                val url = args.optString("url")
                require(url in CLOUD_POST_URLS) { "Not a sign-in address" }
                val form = args.optJSONObject("form") ?: JSONObject()
                network.execute {
                    try {
                        done(cloudPost(url, form), null)
                    } catch (error: Exception) {
                        done(null, error)
                    }
                }
            }
            "cloud.secret.get" -> done(cloud.getAll().optString(provider(), "").ifEmpty { null }, null)
            "cloud.secret.set" -> {
                val value = args.optString("value")
                require(value.length <= 64 * 1024) { "Invalid value" }
                cloud.set(JSONObject().put(provider(), value))
                done(null, null)
            }
            "cloud.secret.remove" -> {
                cloud.remove(JSONArray().put(provider()))
                done(null, null)
            }
            else -> throw IllegalArgumentException("Unsupported method")
        }
    }

    // --- Cloud sync through a synced folder ------------------------------------

    /**
     * `ReaderHost.syncFolder`: a folder picked with Android's own picker (any
     * app's, such as Dropbox's, OneDrive's or Syncthing's), kept with a
     * persisted grant. Only OpenRelay list and media files are accessible.
     */
    private fun handleFolder(method: String, args: JSONObject, done: (Any?, Exception?) -> Unit) {
        if (method == "folder.pick") {
            if (folderAnswer != null) return done(null, null)
            folderAnswer = { uri ->
                if (uri == null) done(null, null)
                else try {
                    val flags = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                    contentResolver.takePersistableUriPermission(uri, flags)
                    forgetFolderGrant()
                    cloud.set(JSONObject().put(FOLDER_KEY, uri.toString()))
                    done(JSONObject().put("name", folderName(uri)), null)
                } catch (error: Exception) {
                    done(null, error)
                }
            }
            pickFolder.launch(null)
            return
        }
        saves.execute {
            try {
                val filename = if (args.has("media")) {
                    val media = args.getString("media")
                    require(media.matches(Regex("index|[a-f0-9]{64}-[0-9]{1,2}"))) { "Invalid media key" }
                    "openrelay-media-$media.json"
                } else SYNC_FILE
                done(
                    when (method) {
                        "folder.read" -> readSyncFile(syncFolder(), filename)?.let {
                            JSONObject().put("text", it.first).put("version", it.second)
                        }
                        "folder.write" -> writeSyncFile(
                            filename,
                            args.optString("text"),
                            if (args.isNull("ifVersion")) null else args.optString("ifVersion"),
                        )
                        "folder.remove" -> syncFile(syncFolder(), filename)?.let {
                            DocumentsContract.deleteDocument(contentResolver, it)
                        }.let { JSONObject.NULL }
                        "folder.forget" -> {
                            forgetFolderGrant()
                            cloud.remove(JSONArray().put(FOLDER_KEY))
                            JSONObject.NULL
                        }
                        else -> throw IllegalArgumentException("Unsupported method")
                    },
                    null,
                )
            } catch (error: Exception) {
                done(null, error)
            }
        }
    }

    private fun forgetFolderGrant() {
        val saved = cloud.getAll().optString(FOLDER_KEY, "").ifEmpty { return }
        val flags = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
        runCatching { contentResolver.releasePersistableUriPermission(Uri.parse(saved), flags) }
    }

    /** The picked folder, if the app may still use it. */
    private fun syncFolder(): Uri {
        val saved = cloud.getAll().optString(FOLDER_KEY, "")
        val tree = saved.takeIf { it.isNotEmpty() }?.let(Uri::parse)
        if (tree == null || contentResolver.persistedUriPermissions.none { it.uri == tree && it.isWritePermission })
            throw IllegalStateException("folder-missing")
        return tree
    }

    private fun folderName(tree: Uri): String =
        DocumentsContract.getTreeDocumentId(tree).substringAfterLast(':').substringAfterLast('/').ifEmpty { "Folder" }

    /** The sync file's document in the folder, or null if there's none. */
    private fun syncFile(tree: Uri, filename: String): Uri? {
        val parent = DocumentsContract.getTreeDocumentId(tree)
        val children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, parent)
        val columns = arrayOf(DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME)
        val cursor = try {
            contentResolver.query(children, columns, null, null, null)
        } catch (error: Exception) {
            throw IllegalStateException("folder-missing")
        } ?: throw IllegalStateException("folder-missing")
        cursor.use {
            while (it.moveToNext())
                if (it.getString(1) == filename) return DocumentsContract.buildDocumentUriUsingTree(tree, it.getString(0))
        }
        return null
    }

    private fun readSyncFile(tree: Uri, filename: String): Pair<String, String>? {
        val file = syncFile(tree, filename) ?: return null
        val bytes = contentResolver.openInputStream(file)?.use { it.readBytes() } ?: return null
        require(bytes.size <= SYNC_FILE_MAX) { "The sync file is too large" }
        val text = String(bytes, Charsets.UTF_8)
        return text to sha256(text)
    }

    private fun writeSyncFile(filename: String, text: String, ifVersion: String?): String {
        require(text.length <= SYNC_FILE_MAX) { "Invalid file" }
        val tree = syncFolder()
        if (readSyncFile(tree, filename)?.second != ifVersion) return "conflict"
        val file = syncFile(tree, filename) ?: DocumentsContract.createDocument(
            contentResolver,
            DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree)),
            "application/json",
            filename,
        ) ?: throw IllegalStateException("folder-missing")
        contentResolver.openOutputStream(file, "wt")?.use { it.write(text.toByteArray(Charsets.UTF_8)) }
            ?: throw IllegalStateException("folder-missing")
        return "ok"
    }

    private fun sha256(text: String): String =
        java.security.MessageDigest.getInstance("SHA-256").digest(text.toByteArray(Charsets.UTF_8))
            .joinToString("") { "%02x".format(it) }

    private fun cloudPost(url: String, form: JSONObject): JSONObject {
        val body = form.keys().asSequence().joinToString("&") { key ->
            "${Uri.encode(key)}=${Uri.encode(form.optString(key))}"
        }
        return postJson(URL(url), null, body)
    }

    private fun postJson(url: URL, apiKey: String?, body: String?): JSONObject {
        val connection = url.openConnection() as HttpURLConnection
        try {
            connection.requestMethod = if (body == null) "GET" else "POST"
            connection.doOutput = body != null
            connection.connectTimeout = 15_000
            connection.readTimeout = if (apiKey == null || body == null) 20_000 else 120_000
            connection.setRequestProperty("Accept", "application/json")
            if (apiKey == null) {
                connection.setRequestProperty("Content-Type", "application/x-www-form-urlencoded")
            } else {
                connection.instanceFollowRedirects = false
                connection.setRequestProperty("Content-Type", "application/json")
                if (url.toString() in setOf("https://api.anthropic.com/v1/messages", "https://api.anthropic.com/v1/models")) {
                    connection.setRequestProperty("x-api-key", apiKey)
                    connection.setRequestProperty("anthropic-version", "2023-06-01")
                } else if (apiKey.isNotEmpty()) connection.setRequestProperty("Authorization", "Bearer $apiKey")
            }
            if (body != null) connection.outputStream.use { it.write(body.toByteArray()) }
            val status = connection.responseCode
            val text = (if (status < 400) connection.inputStream else connection.errorStream)
                ?.bufferedReader()?.use { it.readText() } ?: ""
            return JSONObject().put("status", status).put("body", text)
        } finally {
            connection.disconnect()
        }
    }

    // --- Accounts -------------------------------------------------------------

    /**
     * `ReaderHost.accounts`: saves a site's cookies under an account name and
     * puts them back, on the main thread as CookieManager wants. Cookie values
     * never go to the reader; it reloads the page after a switch.
     */
    private fun handleAccounts(method: String, args: JSONObject, done: (Any?) -> Unit) {
        val site = AccountCookies.site(args.optString("site"), instanceHosts())
        val key = { "${site.key}/${AccountCookies.name(args.optString("name"))}" }
        when (method) {
            "accounts.save" -> {
                val cookies = AccountCookies.merge(site.origins.map { CookieManager.getInstance().getCookie(it) })
                accounts.set(JSONObject().put(key(), AccountCookies.format(cookies)))
                done(null)
            }
            "accounts.restore" -> {
                val saved = accounts.getAll().optString(key(), "")
                if (saved.isEmpty()) return done(false)
                clearCookies(site) { setCookies(site.restore(AccountCookies.parse(saved))) { done(true) } }
            }
            "accounts.clear" -> clearCookies(site) { done(null) }
            "accounts.forget" -> {
                accounts.remove(JSONArray().put(key()))
                done(null)
            }
            "accounts.revoke" -> {
                val prefix = "${site.key}/"
                val keys = accounts.getAll().keys().asSequence().filter { it.startsWith(prefix) }.toList()
                accounts.remove(JSONArray(keys))
                done(null)
            }
            else -> throw IllegalArgumentException("Unsupported method")
        }
    }

    /** Expires every cookie the site has now. */
    private fun clearCookies(site: AccountCookies.Site, done: () -> Unit) {
        val names = AccountCookies.merge(site.origins.map { CookieManager.getInstance().getCookie(it) }).map { it.first }
        setCookies(site.expire(names), done)
    }

    /** Sets each `(url, Set-Cookie)`, then flushes them to disk and calls [done]. */
    private fun setCookies(cookies: List<Pair<String, String>>, done: () -> Unit) {
        val manager = CookieManager.getInstance()
        if (cookies.isEmpty()) {
            manager.flush()
            return done()
        }
        var left = cookies.size
        for ((url, cookie) in cookies) {
            manager.setCookie(url, cookie) { set ->
                if (!set) Log.w(TAG, "A cookie was refused")
                if (--left == 0) {
                    manager.flush()
                    done()
                }
            }
        }
    }

    private fun fetchWayback(value: String): String {
        require(Regex("""https://web\.archive\.org/web/\d{14}/https?://(?:(?:www|old)\.)?reddit\.com/(?:r/\w+/)?comments/[a-z0-9]+(?:/[\w-]+)?/?""", RegexOption.IGNORE_CASE).matches(value))
        val (type, bytes) = fetchBytes(value, 8 * 1024 * 1024)
        require(type == "text/html")
        return bytes.toString(Charsets.UTF_8)
    }

    /** An image from [MEDIA_HOSTS] for an offline post: `{type, data}` with the bytes as base64. */
    private fun fetchMedia(value: String): JSONObject {
        val uri = Uri.parse(value)
        require(uri.scheme == "https" && uri.host in MEDIA_HOSTS) { "Not a Reddit image" }
        val (type, bytes) = fetchBytes(value, MEDIA_MAX_BYTES)
        return JSONObject().put("type", type).put("data", Base64.encodeToString(bytes, Base64.NO_WRAP))
    }

    private fun fetchBytes(value: String, limit: Int): Pair<String, ByteArray> {
        val connection = URL(value).openConnection() as HttpURLConnection
        try {
            connection.instanceFollowRedirects = false
            connection.connectTimeout = 15_000
            connection.readTimeout = 30_000
            val status = connection.responseCode
            if (status != 200) throw IllegalStateException("HTTP $status")
            if (connection.contentLengthLong > limit) throw IllegalStateException("Too large")
            val bytes = ByteArrayOutputStream()
            connection.inputStream.use { input ->
                val buffer = ByteArray(64 * 1024)
                while (true) {
                    val read = input.read(buffer)
                    if (read < 0) break
                    bytes.write(buffer, 0, read)
                    if (bytes.size() > limit) throw IllegalStateException("Too large")
                }
            }
            return (connection.contentType?.substringBefore(';')?.trim() ?: "") to bytes.toByteArray()
        } finally {
            connection.disconnect()
        }
    }

    private fun showReader(shown: Boolean) {
        readerShown = shown
        readerView.visibility = if (shown) View.VISIBLE else View.GONE
        if (shown) readerView.requestFocus()
        updateToggle()
    }

    /** Back once the reader has nothing left to close: Reddit's history, then leave. */
    private fun hostBack() {
        if (redditView.canGoBack()) redditView.goBack() else finish()
    }

    private fun closeReader() {
        browserSearch.close()
        offlineShown = false
        showReader(false)
        readerProxy = null
        abortSaves()
        readerView.loadUrl("about:blank")
    }

    /** Reddit didn't load: show the posts saved for offline reading. */
    private fun openOffline() {
        browserSearch.close()
        readerProxy = null
        abortSaves()
        readerView.loadUrl(OFFLINE_URL)
        offlineShown = true
        showReader(true)
    }

    /** The reader document is going away: drop the videos it was still sending. */
    private fun abortSaves() {
        saves.execute { downloads.abortAll() }
    }

    /**
     * Only the site's own page shows this button, to reopen the reader. The
     * reader's trays have their own "Original" (or offline, "Try Reddit") button.
     */
    private fun updateToggle() {
        toggleButton.text = "OpenRelay"
        toggleButton.visibility = if (readerShown || offlineShown) View.GONE else View.VISIBLE
        (toggleButton.layoutParams as? FrameLayout.LayoutParams)?.let {
            it.leftMargin = dp(12)
            it.bottomMargin = dp(12)
            toggleButton.layoutParams = it
        }
    }

    // --- Reddit -------------------------------------------------------------

    private fun setUpReddit() {
        redditView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                if (isSite(request.url)) return false
                openUrl(request.url)
                return true
            }

            override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
                // A new document: its content script mounts the reader again if it should.
                // (pageProxy stays: the new document's first message can arrive before this.)
                redditFailed = false
                closeReader()
            }

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (request.isForMainFrame) redditFailed = true
            }

            override fun onPageFinished(view: WebView, url: String?) {
                // After the error page, so it can't close the reader again.
                if (redditFailed) openOffline()
            }
        }
        registerPage()
    }

    // --- Lemmy instances ------------------------------------------------------

    private fun instanceHosts(): Set<String> = listedInstances(storage.getAll())

    /** A site OpenRelay reads: Reddit, or an added Lemmy instance. */
    private fun isSite(url: Uri) =
        isReddit(url) || (url.scheme == "https" && url.port == -1 && url.host in instanceHosts())

    /** Registers the content script and page channel again when the instances change. */
    private fun instancesChanged() {
        val origins = REDDIT_ORIGINS + instanceHosts().map { "https://$it" }
        if (origins != pageOrigins) {
            pageOrigins = origins
            registerPage()
        }
    }

    /** The content script and the page's channel, on Reddit and the added instances. */
    private fun registerPage() {
        pageScript?.remove()
        WebViewCompat.removeWebMessageListener(redditView, "openRelayPage")
        pageOrigins = REDDIT_ORIGINS + instanceHosts().map { "https://$it" }
        WebViewCompat.addWebMessageListener(
            redditView,
            "openRelayPage",
            pageOrigins,
        ) { _: WebView, message: WebMessageCompat, sourceOrigin: Uri, isMainFrame: Boolean, reply: JavaScriptReplyProxy ->
            if (sourceOrigin.toString() !in pageOrigins || !isMainFrame) return@addWebMessageListener
            val data = message.data ?: return@addWebMessageListener
            pageProxy = reply
            if (data.startsWith(POST_PREFIX)) {
                readerProxy?.postMessage(data)
                return@addWebMessageListener
            }
            val command = runCatching { JSONObject(data) }.getOrNull() ?: return@addWebMessageListener
            when (command.optString("kind")) {
                "open" -> {
                    browserSearch.close()
                    readerProxy = null
                    abortSaves()
                    readerView.loadUrl(READER_URL + "#" + command.optString("hash"))
                }
                "visible" -> showReader(command.optBoolean("visible"))
                "close" -> closeReader()
            }
        }

        val content = asset("page-host.js")
            .replace("/*READER_URL*/", JSONObject.quote(READER_URL))
            .replace("/*CONTENT_JS*/", asset("openrelay/content.js"))
        // TODO: run in an isolated world (WebViewCompat.addJavaScriptOnEvent with
        // getExecutionWorld) where JS_INJECTION_IN_FRAME_AND_WORLD is supported.
        pageScript = WebViewCompat.addDocumentStartJavaScript(redditView, content, pageOrigins)
    }

    private fun sendToPage(message: JSONObject) {
        pageProxy?.postMessage(message.toString())
    }

    // --- New windows and links ----------------------------------------------

    /** Reddit and instance links open in the app's page view (same session); others in the browser. */
    private fun openUrl(url: Uri) {
        if (isSite(url)) {
            redditView.loadUrl(url.toString())
        } else if (url.scheme == "https" || url.scheme == "http") {
            val prefs = storage.getObject(PREFS_KEY)
            if (prefs?.optBoolean("linksInApp", true) != false) openInApp(url, prefs?.optString("theme"))
            else openInBrowser(url)
        }
    }

    private fun openInBrowser(url: Uri) {
        try {
            startActivity(Intent(Intent.ACTION_VIEW, url).addCategory(Intent.CATEGORY_BROWSABLE))
        } catch (_: ActivityNotFoundException) {
            Log.w(TAG, "No app to open a link")
        }
    }

    /**
     * Another site's link in a Custom Tab over the app, as Relay opens them,
     * coloured like the reader's theme. A link an installed app handles
     * (YouTube's, say) opens in that app instead, as it would from a browser.
     */
    private fun openInApp(url: Uri, theme: String?) {
        if (Build.VERSION.SDK_INT >= 30) {
            try {
                startActivity(
                    Intent(Intent.ACTION_VIEW, url)
                        .addCategory(Intent.CATEGORY_BROWSABLE)
                        .addFlags(Intent.FLAG_ACTIVITY_REQUIRE_NON_BROWSER or Intent.FLAG_ACTIVITY_REQUIRE_DEFAULT),
                )
                return
            } catch (_: ActivityNotFoundException) {
                // Only browsers handle it: the Custom Tab.
            }
        }
        fun colors(color: Int) = CustomTabColorSchemeParams.Builder()
            .setToolbarColor(color)
            .setNavigationBarColor(color)
            .build()
        val tab = CustomTabsIntent.Builder()
            .setShowTitle(true)
            .setShareState(CustomTabsIntent.SHARE_STATE_ON)
            .setColorSchemeParams(CustomTabsIntent.COLOR_SCHEME_LIGHT, colors(Color.WHITE))
            .setColorSchemeParams(
                CustomTabsIntent.COLOR_SCHEME_DARK,
                colors(Color.parseColor(if (theme == "black") "#0b0c0e" else "#181b1f")),
            )
            .setColorScheme(
                when (theme) {
                    "light" -> CustomTabsIntent.COLOR_SCHEME_LIGHT
                    "dark", "black" -> CustomTabsIntent.COLOR_SCHEME_DARK
                    else -> CustomTabsIntent.COLOR_SCHEME_SYSTEM
                },
            )
            .build()
        try {
            // Without a browser that has Custom Tabs, this opens the default browser.
            tab.launchUrl(this, url)
        } catch (_: ActivityNotFoundException) {
            Log.w(TAG, "No app to open a link")
        }
    }

    /** `window.open` gets a throwaway WebView whose first navigation is routed by [openUrl]. */
    private fun catchNewWindow(resultMsg: Message): Boolean {
        val catcher = WebView(this)
        catcher.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                openUrl(request.url)
                view.post { view.destroy() }
                return true
            }
        }
        (resultMsg.obj as WebView.WebViewTransport).webView = catcher
        resultMsg.sendToTarget()
        return true
    }

    private fun asset(path: String): String =
        assets.open(path).bufferedReader().use { it.readText() }

    private fun notFound() = WebResourceResponse(
        "text/plain", "utf-8", 404, "Not Found", emptyMap(), ByteArrayInputStream(ByteArray(0)),
    )

    private fun dp(value: Int) = TypedValue.applyDimension(
        TypedValue.COMPLEX_UNIT_DIP, value.toFloat(), resources.displayMetrics,
    ).toInt()

    /**
     * Back from a sign-in's Custom Tab without the service sending the viewer
     * back (closed): the sign-in ends. The redirect, when there is one,
     * arrives first, in [onNewIntent].
     */
    override fun onResume() {
        super.onResume()
        val pending = cloudSignIn ?: return
        redditView.postDelayed({
            if (cloudSignIn === pending) {
                cloudSignIn = null
                pending(null)
            }
        }, 1500)
    }

    override fun onDestroy() {
        browserSearch.close()
        network.shutdownNow()
        abortSaves()
        saves.shutdown()
        redditView.destroy()
        readerView.destroy()
        super.onDestroy()
    }

    private companion object {
        /** Both shims send `{"kind":"post","message":…}` for the other side, unchanged. */
        const val POST_PREFIX = "{\"kind\":\"post\","

        /** How long a back press waits for the reader before going back itself. */
        const val BACK_TIMEOUT_MS = 500L
    }
}

/**
 * Posts saved for offline reading: one JSON file per key in app-private
 * storage. Keys get the same check as OFFLINE_KEY in src/hosts/types.ts.
 */
class OfflineFiles(private val dir: File) {
    private val keyPattern = Regex("^[a-z]+(?::[A-Za-z0-9_]{1,40})?$")

    private fun file(key: String): File {
        require(keyPattern.matches(key)) { "Invalid key" }
        return File(dir, key.replace(":", "-") + ".json")
    }

    @Synchronized
    fun get(key: String): Any {
        val file = file(key)
        if (!file.exists()) return JSONObject.NULL
        return JSONObject(file.readText()).get("value")
    }

    @Synchronized
    fun set(key: String, value: Any) {
        val file = file(key)
        dir.mkdirs()
        val temp = File(file.path + ".tmp")
        // Wrapped, so any JSON value (a string too) reads back as it was.
        temp.writeText(JSONObject().put("value", value).toString())
        temp.renameTo(file)
    }

    @Synchronized
    fun remove(keys: JSONArray) {
        for (i in 0 until keys.length()) file(keys.getString(i)).delete()
    }
}

/**
 * The media viewer's downloads, into the shared Downloads folder: a remote file
 * through DownloadManager (without cookies), and a file the reader built (a
 * v.redd.it video joined with its sound) through MediaStore, sent in pieces.
 * Neither needs a storage permission from API 29. Called on one thread only.
 */
class Downloads(context: Context, private val notify: (String) -> Unit) {
    private val context = context.applicationContext
    private class Pending(val uri: Uri, val output: OutputStream) {
        var size = 0L
    }
    private val pending = HashMap<Int, Pending>()
    private var nextId = 0

    fun handle(method: String, args: JSONObject): Any = when (method) {
        "downloads.url" -> enqueue(args.optString("url"), args.optString("filename"))
        "downloads.begin" -> begin(args.optString("filename"), args.optString("type"))
        "downloads.chunk" -> chunk(args.getInt("id"), args.getString("data"))
        "downloads.end" -> end(args.getInt("id"))
        "downloads.abort" -> abort(args.getInt("id"))
        else -> throw IllegalArgumentException("Unsupported method")
    }

    private fun enqueue(value: String, filename: String): Any {
        val uri = Uri.parse(value)
        require(uri.scheme == "https" && !uri.host.isNullOrEmpty()) { "Not an https URL" }
        val name = filename.takeIf { FILE_NAME.matches(it) }
            ?: URLUtil.guessFileName(value, null, null).replace(Regex("[^\\w.-]"), "_")
        val request = DownloadManager.Request(uri)
            .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
            .setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name)
        context.getSystemService(DownloadManager::class.java).enqueue(request)
        notify("Downloading $name")
        return JSONObject.NULL
    }

    private fun begin(filename: String, type: String): Int {
        require(FILE_NAME.matches(filename)) { "Invalid file name" }
        require(MIME_TYPE.matches(type)) { "Invalid type" }
        val resolver = context.contentResolver
        val values = ContentValues().apply {
            put(MediaStore.Downloads.DISPLAY_NAME, filename)
            put(MediaStore.Downloads.MIME_TYPE, type)
            put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
            put(MediaStore.Downloads.IS_PENDING, 1)
        }
        val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
            ?: throw IllegalStateException("Can't save to Downloads")
        val output = try {
            resolver.openOutputStream(uri) ?: throw IllegalStateException("Can't save to Downloads")
        } catch (error: Exception) {
            resolver.delete(uri, null, null)
            throw error
        }
        val id = ++nextId
        pending[id] = Pending(uri, output)
        return id
    }

    private fun chunk(id: Int, data: String): Any {
        val file = pending[id] ?: throw IllegalArgumentException("No such download")
        try {
            val bytes = Base64.decode(data, Base64.DEFAULT)
            file.size += bytes.size
            if (file.size > SAVE_MAX_BYTES) throw IllegalStateException("Too large")
            file.output.write(bytes)
        } catch (error: Exception) {
            abort(id)
            throw error
        }
        return JSONObject.NULL
    }

    private fun end(id: Int): Any {
        val file = pending.remove(id) ?: throw IllegalArgumentException("No such download")
        try {
            file.output.close()
            val done = ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }
            context.contentResolver.update(file.uri, done, null, null)
        } catch (error: Exception) {
            context.contentResolver.delete(file.uri, null, null)
            throw error
        }
        notify("Saved to Downloads")
        return JSONObject.NULL
    }

    private fun abort(id: Int): Any {
        val file = pending.remove(id) ?: return JSONObject.NULL
        runCatching { file.output.close() }
        runCatching { context.contentResolver.delete(file.uri, null, null) }
        return JSONObject.NULL
    }

    /** Drops every unfinished file, when the reader that was sending them is gone. */
    fun abortAll() {
        for (id in pending.keys.toList()) abort(id)
    }

    private companion object {
        val FILE_NAME = Regex("^[\\w-][\\w.-]{0,119}\\.\\w{1,10}$")
        val MIME_TYPE = Regex("^(?:image|video|audio)/[\\w.+-]{1,60}$")
        const val SAVE_MAX_BYTES = 1L shl 30
    }
}

/** The reader's storage: one JSON object in app-private storage. */
class JsonFileStorage(private val file: File) {
    private val data: JSONObject =
        runCatching { JSONObject(file.readText()) }.getOrDefault(JSONObject())

    @Synchronized
    fun getAll(): JSONObject = JSONObject(data.toString())

    /** A copy of one object entry, or null. */
    @Synchronized
    fun getObject(key: String): JSONObject? = data.optJSONObject(key)?.let { JSONObject(it.toString()) }

    @Synchronized
    fun set(items: JSONObject) {
        for (key in items.keys()) data.put(key, items.get(key))
        save()
    }

    @Synchronized
    fun remove(keys: JSONArray) {
        for (i in 0 until keys.length()) data.remove(keys.getString(i))
        save()
    }

    private fun save() {
        val temp = File(file.path + ".tmp")
        temp.writeText(data.toString())
        temp.renameTo(file)
    }
}
