package com.binu.shareintake

import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.widget.Toast
import java.io.File
import java.util.Locale
import java.util.concurrent.Executors

private const val TAG = "BinuShareIntake"

/**
 * 공유 인텐트(SEND · SEND_MULTIPLE)를 받아 사진을 저장소로 옮긴다.
 *
 * `MainActivity` 가 부른다(plugins/withAndroidShareIntake.js). 인텐트의 사진 목록은 이 호출 안에서
 * 읽는다 — 호출이 끝나면 `onNewIntent` 가 extras 를 지운다. 복사는 백그라운드 스레드 한 개에서 차례로
 * 하므로 공유가 겹쳐 와도 섞이지 않고 화면도 막지 않는다.
 *
 * 읽기 권한은 인텐트를 받은 태스크가 살아 있는 동안 유지된다. `takePersistableUriPermission` 은 쓰지
 * 않는다 — 보통 공유로는 허용되지 않는다.
 */
object ShareIntakeCapture {
    private val worker = Executors.newSingleThreadExecutor { task ->
        Thread(task, "binu-share-intake")
    }

    @Volatile
    private var listener: (() -> Unit)? = null

    @JvmStatic
    fun capture(context: Context, intent: Intent?) {
        if (intent == null) return
        if (intent.action != Intent.ACTION_SEND && intent.action != Intent.ACTION_SEND_MULTIPLE) return
        val appContext = context.applicationContext
        val uris = try {
            sharedUris(intent)
        } catch (e: Exception) {
            // 다른 앱이 준 extras 를 풀다 실패할 수 있다.
            Log.w(TAG, "공유 인텐트를 읽지 못했다", e)
            emptyList()
        }
        worker.execute { storeBatch(appContext, uris) }
    }

    internal fun setListener(next: () -> Unit) {
        listener = next
    }

    /** 다시 불러온 모듈이 먼저 등록했으면 건드리지 않는다. */
    internal fun clearListener(current: () -> Unit) {
        if (listener === current) listener = null
    }

    /** EXTRA_STREAM 과 ClipData 는 보통 같은 uri 를 담는다. 순서를 지키며 겹침을 없앤다. */
    @Suppress("DEPRECATION")
    private fun sharedUris(intent: Intent): List<Uri> {
        val found = LinkedHashSet<Uri>()
        when (val stream = intent.extras?.get(Intent.EXTRA_STREAM)) {
            is Uri -> found.add(stream)
            is Iterable<*> -> stream.filterIsInstanceTo(found, Uri::class.java)
        }
        val clip = intent.clipData
        if (clip != null) {
            for (i in 0 until clip.itemCount) {
                clip.getItemAt(i).uri?.let { found.add(it) }
            }
        }
        return found.toList()
    }

    private fun storeBatch(context: Context, uris: List<Uri>) {
        try {
            val inbox = ShareInbox(context)
            val directory = inbox.createBatchDirectory()
            val photos = ArrayList<StoredPhoto>()
            var skipped = 0
            for (uri in uris) {
                val photo = if (photos.size < MAX_PHOTOS) storePhoto(context, uri, directory, photos.size) else null
                if (photo != null) photos.add(photo) else skipped += 1
            }
            if (photos.isEmpty()) {
                directory.deleteRecursively()
                showNothingUsable(context)
                return
            }
            inbox.publish(directory, photos, skipped)
        } catch (e: Exception) {
            Log.w(TAG, "공유 사진을 저장하지 못했다", e)
            showNothingUsable(context)
            return
        }
        runCatching { listener?.invoke() }
    }

    /** 앱 자신의 provider 를 가리키는 uri 로 앱 안 파일을 끌어내지 못하게 한다. */
    private fun isForeignContentUri(context: Context, uri: Uri): Boolean {
        if (uri.scheme != ContentResolver.SCHEME_CONTENT) return false
        val authority = uri.authority?.substringAfterLast('@') ?: return false
        return context.packageManager.resolveContentProvider(authority, 0)?.packageName != context.packageName
    }

    private fun storePhoto(context: Context, uri: Uri, directory: File, index: Int): StoredPhoto? {
        return try {
            if (isForeignContentUri(context, uri)) SharePhotoStore.store(context, uri, directory, index) else null
        } catch (e: Exception) {
            // 권한 만료(SecurityException) · 제공 앱 오류 · 깨진 파일 · 저장 공간 부족은 그 사진만 뺀다.
            Log.w(TAG, "공유 사진 한 장을 건너뛴다", e)
            null
        } catch (e: OutOfMemoryError) {
            // 백그라운드 스레드라 잡지 않으면 앱이 죽는다.
            Log.w(TAG, "공유 사진이 너무 커서 건너뛴다", e)
            null
        }
    }

    private fun showNothingUsable(context: Context) {
        val message = if (Locale.getDefault().language == Locale.KOREAN.language) {
            "보낼 수 있는 사진이 없어요."
        } else {
            "There are no photos to send."
        }
        Handler(Looper.getMainLooper()).post {
            Toast.makeText(context, message, Toast.LENGTH_LONG).show()
        }
    }
}
