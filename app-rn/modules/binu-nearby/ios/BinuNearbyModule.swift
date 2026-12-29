import CoreBluetooth
import ExpoModulesCore

/**
 * 앱(JS) → 주변 친구 찾기 브리지(iOS). JS 는 `src/features/nearby/nearby-native.ts` 에서 부른다.
 * 안드로이드 `BinuNearbyModule.kt` 와 같은 이름 · 같은 이벤트다.
 *
 * Find 화면이 앞에 있는 동안만 돈다 — 백그라운드에서 iOS 는 Local Name 을 싣지 않고 서비스 UUID 도
 * "overflow" 영역으로 옮겨, 다른 폰이 이름을 읽을 수 없다. JS 가 화면을 떠날 때 stop 을 부른다.
 *
 * ⚠️ iOS 광고의 Local Name 자리는 약 8바이트뿐이다(128비트 서비스 UUID 가 자리를 먹는다). 13자
 * username 은 잘려 나가 아무도 이 폰을 못 찾았다 — 그래서 JS 는 서버 임시 코드(`~` + 7자 = 8바이트,
 * 2026-10-30)를 넘긴다. 8바이트를 넘는 이름은 알리지 않고 듣기만 한다(`listenOnlyName`).
 */
public class BinuNearbyModule: Module {
  private var session: NearbySession?

  public func definition() -> ModuleDefinition {
    Name("BinuNearby")

    Events("onPeer", "onState")

    Function("isSupported") { () -> Bool in
      true
    }

    Function("start") { (username: String) in
      DispatchQueue.main.async { [weak self] in
        guard let self else { return }
        self.session?.stop()
        let session = NearbySession(
          username: username,
          onPeer: { [weak self] name, rssi in
            self?.sendEvent("onPeer", ["username": name, "rssi": rssi])
          },
          onState: { [weak self] state in
            self?.sendEvent("onState", ["state": state])
          }
        )
        self.session = session
        session.start()
      }
    }

    Function("stop") {
      DispatchQueue.main.async { [weak self] in
        self?.session?.stop()
        self?.session = nil
      }
    }

    OnDestroy {
      DispatchQueue.main.async { [weak self] in
        self?.session?.stop()
        self?.session = nil
      }
    }
  }
}

/** 신호 계약 — 안드로이드 `NearbyProtocol` 과 같은 값. 바꾸면 두 플랫폼 · README 를 같이 바꾼다. */
enum NearbyProtocol {
  static let serviceUUID = CBUUID(string: "8d3f6a1e-2b7c-4f90-a5d4-3c9e1b7f0a62")
  /** Bluetooth SIG 시험용 회사 ID(리틀 엔디언으로 실린다). */
  static let companyId: UInt16 = 0xFFFF
  static let magic: [UInt8] = [0x42, 0x4E]  // "BN"
  /** 받을 수 있는 이름 길이(안드로이드 스캔 응답이 싣는 최대 · `NearbyProtocol.MAX_NAME_BYTES`). */
  static let maxNameBytes = 24
  /** iOS 가 광고 Local Name 에 잘리지 않고 싣는 길이 — 넘으면 알리지 않는다(위 머리말). */
  static let maxAdvertisedNameBytes = 8
  /** 서버 임시 코드 글자 — 헷갈리는 0 · 1 · i · l · o 를 뺀 소문자 · 숫자(server `nearby_codes.py`). */
  static let codeAlphabet = Set("23456789abcdefghjkmnpqrstuvwxyz".unicodeScalars)

  /** username, 또는 서버 임시 코드(`~` + 7자). username 에는 `~` 가 없어 둘이 섞이지 않는다. */
  static func isValidName(_ name: String) -> Bool {
    if name.hasPrefix("~") {
      let body = name.unicodeScalars.dropFirst()
      return body.count == 7 && body.allSatisfy { codeAlphabet.contains($0) }
    }
    guard !name.isEmpty, name.utf8.count <= maxNameBytes else { return false }
    return name.unicodeScalars.allSatisfy { scalar in
      switch scalar {
      case "A"..."Z", "a"..."z", "0"..."9", "_", ".", "-": return true
      default: return false
      }
    }
  }

  /** 이 폰이 광고할 수 있는 이름인가 — 잘리지 않는 길이만. */
  static func canAdvertise(_ name: String) -> Bool {
    isValidName(name) && name.utf8.count <= maxAdvertisedNameBytes
  }

  /** 안드로이드가 실은 제조사 데이터: 회사 ID(2, LE) + "BN" + username. */
  static func decode(manufacturer data: Data) -> String? {
    let bytes = [UInt8](data)
    guard bytes.count > 4,
      bytes[0] == UInt8(companyId & 0xFF), bytes[1] == UInt8(companyId >> 8),
      bytes[2] == magic[0], bytes[3] == magic[1]
    else { return nil }
    guard let name = String(bytes: bytes[4...], encoding: .ascii), isValidName(name) else {
      return nil
    }
    return name
  }
}

/**
 * 한 번의 "주변 찾기". iOS 는 광고에 제조사 데이터를 못 실어서 Local Name 으로 알린다(임시 코드).
 * 받을 때는 안드로이드의 제조사 데이터와 iOS 의 Local Name 을 둘 다 읽는다.
 *
 * 보안 모듈 연결(react-native-ble-plx)과는 다른 CBCentralManager 를 쓴다 — 스캔을 서로 끄지 않는다.
 * 블루투스가 꺼져 있어도 시스템 알림창은 띄우지 않는다(`ShowPowerAlert: false`) — 매 start 마다 창이
 * 뜨면 그 창이 앱을 inactive 로 만들어 stop → 다시 start → 또 창이 반복됐다. 앱 안 안내("블루투스를
 * 켜면…")만 쓴다.
 */
final class NearbySession: NSObject, CBPeripheralManagerDelegate, CBCentralManagerDelegate {
  private let username: String
  private let onPeer: (String, Int) -> Void
  private let onState: (String) -> Void
  private var peripheral: CBPeripheralManager?
  private var central: CBCentralManager?

  init(
    username: String,
    onPeer: @escaping (String, Int) -> Void,
    onState: @escaping (String) -> Void
  ) {
    self.username = username
    self.onPeer = onPeer
    self.onState = onState
  }

  func start() {
    onState("searching")
    let noAlert: [String: Any] = [CBCentralManagerOptionShowPowerAlertKey: false]
    central = CBCentralManager(delegate: self, queue: nil, options: noAlert)
    if NearbyProtocol.canAdvertise(username) {
      peripheral = CBPeripheralManager(
        delegate: self, queue: nil,
        options: [CBPeripheralManagerOptionShowPowerAlertKey: false])
    } else {
      onState("listenOnlyName")
    }
  }

  func stop() {
    if peripheral?.isAdvertising == true { peripheral?.stopAdvertising() }
    if central?.isScanning == true { central?.stopScan() }
    peripheral?.delegate = nil
    central?.delegate = nil
    peripheral = nil
    central = nil
  }

  func peripheralManagerDidUpdateState(_ manager: CBPeripheralManager) {
    guard manager.state == .poweredOn else {
      report(manager.state)
      return
    }
    manager.startAdvertising([
      CBAdvertisementDataServiceUUIDsKey: [NearbyProtocol.serviceUUID],
      CBAdvertisementDataLocalNameKey: username,
    ])
  }

  func peripheralManagerDidStartAdvertising(_ manager: CBPeripheralManager, error: Error?) {
    if let error { onState("advertiseFailed:\((error as NSError).code)") }
  }

  func centralManagerDidUpdateState(_ manager: CBCentralManager) {
    guard manager.state == .poweredOn else {
      report(manager.state)
      return
    }
    // 블루투스를 켰다 — 앞서 알린 "꺼짐" 을 걷는다.
    onState("searching")
    manager.scanForPeripherals(
      withServices: [NearbyProtocol.serviceUUID],
      options: [CBCentralManagerScanOptionAllowDuplicatesKey: true]
    )
  }

  func centralManager(
    _ central: CBCentralManager,
    didDiscover peripheral: CBPeripheral,
    advertisementData: [String: Any],
    rssi RSSI: NSNumber
  ) {
    let fromAndroid = (advertisementData[CBAdvertisementDataManufacturerDataKey] as? Data)
      .flatMap(NearbyProtocol.decode(manufacturer:))
    let fromIOS = (advertisementData[CBAdvertisementDataLocalNameKey] as? String)
      .flatMap { NearbyProtocol.isValidName($0) ? $0 : nil }
    guard let name = fromAndroid ?? fromIOS, name != username else { return }
    onPeer(name, RSSI.intValue)
  }

  private func report(_ state: CBManagerState) {
    switch state {
    case .poweredOff: onState("poweredOff")
    case .unauthorized: onState("unauthorized")
    case .unsupported: onState("unsupported")
    default: break
    }
  }
}
