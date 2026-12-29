package com.binu.notificationavatar

import android.app.Notification
import android.app.NotificationManager
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.BitmapShader
import android.graphics.Canvas
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Shader
import android.net.Uri
import android.util.Log
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlin.math.max
import kotlin.math.min

/**
 * 앱이 띄운 채팅 알림에 보낸 사람 프사를 큰 아이콘(알림 왼쪽 동그라미)으로 붙인다 (2026-11-09).
 *
 * expo-notifications 의 로컬 알림 요청에는 이미지 · 큰 아이콘 필드가 없다(원격 FCM 만 이미지를 읽는다).
 * 그래서 expo 가 올린 알림을 **같은 tag · id 로 다시 올리며** 큰 아이콘만 바꾼다. `recoverBuilder` 가
 * 채널 · 탭 동작(PendingIntent) · expo 가 심어 둔 extras 를 그대로 옮기므로 탭하면 예전처럼 그 방이
 * 열리고, `setOnlyAlertOnce` 라 소리 · 진동이 다시 나지 않는다.
 *
 * expo 는 알림을 `tag = 요청 identifier`, `id = 0` 으로 올린다(`ExpoPresentationDelegate`).
 */
class BinuNotificationAvatarModule : Module() {

    private val context: Context
        get() = requireNotNull(appContext.reactContext) { "BinuNotificationAvatar: React context 없음" }

    override fun definition() = ModuleDefinition {
        Name("BinuNotificationAvatar")

        /**
         * `identifier` 알림이 떠 있으면 `fileUri`(내려받은 프사 · file://) 를 큰 아이콘으로 붙이고 true.
         * 아직 안 떴으면 false — JS 가 잠깐 뒤 다시 부른다. 이미 지운 알림은 되살리지 않는다.
         */
        AsyncFunction("apply") { identifier: String, fileUri: String ->
            apply(identifier, fileUri)
        }
    }

    private fun apply(identifier: String, fileUri: String): Boolean {
        val manager = context.getSystemService(NotificationManager::class.java) ?: return false
        val posted = manager.activeNotifications.firstOrNull {
            it.tag == identifier && it.id == EXPO_NOTIFY_ID
        } ?: return false
        val avatar = loadCircle(fileUri) ?: return true // 사진이 깨졌다 — 다시 불러도 같다
        return try {
            val updated = Notification.Builder.recoverBuilder(context, posted.notification)
                .setLargeIcon(avatar)
                .setOnlyAlertOnce(true)
                .build()
            manager.notify(identifier, EXPO_NOTIFY_ID, updated)
            true
        } catch (e: Exception) {
            // 프사 때문에 알림이 사라지면 안 된다 — 예전 알림은 그대로 떠 있다.
            Log.w(TAG, "large icon update failed", e)
            true
        }
    }

    private fun loadCircle(fileUri: String): Bitmap? {
        val path = Uri.parse(fileUri).path ?: return null
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(path, bounds)
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
        var sample = 1
        while (min(bounds.outWidth, bounds.outHeight) / (sample * 2) >= ICON_PX) sample *= 2
        val source = BitmapFactory.decodeFile(path, BitmapFactory.Options().apply { inSampleSize = sample })
            ?: return null

        // 가운데를 정사각형으로 채워(center-crop) 동그랗게 자른다.
        val scale = ICON_PX.toFloat() / min(source.width, source.height)
        val matrix = Matrix().apply {
            setScale(scale, scale)
            postTranslate((ICON_PX - source.width * scale) / 2f, (ICON_PX - source.height * scale) / 2f)
        }
        val shader = BitmapShader(source, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP).apply {
            setLocalMatrix(matrix)
        }
        val out = Bitmap.createBitmap(ICON_PX, ICON_PX, Bitmap.Config.ARGB_8888)
        val radius = max(ICON_PX, 1) / 2f
        Canvas(out).drawCircle(radius, radius, radius, Paint(Paint.ANTI_ALIAS_FLAG).apply { this.shader = shader })
        if (source !== out) source.recycle()
        return out
    }

    private companion object {
        const val TAG = "BinuNotificationAvatar"
        /** `ExpoPresentationDelegate.ANDROID_NOTIFICATION_ID`. */
        const val EXPO_NOTIFY_ID = 0
        /** 큰 아이콘 한 변(px) — 시스템이 줄여 그린다. */
        const val ICON_PX = 192
    }
}
