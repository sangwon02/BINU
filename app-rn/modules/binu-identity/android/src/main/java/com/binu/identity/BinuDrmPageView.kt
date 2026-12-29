package com.binu.identity

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.widget.ImageView
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView
import java.lang.ref.WeakReference

/** A native drawing surface: decoded page pixels never cross the JS/WebView bridge. */
class BinuDrmPageView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
    private val image = ImageView(context).also {
        it.scaleType = ImageView.ScaleType.FIT_CENTER
        it.setBackgroundColor(android.graphics.Color.BLACK)
        addView(it, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
    }
    private var bitmap: Bitmap? = null
    private var displayedHandle: String? = null

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        active = WeakReference(this)
    }

    override fun onDetachedFromWindow() {
        if (active?.get() === this) active = null
        clear()
        super.onDetachedFromWindow()
    }

    fun display(jpeg: ByteArray, handle: String) {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(jpeg, 0, jpeg.size, bounds)
        require(bounds.outWidth in 1..1600 && bounds.outHeight in 1..1600) { "Invalid page size" }
        val decoded = BitmapFactory.decodeByteArray(jpeg, 0, jpeg.size)
            ?: throw IllegalArgumentException("Invalid page image")
        post {
            if (!isAttachedToWindow || !BinuDrmPageCrypto.isActive(handle)) {
                decoded.recycle(); return@post
            }
            image.setImageBitmap(null)
            bitmap?.recycle()
            bitmap = decoded
            displayedHandle = handle
            image.setImageBitmap(decoded)
        }
    }

    fun clear(handle: String? = null) {
        if (handle != null && displayedHandle != handle) return
        image.setImageBitmap(null)
        bitmap?.recycle()
        bitmap = null
        displayedHandle = null
    }

    companion object {
        private var active: WeakReference<BinuDrmPageView>? = null
        fun current(): BinuDrmPageView? = active?.get()
    }
}
