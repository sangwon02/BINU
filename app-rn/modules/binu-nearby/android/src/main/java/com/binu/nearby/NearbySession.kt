package com.binu.nearby

import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothManager
import android.bluetooth.le.AdvertiseCallback
import android.bluetooth.le.AdvertiseData
import android.bluetooth.le.AdvertiseSettings
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanFilter
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.Context
import android.os.ParcelUuid

/**
 * 한 번의 "주변 찾기" — 내 이름을 알리고(advertise) 같은 서비스 UUID 를 듣는다(scan).
 *
 * 신호 모양(iOS 와 같은 계약 · README):
 * - 광고 패킷: 서비스 UUID [NearbyProtocol.SERVICE_UUID] 하나. 연결은 받지 않는다(non-connectable).
 * - 스캔 응답: 제조사 데이터(0xFFFF · 시험용 회사 ID) = "BN" + 이름(ASCII).
 *   iOS 는 제조사 데이터를 못 실어서 Local Name 을 싣는다 — 받는 쪽은 둘 다 읽는다.
 * - "이름" 은 username, 또는 서버가 준 임시 코드(`~` + 7자, 2026-10-30). 아이폰은 Local Name 자리가
 *   약 8바이트라 13자 username 이 잘려서 코드를 알린다. 안드로이드는 username 을 그대로 알린다(옛
 *   앱도 읽을 수 있게). 받은 코드를 username 으로 바꾸는 건 JS 가 서버에 묻는다.
 *
 * [stop] 뒤에 오는 콜백은 버린다 (2026-10-30) — 예전에는 광고 시작 답(`onStartSuccess`)이 stop 보다
 * 늦게 오면 광고가 화면을 떠난 뒤에도 계속 나갔다(내 이름이 필요 이상으로 퍼진다).
 *
 * 모듈(보안 칩) 연결과 같은 라디오를 쓴다. 모듈 쪽 react-native-ble-plx 스캔과 따로 돌도록 이 세션은
 * 자기 ScanCallback 을 쓰고(안드로이드는 앱당 스캐너 여러 개를 허용), 둘 다 균형(BALANCED) 모드로
 * 돌려 모듈과 주고받을 시간을 남긴다.
 */
class NearbySession(
    context: Context,
    private val username: String,
    private val onPeer: (username: String, rssi: Int) -> Unit,
    private val onState: (state: String) -> Unit,
) {
    private val adapter: BluetoothAdapter? =
        (context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager)?.adapter

    /** stop 이 불렸다 — 그 뒤 오는 콜백(광고 시작 답 · 스캔 결과 · 실패)은 버린다. 바인더 스레드에서 읽는다. */
    @Volatile
    private var stopped = false

    private val advertiseCallback = object : AdvertiseCallback() {
        override fun onStartSuccess(settingsInEffect: AdvertiseSettings?) {
            // stop 보다 늦게 온 시작 답 — 광고가 남지 않게 바로 끈다.
            if (stopped) stopAdvertisingQuietly()
        }

        override fun onStartFailure(errorCode: Int) {
            if (stopped) return
            onState("advertiseFailed:$errorCode")
        }
    }

    private val scanCallback = object : ScanCallback() {
        override fun onScanResult(callbackType: Int, result: ScanResult) {
            if (!stopped) handle(result)
        }

        override fun onBatchScanResults(results: MutableList<ScanResult>) {
            if (!stopped) results.forEach(::handle)
        }

        override fun onScanFailed(errorCode: Int) {
            if (stopped) return
            onState("scanFailed:$errorCode")
        }
    }

    @SuppressLint("MissingPermission")
    fun start() {
        val bt = adapter
        if (bt == null) {
            onState("unsupported")
            return
        }
        if (!bt.isEnabled) {
            onState("poweredOff")
            return
        }
        try {
            // "searching" 을 먼저 — 아래에서 나오는 경고(listenOnly…)가 그 뒤에 와야 JS 가 덮어쓰지 않는다.
            onState("searching")
            if (!startScanning(bt)) return
            startAdvertising(bt)
        } catch (e: SecurityException) {
            stop()
            onState("unauthorized")
        } catch (e: IllegalStateException) {
            // 블루투스가 꺼지는 도중이다 — 켜지면 JS 가 다시 시작한다(`poweredOn`).
            stop()
            onState("poweredOff")
        }
    }

    /**
     * 멈춘다 — 광고 · 스캔을 **조건 없이** 각각 끈다. 시작 답이 아직 안 왔어도(광고 중인지 모른다) 끄기를
     * 보내 두고, 늦게 온 답은 위 콜백이 다시 끈다. 하나가 던져도 다른 하나는 끈다.
     */
    fun stop() {
        stopped = true
        stopAdvertisingQuietly()
        stopScanningQuietly()
    }

    @SuppressLint("MissingPermission")
    private fun stopAdvertisingQuietly() {
        try {
            adapter?.bluetoothLeAdvertiser?.stopAdvertising(advertiseCallback)
        } catch (_: SecurityException) {
            // 권한을 도중에 거뒀다 — 시스템이 이미 멈췄다.
        } catch (_: IllegalStateException) {
            // 블루투스가 꺼지는 중 — 시스템이 이미 멈췄다.
        }
    }

    @SuppressLint("MissingPermission")
    private fun stopScanningQuietly() {
        try {
            adapter?.bluetoothLeScanner?.stopScan(scanCallback)
        } catch (_: SecurityException) {
        } catch (_: IllegalStateException) {
        }
    }

    @SuppressLint("MissingPermission")
    private fun startAdvertising(bt: BluetoothAdapter) {
        val payload = NearbyProtocol.encode(username)
        val advertiser = bt.bluetoothLeAdvertiser
        // 이름이 너무 길거나(24바이트 넘음) 이 기기가 알리기를 못 하면 듣기만 한다.
        if (payload == null || advertiser == null) {
            onState(if (payload == null) "listenOnlyName" else "listenOnly")
            return
        }
        val settings = AdvertiseSettings.Builder()
            .setAdvertiseMode(AdvertiseSettings.ADVERTISE_MODE_BALANCED)
            .setTxPowerLevel(AdvertiseSettings.ADVERTISE_TX_POWER_MEDIUM)
            .setConnectable(false)
            .setTimeout(0)
            .build()
        val data = AdvertiseData.Builder()
            .setIncludeDeviceName(false)
            .setIncludeTxPowerLevel(false)
            .addServiceUuid(ParcelUuid(NearbyProtocol.SERVICE_UUID))
            .build()
        val response = AdvertiseData.Builder()
            .setIncludeDeviceName(false)
            .setIncludeTxPowerLevel(false)
            .addManufacturerData(NearbyProtocol.COMPANY_ID, payload)
            .build()
        advertiser.startAdvertising(settings, data, response, advertiseCallback)
    }

    /** 스캔을 시작한다. 스캐너가 없으면(블루투스가 꺼지는 도중) `poweredOff` 를 알리고 false. */
    @SuppressLint("MissingPermission")
    private fun startScanning(bt: BluetoothAdapter): Boolean {
        val scanner = bt.bluetoothLeScanner ?: run {
            onState("poweredOff")
            return false
        }
        val filter = ScanFilter.Builder()
            .setServiceUuid(ParcelUuid(NearbyProtocol.SERVICE_UUID))
            .build()
        val settings = ScanSettings.Builder()
            .setScanMode(ScanSettings.SCAN_MODE_BALANCED)
            .build()
        scanner.startScan(listOf(filter), settings, scanCallback)
        return true
    }

    private fun handle(result: ScanResult) {
        val record = result.scanRecord ?: return
        val name = NearbyProtocol.decode(record.getManufacturerSpecificData(NearbyProtocol.COMPANY_ID))
            ?: record.deviceName?.takeIf(NearbyProtocol::isValidName)
            ?: return
        if (name == username) return
        onPeer(name, result.rssi)
    }
}

/** 신호 계약 — iOS `NearbyProtocol.swift` 와 같은 값. 바꾸면 두 플랫폼 · README 를 같이 바꾼다. */
object NearbyProtocol {
    /** 주변 찾기 전용 서비스 UUID — 모듈(보안 칩)의 서비스와 다르다. */
    val SERVICE_UUID: java.util.UUID = java.util.UUID.fromString("8d3f6a1e-2b7c-4f90-a5d4-3c9e1b7f0a62")

    /** Bluetooth SIG 의 시험용 회사 ID. 제품으로 내기 전에는 정식 ID 가 필요 없다. */
    const val COMPANY_ID = 0xFFFF

    private val MAGIC = byteArrayOf('B'.code.toByte(), 'N'.code.toByte())

    /** 스캔 응답 31바이트 − 길이 · 종류(2) − 회사 ID(2) − "BN"(2) = 25 → 여유를 두고 24. */
    const val MAX_NAME_BYTES = 24

    /**
     * username, 또는 서버 임시 코드 — `~` + 헷갈리는 글자를 뺀 소문자 · 숫자 7자(2026-10-30 · server
     * `nearby_codes.py`). username 에는 `~` 가 없어 둘이 섞이지 않는다.
     */
    private val NAME = Regex("^([A-Za-z0-9_.-]{1,$MAX_NAME_BYTES}|~[2-9a-hjkmnp-z]{7})$")

    fun isValidName(name: String): Boolean = NAME.matches(name)

    fun encode(username: String): ByteArray? {
        if (!isValidName(username)) return null
        return MAGIC + username.toByteArray(Charsets.US_ASCII)
    }

    fun decode(bytes: ByteArray?): String? {
        if (bytes == null || bytes.size <= MAGIC.size) return null
        if (bytes[0] != MAGIC[0] || bytes[1] != MAGIC[1]) return null
        val name = String(bytes, MAGIC.size, bytes.size - MAGIC.size, Charsets.US_ASCII)
        return name.takeIf(::isValidName)
    }
}
