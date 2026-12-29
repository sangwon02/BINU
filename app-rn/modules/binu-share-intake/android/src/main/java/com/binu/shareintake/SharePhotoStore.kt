package com.binu.shareintake

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.media.ExifInterface
import android.net.Uri
import android.os.Build
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream

private const val COPY_BUFFER_BYTES = 64 * 1024
private const val HEAD_BYTES = 12
private const val PROBE_SIDE = 256
private const val JPEG_QUALITY = 90

/** 변환할 때 풀어 놓는 크기 상한. 2억 화소 사진을 그대로 풀면 메모리가 모자란다. */
private const val MAX_CONVERT_PIXELS = 48_000_000L

private const val MIME_JPEG = "image/jpeg"

private class KeptFormat(val extension: String, val mimeType: String)

private val JPEG = KeptFormat("jpg", MIME_JPEG)
private val PNG = KeptFormat("png", "image/png")
private val GIF = KeptFormat("gif", "image/gif")
private val WEBP = KeptFormat("webp", "image/webp")

private val JPEG_HEAD = byteArrayOf(0xFF.toByte(), 0xD8.toByte(), 0xFF.toByte())
private val PNG_HEAD = byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A)
private val GIF_HEAD = "GIF8".toByteArray(Charsets.US_ASCII)
private val RIFF_HEAD = "RIFF".toByteArray(Charsets.US_ASCII)
private val WEBP_MARK = "WEBP".toByteArray(Charsets.US_ASCII)

private class PixelSize(val width: Int, val height: Int)

/**
 * 사진 한 장을 묶음 폴더에 넣는다. 규칙은 README.md(정리 규칙) · iOS 는 `targets/share/SharePhotoStore.swift`.
 *
 * 공유한 앱이 말하는 MIME · 파일 이름은 믿지 않는다 — 파일 앞부분으로 형식을 고르고, 풀어 볼 수 있어야
 * 이미지로 친다. 파일 이름은 순번으로 만든다.
 */
internal object SharePhotoStore {
    /** 쓸 수 없는 사진이면 null. 읽거나 풀다 실패하면 던진다 — `ShareIntakeCapture` 가 그 사진만 뺀다. */
    fun store(context: Context, uri: Uri, directory: File, index: Int): StoredPhoto? {
        val incoming = File(directory, "$index.part")
        try {
            if (!copyBounded(context, uri, incoming)) return null
            val format = sniff(incoming)
            return if (format != null) keep(incoming, directory, index, format) else convertToJpeg(incoming, directory, index)
        } finally {
            incoming.delete()
        }
    }

    /** 크기를 미리 알 수 없는 제공 앱도 있어서 복사하면서 센다. */
    private fun copyBounded(context: Context, uri: Uri, target: File): Boolean {
        val input = context.contentResolver.openInputStream(uri) ?: return false
        var total = 0L
        input.use { source ->
            FileOutputStream(target).use { sink ->
                val buffer = ByteArray(COPY_BUFFER_BYTES)
                var read = source.read(buffer)
                while (read >= 0) {
                    total += read
                    if (total > MAX_PHOTO_BYTES) return false
                    sink.write(buffer, 0, read)
                    read = source.read(buffer)
                }
            }
        }
        return total > 0
    }

    private fun sniff(file: File): KeptFormat? {
        val head = ByteArray(HEAD_BYTES)
        val read = FileInputStream(file).use { it.read(head) }
        if (read < HEAD_BYTES) return null
        return when {
            head.startsWith(JPEG_HEAD) -> JPEG
            head.startsWith(PNG_HEAD) -> PNG
            head.startsWith(GIF_HEAD) -> GIF
            head.startsWith(RIFF_HEAD) && head.startsWith(WEBP_MARK, offset = 8) -> WEBP
            else -> null
        }
    }

    private fun ByteArray.startsWith(prefix: ByteArray, offset: Int = 0): Boolean =
        prefix.indices.all { i -> this[offset + i] == prefix[i] }

    private fun keep(incoming: File, directory: File, index: Int, format: KeptFormat): StoredPhoto? {
        val size = decodableSize(incoming) ?: return null
        val sideways = isSideways(incoming)
        val target = File(directory, "$index.${format.extension}")
        if (!incoming.renameTo(target)) return null
        return StoredPhoto(
            file = target.name,
            mimeType = format.mimeType,
            fileSize = target.length(),
            width = if (sideways) size.height else size.width,
            height = if (sideways) size.width else size.height,
        )
    }

    /** 머리만 보면 깨진 파일도 지나간다. 아주 작게 한 번 풀어 본다. */
    private fun decodableSize(file: File): PixelSize? {
        val size = headerSize(file) ?: return null
        val probe = BitmapFactory.Options().apply {
            inSampleSize = Integer.highestOneBit(maxOf(size.width, size.height) / PROBE_SIDE).coerceAtLeast(1)
        }
        val bitmap = BitmapFactory.decodeFile(file.path, probe) ?: return null
        bitmap.recycle()
        return size
    }

    private fun headerSize(file: File): PixelSize? {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(file.path, bounds)
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
        return PixelSize(bounds.outWidth, bounds.outHeight)
    }

    /** 말풍선 칸 크기가 맞도록 EXIF 회전을 넓이 · 높이에 반영한다(5~8 은 가로세로가 바뀐다). */
    private fun isSideways(file: File): Boolean {
        val orientation = try {
            ExifInterface(file.path).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)
        } catch (_: Exception) {
            ExifInterface.ORIENTATION_NORMAL
        }
        return orientation in ExifInterface.ORIENTATION_TRANSPOSE..ExifInterface.ORIENTATION_ROTATE_270
    }

    private fun convertToJpeg(incoming: File, directory: File, index: Int): StoredPhoto? {
        val bitmap = decodeUpright(incoming) ?: return null
        val target = File(directory, "$index.jpg")
        try {
            val written = FileOutputStream(target).use { sink ->
                bitmap.compress(Bitmap.CompressFormat.JPEG, JPEG_QUALITY, sink)
            }
            if (!written || target.length() > MAX_PHOTO_BYTES) {
                target.delete()
                return null
            }
            return StoredPhoto(target.name, MIME_JPEG, target.length(), bitmap.width, bitmap.height)
        } finally {
            bitmap.recycle()
        }
    }

    /** ImageDecoder 는 회전을 적용해서 풀어 준다. HEIC 는 API 28 부터 풀린다. */
    private fun decodeUpright(file: File): Bitmap? {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            return ImageDecoder.decodeBitmap(ImageDecoder.createSource(file)) { decoder, info, _ ->
                decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
                decoder.setTargetSampleSize(sampleSizeFor(info.size.width, info.size.height))
            }
        }
        val size = headerSize(file) ?: return null
        val options = BitmapFactory.Options().apply {
            inSampleSize = sampleSizeFor(size.width, size.height)
        }
        return BitmapFactory.decodeFile(file.path, options)
    }

    private fun sampleSizeFor(width: Int, height: Int): Int {
        val pixels = width.toLong() * height
        var sample = 1
        while (pixels / (sample.toLong() * sample) > MAX_CONVERT_PIXELS) sample *= 2
        return sample
    }
}
