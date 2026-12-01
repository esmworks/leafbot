package expo.modules.composerpaste

import android.app.Activity
import android.content.Context
import android.net.Uri
import android.view.View
import android.view.inputmethod.InputMethodManager
import android.webkit.MimeTypeMap
import android.widget.EditText
import androidx.core.view.ContentInfoCompat
import androidx.core.view.OnReceiveContentListener
import androidx.core.view.ViewCompat
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.util.UUID
import java.util.WeakHashMap

/**
 * React Native's text box takes only text: a pasted picture, or one the keyboard offers from the
 * clipboard, never reaches the app. The text box marked with `nativeID` `chat-composer` is taught to
 * take pictures, through Android's one way of receiving content (Paste in the menu, the keyboard's
 * picture suggestions, dropped content), and hands each picture to JavaScript as a file, which the
 * composer attaches like a chosen photo. Every other text box keeps React Native's behaviour.
 */
class ComposerPasteModule : Module() {
  private val watched = WeakHashMap<View, Unit>()

  override fun definition() = ModuleDefinition {
    Name("ComposerPaste")
    Events("onPasteImages")

    OnCreate { appContext.currentActivity?.let(::watch) }
    OnActivityEntersForeground { appContext.currentActivity?.let(::watch) }
  }

  /** Looks at each text box that takes focus in the activity, so the composer can be taught. */
  private fun watch(activity: Activity) {
    activity.runOnUiThread {
      val decor = activity.window?.decorView ?: return@runOnUiThread
      if (watched.containsKey(decor)) return@runOnUiThread
      watched[decor] = Unit
      decor.viewTreeObserver.addOnGlobalFocusChangeListener { _, now -> (now as? EditText)?.let(::teach) }
      (decor.findFocus() as? EditText)?.let(::teach)
    }
  }

  private fun teach(view: EditText) {
    if (!isComposer(view) || ViewCompat.getOnReceiveContentMimeTypes(view) != null) return
    ViewCompat.setOnReceiveContentListener(view, arrayOf("image/*"), receiver)
    // The keyboard learns which content the box takes when its connection is made: make it again.
    (view.context.getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager)?.restartInput(view)
  }

  /** Where React Native keeps a view's `nativeID`; looked up by name, as this module is built without React Native. */
  private var nativeIdKey = 0

  private fun isComposer(view: View): Boolean {
    if (nativeIdKey == 0) {
      nativeIdKey = view.resources.getIdentifier("view_tag_native_id", "id", view.context.packageName)
    }
    return nativeIdKey != 0 && view.getTag(nativeIdKey) == COMPOSER_ID
  }

  private val receiver = OnReceiveContentListener { view, payload ->
    val context = view.context.applicationContext
    if (!isComposer(view)) return@OnReceiveContentListener payload
    val split = payload.partition { item -> item.uri?.let { isPicture(context, it) } == true }
    val pictures: ContentInfoCompat? = split.first
    if (pictures != null) {
      val uris = (0 until pictures.clip.itemCount).mapNotNull { pictures.clip.getItemAt(it).uri }
      // Copied away from the UI thread; the app may read the picture for as long as it is offered.
      Thread {
        val files = uris.mapNotNull { save(context, it) }
        if (files.isNotEmpty()) sendEvent("onPasteImages", mapOf("files" to files))
      }.start()
    }
    // Text that came along with the picture still goes into the box.
    split.second
  }

  private fun isPicture(context: Context, uri: Uri) =
    context.contentResolver.getType(uri)?.startsWith("image/") == true

  /** Copies one picture to a file the composer can upload. */
  private fun save(context: Context, uri: Uri): Map<String, Any>? =
    try {
      val type = context.contentResolver.getType(uri) ?: "image/jpeg"
      val ext = MimeTypeMap.getSingleton().getExtensionFromMimeType(type) ?: "jpg"
      val file = File(context.cacheDir, "pasted-${UUID.randomUUID()}.$ext")
      val copied =
        context.contentResolver.openInputStream(uri)?.use { input ->
          file.outputStream().use { input.copyTo(it) }
        }
      if (copied == null) null
      else mapOf("uri" to Uri.fromFile(file).toString(), "mimeType" to type, "size" to file.length())
    } catch (e: Exception) {
      null
    }

  private companion object {
    const val COMPOSER_ID = "chat-composer"
  }
}
