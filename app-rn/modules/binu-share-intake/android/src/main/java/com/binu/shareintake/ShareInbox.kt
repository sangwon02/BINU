package com.binu.shareintake

import android.content.Context
import android.net.Uri
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.util.UUID

/** `MEDIA_ALBUM_MAX` (src/features/chats/normal-media-body-codec.ts). */
internal const val MAX_PHOTOS = 10

/** `INLINE_MEDIA_MAX_BYTES` (src/crypto/normal/media/media.ts). */
internal const val MAX_PHOTO_BYTES = 48L * 1024 * 1024

private const val INBOX_DIRECTORY = "share-inbox"
private const val MANIFEST = "manifest.json"
private const val MANIFEST_TEMP = "manifest.json.tmp"
private const val PUBLISHED_MAX_AGE_MS = 72L * 60 * 60 * 1000
private const val UNPUBLISHED_MAX_AGE_MS = 60L * 60 * 1000
private val BATCH_ID = Regex("[0-9a-f-]{36}")
private val PHOTO_FILE = Regex("[0-9]+\\.[a-z]+")

internal class StoredPhoto(
    val file: String,
    val mimeType: String,
    val fileSize: Long,
    val width: Int,
    val height: Int,
)

private class PendingBatch(
    val id: String,
    val createdAt: Long,
    val photos: List<Map<String, Any>>,
    val skipped: Int,
)

/**
 * 공유 받은 사진 저장소 — `noBackupFilesDir/share-inbox/<batchId>/`. 형식은 README.md.
 *
 * manifest 를 맨 마지막에 임시 파일 + rename 으로 쓴다. 프로세스가 복사 중에 죽으면 manifest 없는
 * 폴더만 남고, 그 폴더는 목록에 나오지 않다가 1시간 뒤 지워진다.
 */
internal class ShareInbox(context: Context) {
    private val root = File(context.noBackupFilesDir, INBOX_DIRECTORY)

    fun createBatchDirectory(): File {
        val directory = File(root, UUID.randomUUID().toString())
        if (!directory.mkdirs()) throw IOException("공유 묶음 폴더를 만들지 못했다")
        return directory
    }

    fun publish(directory: File, photos: List<StoredPhoto>, skipped: Int) {
        val entries = JSONArray()
        for (photo in photos) {
            entries.put(
                JSONObject()
                    .put("file", photo.file)
                    .put("mimeType", photo.mimeType)
                    .put("fileSize", photo.fileSize)
                    .put("width", photo.width)
                    .put("height", photo.height),
            )
        }
        val manifest = JSONObject()
            .put("id", directory.name)
            .put("createdAt", System.currentTimeMillis())
            .put("skipped", skipped)
            .put("photos", entries)
        val temp = File(directory, MANIFEST_TEMP)
        temp.writeText(manifest.toString())
        if (!temp.renameTo(File(directory, MANIFEST))) throw IOException("manifest 를 공개하지 못했다")
    }

    /** 오래된 순. 지날 때 기한이 지난 폴더를 지운다. */
    fun list(): List<Map<String, Any>> {
        val now = System.currentTimeMillis()
        return root.listFiles().orEmpty()
            .filter { it.isDirectory }
            .mapNotNull { readBatch(it, now) }
            .sortedWith(compareBy<PendingBatch>({ it.createdAt }, { it.id }))
            .map { batch ->
                mapOf(
                    "id" to batch.id,
                    "createdAt" to batch.createdAt.toDouble(),
                    "photos" to batch.photos,
                    "skipped" to batch.skipped,
                )
            }
    }

    fun delete(id: String) {
        if (BATCH_ID.matches(id)) File(root, id).deleteRecursively()
    }

    /** 보낸 사진 한 장. manifest 는 그대로 둔다 — 없어진 파일은 목록이 뺀다. */
    fun deletePhoto(id: String, file: String) {
        if (BATCH_ID.matches(id) && PHOTO_FILE.matches(file)) File(File(root, id), file).delete()
    }

    fun clear() {
        root.deleteRecursively()
    }

    private fun readBatch(directory: File, now: Long): PendingBatch? {
        val manifest = File(directory, MANIFEST)
        if (!manifest.isFile) {
            if (now - directory.lastModified() > UNPUBLISHED_MAX_AGE_MS) directory.deleteRecursively()
            return null
        }
        val batch = try {
            parse(directory, manifest)
        } catch (_: Exception) {
            null
        }
        if (batch == null || batch.photos.isEmpty() || now - batch.createdAt > PUBLISHED_MAX_AGE_MS) {
            directory.deleteRecursively()
            return null
        }
        return batch
    }

    private fun parse(directory: File, manifest: File): PendingBatch {
        val json = JSONObject(manifest.readText())
        val entries = json.getJSONArray("photos")
        val photos = ArrayList<Map<String, Any>>()
        for (i in 0 until entries.length()) {
            val entry = entries.getJSONObject(i)
            val file = File(directory, entry.getString("file"))
            // 이미 보내서 지운 사진이다. 못 보낸 사진(`skipped`)이 아니다.
            if (!file.isFile) continue
            photos.add(
                mapOf(
                    "uri" to Uri.fromFile(file).toString(),
                    "fileName" to file.name,
                    "mimeType" to entry.getString("mimeType"),
                    "fileSize" to entry.getLong("fileSize").toDouble(),
                    "width" to entry.getInt("width"),
                    "height" to entry.getInt("height"),
                ),
            )
        }
        return PendingBatch(directory.name, json.getLong("createdAt"), photos, json.optInt("skipped"))
    }
}
