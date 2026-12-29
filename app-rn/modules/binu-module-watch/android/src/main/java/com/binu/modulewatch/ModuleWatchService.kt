package com.binu.modulewatch

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.util.Log

private const val TAG = "BinuModuleWatch"
private const val CHANNEL_ID = "module-watch"
private const val NOTIFICATION_ID = 0x4D57
private const val ACTION_STOP = "com.binu.modulewatch.STOP"
private const val EXTRA_TEXT = "text"

/** 앱이 잠들지 않게 붙들기만 한다. 블루투스 연결은 앱(react-native-ble-plx)이 그대로 갖고 있다. */
class ModuleWatchService : Service() {

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            // 번호를 준다 — 그 사이 다시 시작했으면(곧바로 또 나감) 멈추지 않는다.
            stopSelf(startId)
            return START_NOT_STICKY
        }
        try {
            val notification = notification(intent?.getStringExtra(EXTRA_TEXT) ?: "")
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(
                    NOTIFICATION_ID,
                    notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE,
                )
            } else {
                startForeground(NOTIFICATION_ID, notification)
            }
            // 그새 멈추라고 했으면(곧바로 돌아옴) 살리지 않는다 — 뒤따라오는 멈춤 명령이 서비스를 끝낸다.
            if (running) onShown?.invoke()
        } catch (e: Exception) {
            Log.w(TAG, "startForeground failed", e)
            stopSelf()
        }
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        onGone?.invoke()
        super.onDestroy()
    }

    private fun notification(text: String): Notification {
        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            getSystemService(NotificationManager::class.java).createNotificationChannel(
                NotificationChannel(CHANNEL_ID, text, NotificationManager.IMPORTANCE_LOW).apply {
                    setShowBadge(false)
                },
            )
            Notification.Builder(this, CHANNEL_ID)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this).setPriority(Notification.PRIORITY_LOW)
        }
        val open = packageManager.getLaunchIntentForPackage(packageName)?.let {
            PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_IMMUTABLE)
        }
        return builder
            .setSmallIcon(android.R.drawable.stat_sys_data_bluetooth)
            .setContentTitle(text)
            .setContentIntent(open)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .build()
    }

    companion object {
        /** 시작을 부탁했고 아직 멈추라고 하지 않았다. 메인 스레드에서만 읽고 쓴다. */
        private var running = false

        /** 알림이 올라간 뒤 · 서비스가 끝난 뒤에 메인 스레드에서 부른다. 앱 모듈이 JS 타이머를 살리고 놓는다. */
        @Volatile var onShown: (() -> Unit)? = null
        @Volatile var onGone: (() -> Unit)? = null

        /** 못 띄우면 false — 그때는 예전처럼 OS 가 앱을 재운다. */
        fun start(context: Context, text: String): Boolean {
            // 앱이 모듈을 찾을 때 보는 권한과 같다(ble-permissions.ts) — 없으면 뒤에서 찾지도 못하니 올리지 않는다.
            // 안드로이드 14+ 는 CONNECT 없이 connectedDevice 서비스를 올리면 앱이 죽는다.
            val needed = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                arrayOf(Manifest.permission.BLUETOOTH_CONNECT, Manifest.permission.BLUETOOTH_SCAN)
            } else {
                arrayOf(Manifest.permission.ACCESS_FINE_LOCATION)
            }
            if (needed.any { context.checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED }) {
                return false
            }
            val intent = Intent(context, ModuleWatchService::class.java).putExtra(EXTRA_TEXT, text)
            return try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    context.startForegroundService(intent)
                } else {
                    context.startService(intent)
                }
                running = true
                true
            } catch (e: Exception) {
                Log.w(TAG, "start failed", e)
                false
            }
        }

        /**
         * 멈춤도 명령으로 보낸다 — `stopService` 는 방금 부탁한 시작이 `startForeground` 에 닿기 전에 끝낼 수
         * 있고, 그러면 안드로이드가 앱을 죽인다(잠깐 나갔다 바로 돌아올 때).
         */
        fun stop(context: Context) {
            if (!running) return
            running = false
            try {
                context.startService(
                    Intent(context, ModuleWatchService::class.java).setAction(ACTION_STOP),
                )
            } catch (e: Exception) {
                Log.w(TAG, "stop failed", e)
            }
        }
    }
}
