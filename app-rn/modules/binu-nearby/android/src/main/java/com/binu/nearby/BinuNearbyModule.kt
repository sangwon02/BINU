package com.binu.nearby

import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.os.Build
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * 앱(JS) → 주변 친구 찾기 브리지. JS 는 `src/features/nearby/nearby-native.ts` 에서 부른다.
 *
 * 권한(BLUETOOTH_SCAN · ADVERTISE · CONNECT, 12 미만은 위치)은 JS 가 먼저 받는다 — 여기서는
 * 없으면 `onState("unauthorized")` 로 알리고 멈춘다.
 *
 * 블루투스를 끄고 켜는 것도 본다 (2026-10-30). 예전에는 찾는 도중 블루투스를 껐다 켜면 조용히 죽은
 * 채로 남았다 — 화면엔 "찾고 있어요" 인데 스캔도 광고도 없었다. 이제 꺼지면 세션을 멈추고
 * `poweredOff`, 켜지면 `poweredOn` 을 알린다. 다시 시작은 JS 가 한다 — 안드로이드의 스캔 시작 횟수
 * 한도(30초에 5회)를 보안 모듈과 함께 세는 곳이 JS(`ble-scan-budget`)라서다.
 */
class BinuNearbyModule : Module() {

    private var session: NearbySession? = null
    private var adapterReceiver: BroadcastReceiver? = null

    private val context: Context
        get() = requireNotNull(appContext.reactContext) { "BinuNearby: React context 없음" }

    override fun definition() = ModuleDefinition {
        Name("BinuNearby")

        Events("onPeer", "onState")

        /**
         * 이 기기가 BLE 를 쓸 수 있나(에뮬레이터는 보통 false). **하드웨어만** 본다 — 블루투스가 꺼져
         * 있어도 true 다(그때는 start 가 `poweredOff` 를 알린다). 예전에는 `bluetoothLeScanner` 를 봐서
         * 블루투스가 꺼진 폰을 "이 기기에서는 못 써요" 로 굳혔다.
         */
        Function("isSupported") {
            val hasLe = context.packageManager.hasSystemFeature(PackageManager.FEATURE_BLUETOOTH_LE)
            hasLe && adapterOf(context) != null
        }

        /** 찾기 시작 — 이미 돌고 있으면 멈추고 새로 시작한다. */
        Function("start") { name: String ->
            session?.stop()
            watchAdapter()
            session = NearbySession(
                context,
                name,
                onPeer = { peer, rssi -> sendEvent("onPeer", mapOf("username" to peer, "rssi" to rssi)) },
                onState = { state -> sendEvent("onState", mapOf("state" to state)) },
            ).also { it.start() }
        }

        Function("stop") {
            session?.stop()
            session = null
            unwatchAdapter()
        }

        OnDestroy {
            session?.stop()
            session = null
            unwatchAdapter()
        }
    }

    /** 블루투스 켜짐 · 꺼짐을 듣는다(찾는 동안만). 꺼지면 세션을 멈추고 알린다. */
    private fun watchAdapter() {
        if (adapterReceiver != null) return
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(ctx: Context?, intent: Intent?) {
                when (intent?.getIntExtra(BluetoothAdapter.EXTRA_STATE, BluetoothAdapter.ERROR)) {
                    BluetoothAdapter.STATE_TURNING_OFF, BluetoothAdapter.STATE_OFF -> {
                        session?.stop()
                        sendEvent("onState", mapOf("state" to "poweredOff"))
                    }
                    BluetoothAdapter.STATE_ON -> sendEvent("onState", mapOf("state" to "poweredOn"))
                }
            }
        }
        val filter = IntentFilter(BluetoothAdapter.ACTION_STATE_CHANGED)
        // 시스템 방송이라 다른 앱이 보낼 수 없지만, 13+ 는 플래그를 꼭 달아야 한다.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            context.registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED)
        } else {
            context.registerReceiver(receiver, filter)
        }
        adapterReceiver = receiver
    }

    private fun unwatchAdapter() {
        val receiver = adapterReceiver ?: return
        adapterReceiver = null
        // 앱이 내려가는 중이면 React context 가 이미 없을 수 있다 — 그때는 시스템이 함께 푼다.
        val ctx = appContext.reactContext ?: return
        try {
            ctx.unregisterReceiver(receiver)
        } catch (_: IllegalArgumentException) {
            // 이미 풀렸다.
        }
    }

    private fun adapterOf(ctx: Context): BluetoothAdapter? =
        (ctx.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager)?.adapter
}
