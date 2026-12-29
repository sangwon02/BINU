# Phase 2 · BLE Characteristic · Wire Byte Format · 앱-펌웨어 · 계약

> 2026-09-12: 현행 1:1 방별 상위 키 생성·조회·삭제 경로(`0x43/0x44/0x45`, NVS `0x7000~0x70ff`)는
> [ROOM_AUTHOR_PROTOCOL.md](../firmware_optb/ROOM_AUTHOR_PROTOCOL.md)가 정본이다. 기존 명령/namespace와 분리하며 앱 연결은 후속 작업이다.


**대상**: nRF52840 · Zephyr NCS · Firmware · vs · React Native · app-rn.
**정본**: `팀원버전/docs/BINU_FINAL_ARCHITECTURE.md` § 5 · § 6.
**앱측 · 인터페이스**: `app-rn/src/features/module/option-b/secret-module-client.ts`.
**최초 · 실 · 모듈 · 폰 · 왕복 · 목표**: 착수 · 이후 · ~3 주.

## 원칙

- **바이너리 · 형식** · CBOR · 대신 · 고정 · 오프셋 · 원시 byte · 저비용 · 파싱.
- **매 요청 · 응답 · 최대 · 244 바이트 · 이하** · nRF52840 · Data Length Extension
  (DLE) · MTU 247 · header 3 · byte · 잔여 · 244 · byte. 큰 · 응답 (Room Key ·
  다수 · peer) · 는 · 다중 · notification · chunk 필요.
- **길이 · 필드 · little-endian** · uint16 · 대부분 · 32B · 이하 · payload · 는 ·
  단일 · notification.
- **Fail-closed** · 모든 · 오류 · 응답 · 명시적 · 에러 코드 · byte · 없으면 · 앱은 ·
  timeout · 처리 (기본 · 3 초).

## BLE · GATT · 구조

### Service UUID

```
BINU_OPTION_B_SERVICE:  a1b2c3d4-5e6f-7890-1234-567890abcdef  (16-byte 128-bit UUID · 임의 · 자체 발급)
```

⚠️ 실제 · UUID · 는 · 팀 · 논의 후 · 확정 · 이 · 문서 · 는 · placeholder.

### Advertising · 광고 데이터 (Phase 3 · 2026-09-04 추가)

광고 본문(AdvData · 31B)에 **모듈 번호**를 싣는다. 최초 등록 때 앱이 "어느 모듈에 붙을지"를
사용자가 입력한 번호로 거르기 위한 값이다. 설계·근거: `PHASE3_MODULE_BINDING_FSM.md` §8.1a.

```
AD 구조체            len  type  data
─────────────────────────────────────────────────────────────
Flags                 2   0x01  [LE General Discoverable | BR/EDR Not Supported]
UUID128 Complete     17   0x07  BINU_OPTION_B_SERVICE (16B)
Manufacturer Data     7   0xFF  [company 0xFF 0xFF][serial 4B big-endian]
─────────────────────────────────────────────────────────────
합계 3 + 18 + 8 = 29B  (31B 예산 · 2B 여유)
Scan response: Complete Local Name "BINU-OptionB-A/B"
```

- `serial` = `BE_uint64(SHA-256("binu_ob_serial_v1" ‖ FICR.DEVICEID LE 8B)[0..8)) mod 36^6` 을 4B 로. 사람에게는 base36 6자로 표시된다 (같은 값). 0 은 "계산 실패" 예약, 36^6 이상은 무효.
- ⚠️ company id `0xFFFF` 는 Bluetooth SIG **테스트용 예약값** — 상용 전 할당값으로 교체 (펌웨어 `BINU_OB_ADV_COMPANY_ID_*` · 앱 `COMPANY_ID_BYTES` 동시).
- 바인딩 여부와 무관하게 **항상** 광고한다. 번호는 인증이 아니다(광고 무서명) — 오연결 방지용.
- 구현: `firmware_optb/src/module_serial.c` · `main.c` · `app-rn/.../module-serial.ts` · 골든 벡터 `module-serial.test.ts` / `scripts/module_serial.py --selftest`.

### Characteristic UUIDs (7 개)

| # | Char | UUID · placeholder | Properties |
|---|---|---|---|
| 1 | Mutual Authentication | `a1b2c3d4-0001-...` | Write · Notify |
| 2 | K_seal Delivery | `a1b2c3d4-0002-...` | Write · Notify |
| 3 | Room Key Delivery | `a1b2c3d4-0003-...` | Write · Notify (chunked) |
| 4 | ECDSA Sign | `a1b2c3d4-0004-...` | Write · Notify |
| 5 | X3DH DH ECDH Offload | `a1b2c3d4-0005-...` | Write · Notify |
| 6 | Liveness Ping | `a1b2c3d4-0006-...` | Notify (interval 800ms) |
| 7 | Ownership (Phase 3) | `a1b2c3d4-0007-...` | Write · Notify · **Session AEAD 필수** — `0x70` ENROLL · `0x71` CLAIM · `0x72` INFO · `0x73` RESET (`PHASE3_MODULE_BINDING_FSM.md` §8) · `0x74`/`0x75` Fault Log (아래 § Fault Log) |

## 공통 · Header · Format

**요청 · Header** (앱 → 모듈 · Write):

```
+--------+--------+--------+--------+
| VER    | OP     | LEN_L  | LEN_H  |
+--------+--------+--------+--------+
| payload (LEN bytes) ...           |
```

- `VER` (u8): protocol version · Phase 1 · = `0x01`
- `OP` (u8): operation code · 아래 · 표 · 참조
- `LEN` (u16 LE): payload · byte · 길이

**응답 · Header** (모듈 → 앱 · Notify):

```
+--------+--------+--------+--------+
| VER    | OP     | STATUS | LEN    |
+--------+--------+--------+--------+
| payload (LEN bytes) ...           |
```

- `VER` (u8): `0x01`
- `OP` (u8): 요청 · OP · 반향 · 매칭용
- `STATUS` (u8): `0x00` · 성공 · 나머지 · 아래 · 에러 · 표
- `LEN` (u8): payload · byte · 길이 · **응답 · 은 · 항상 · 244 · 이하** · 초과 시 ·
  chunk 로 · 분할 (Room Key)

## Error · Status · Codes

| STATUS | 의미 | 앱 · 매핑 (`OptionBModuleError`) |
|---|---|---|
| `0x00` | 성공 | (성공) |
| `0x01` | Not connected · BLE 세션 · 준비 · 안 됨 | `not_connected` |
| `0x02` | Locked · lock_state · locked · K_recv · 거부 | `locked` |
| `0x03` | Unknown room · NVS · 미존재 | `unknown_room` |
| `0x04` | Malformed · 요청 · 형식 · 오류 | `malformed` |
| `0x05` | NVS · full · 저장 · 실패 | `malformed` (사용자 · 표시) |
| `0x06` | Auth · 실패 · Mutual Auth · 미완 | `not_connected` |
| `0xFF` | Internal · 예상 밖 | `malformed` |

## Chunking · 다중 · notification

큰 · 응답 (RoomKeys · N peer > 1) · 는 · 다음 · 규약:

```
Chunk 1: [VER][OP][STATUS][LEN][SEQ=0][TOTAL=N][payload chunk]
Chunk 2: [VER][OP][STATUS][LEN][SEQ=1][TOTAL=N][payload chunk]
...
```

- `SEQ` (u8): 0-based · 시퀀스 · 번호
- `TOTAL` (u8): 총 · chunk · 개수

앱 · 은 · 모든 · chunk · 수신 · 후 · payload · 재조립. 순서 · 는 · BLE · Notify ·
GATT · 보장.

---

## Op Codes · 정의

### Char 1 · Mutual Authentication

**목적**: 최초 · BLE · 연결 · 세션 · 키 · 협상 · 앱 ↔ 모듈 · 상호 · TOFU · 페어링 · 지문 · + · module_identity_pub · TOFU · 확인 · Ed25519 서명 검증.

**흐름 (2026-07-26 · 실장 · 확정)**:
```
App → Module:  OP=0x10 Init   payload=[E_A_pub(32)]                     · 총 4+32=36B
Module → App:  OP=0x10 Init   status=0x00 payload=[
                 E_M_pub(32)                                             · 모듈 임시 X25519 pub
                 || pairing_fingerprint(16)                              · TOFU 지문
                 || module_identity_pub(32)                              · Ed25519 · public · TOFU 대상
                 || sig(64)                                              · Ed25519(identity_priv, E_M_pub || sha256(E_A_pub))
               ]                                                         · 총 4+144=148B
App → Module:  OP=0x11 Verify payload=[E_A_pub(32)]                     · Init 시 값 echo · replay 방어 · 총 4+32=36B
Module → App:  OP=0x11 Verify status=0x00 payload=[]                    · 총 4B
```

- `session_key = HKDF-SHA256(ecdh(E_A_priv, E_M_pub), salt=0*32, info="binu_ob_session_v1", 32)`
- **앱 검증 (client 책임)**:
  1. `sig` 를 · `module_identity_pub` 으로 · `Ed25519.verify(pub, msg=E_M_pub||sha256(E_A_pub), sig)` · 검증.
  2. `pairing_fingerprint` · TOFU · 캐시 (`binu.module.fingerprint.v1`) · 비교.
  3. `module_identity_pub` · TOFU · 캐시 (`binu.module.identity_pub.trusted.v1`) · 비교 (최초 페어링 시 저장, 이후 매번 검증).
  4. Verify · 요청 · payload · 로 · Init · 시 · 보낸 · E_A_pub · echo (모듈 · 측 · replay 방어).
- 이후 · 모든 · request/response · payload · 는 · `session_key` · 로 · **AES-256-GCM 봉인** · (Char 1 · 제외).
- Nonce · = · `[direction(1B: 0=A→M, 1=M→A)][counter(11B LE)]` · counter · 매 · notification · 증가 · **implicit** · (와이어 · 미포함, 양측 동기).
- Wire · 프레임 · 봉인 시 · 4B · 헤더 · plain · payload · 만 · AEAD · 봉인 · 헤더 · LEN 필드 · = · ciphertext + 16(tag) · 길이.

**Backward compat**: 구펌 (Init 응답 · 48B · pub||fp) · 을 · 새 클라 · 접근 · 시 · 응답 · 길이 · 불일치로 · fail-fast (앱 · `SecretModuleRequestError('not_connected', 'older firmware...')`).

### Char 2 · K_seal Delivery

**목적**: 앱 · 부팅 · SQLCipher · 마스터 · 열쇠 · K_seal · 배급.

```
Request:
  OP=0x20 GetKSeal payload=[] (0 bytes)

Response:
  OP=0x20 GetKSeal status=0x00 payload=[K_seal(32)]
```

**Payload · byte layout**:
- 0-31: `K_seal` · 32B AES-256 · session AEAD · 봉인 · 이후 · MTU · 여유 · 32+overhead.

**Note**: 세션 · AEAD · 감안 · payload · 는 · plaintext · 32B · notification · 32+16=48B · 여유.

### Char 3 · Room Key Delivery (Lazy)

**목적**: 방 · R · 진입 · K_self_R · + · K_recv (per unlocked peer) · 배급 · lock_state · 검사.

```
Request:
  OP=0x30 GetRoomKeys payload=[room_id(N)]

  room_id · UTF-8 · null-terminated · N ≤ 64 (server · schema · max_length=64)

Response (single chunk, 1 peer):
  OP=0x30 GetRoomKeys status=0x00 payload=[
    room_id_len(1B) room_id(N)
    K_self_R(32)
    peer_count(1B)
    peer_1_id_len(1B) peer_1_id(M) K_recv_peer_1(32)
    ... peer_N ...
  ]

Response (chunked, K peer):
  Chunk i of TOTAL:
    OP=0x30 GetRoomKeys status=0x00
    SEQ(1B) TOTAL(1B)
    payload (subset of full · 다중 · notification · 재조립)
```

- Locked peer · 는 · 응답 · 제외 · 앱 · UI · 잠금 · 표시.
- `K_self_R` · 은 · 자기 · 소유 · lock_state · 무관 · 항상 · 포함.

**Request 2 · Mint · (방 개설 시)**:

```
Request:
  OP=0x31 MintRoomKeys payload=[
    room_id_len(1B) room_id(N)
    peer_count(1B)
    peer_1_id_len(1B) peer_1_id(M_1)
    ... peer_K ...
  ]

Response:
  OP=0x31 MintRoomKeys status=0x00 payload=[
    room_id_len(1B) room_id(N)
    K_self_R(32)  (신규 · TRNG)
    peer_count(1B)
    peer_1_id_len(1B) peer_1_id(M_1) K_recv_peer_1(32)
    ...
  ]
```

- 이미 · 존재 · roomId · → · `status=0x04` (malformed) · duplicate.
- `mintRoomKeys` · 이후 · NVS · 저장 · atomic · 실패 시 · `status=0x05`.

### Char 4 · ECDSA Sign

**목적**: SPK · rotation · 시 · identity_priv · Ed25519 · 서명.

```
Request:
  OP=0x40 Sign payload=[message_len(2B LE)] || [message(N)]

  N ≤ 128 · SPK · 공개키 · 32B · 정도 · 실제 payload · 는 · 짧음.

Response:
  OP=0x40 Sign status=0x00 payload=[signature(64)]
```

### Char 5 · X3DH DH ECDH Offload

**목적**: 세션 · 개설 · 시 · IK_priv · 관련 · DH · 오프로드.

```
Request:
  OP=0x50 DhEcdh payload=[key_id(1B)] || [peer_pub(32)]

  key_id: 0x01 = IK · 0x02 = SPK (Phase 1.5-a)

Response:
  OP=0x50 DhEcdh status=0x00 payload=[shared_secret(32)]
```

- `key_id=0x02` · Phase 1 · `status=0x04` · malformed · 반환.
- `peer_pub · length != 32` · `status=0x04`.

### Char 6 · Liveness Ping

**목적**: 800ms · 주기 · 모듈 · 존재 · 감지 · 앱 · 미수신 · 15초 · 후 · 모듈 · 분리 · 판정.

```
Notify (module → app · 800ms · interval):
  OP=0x60 Ping payload=[uptime_ms(4B LE)] || [status(1B)]

  status: 0x00 = healthy · 0x01 = battery_low · 0x02 = tamper_detected
```

- 앱 · 은 · Notify · 수신 · watchdog · reset.
- 15초 · 이상 · 미수신 · → · 앱 · 모든 · 방 · RAM · wipe · lock_state · flip · UI · 잠금.

### Room Destruction (방 폭파)

**목적**: 방 · R · 관련 · 모든 · NVS · entry · zeroize · 삭제.

```
Request:
  OP=0x35 DestroyRoom payload=[room_id_len(1B)] || [room_id(N)]

Response:
  OP=0x35 DestroyRoom status=0x00 payload=[] (성공)
```

- 모듈 · 은 · 관련 · K_self_R · K_recv · lock_state · 전량 · zeroize · NVS · 슬롯 · 반환.
- Idempotent · 존재하지 않는 · roomId · 도 · `status=0x00` · noop.

### Lock State Set / Get

**목적**: F2 · presence · 게이팅 · flag · flip.

```
Request 1 · SetLock:
  OP=0x36 SetLock payload=[
    room_id_len(1B) room_id(N)
    peer_id_len(1B) peer_id(M)
    locked(1B: 0x00=unlocked, 0x01=locked)
  ]

Response:
  OP=0x36 SetLock status=0x00 payload=[]

Request 2 · GetLock:
  OP=0x37 GetLock payload=[
    room_id_len(1B) room_id(N)
    peer_id_len(1B) peer_id(M)
  ]

Response:
  OP=0x37 GetLock status=0x00 payload=[locked(1B)]
```

- 존재하지 · 않는 · (room, peer) · SetLock · = · silent · noop · 성공.
- GetLock · = · `status=0x03` · unknown_room.

---

## Fault Log (`0x74` · `0x75` · Char 7)

사용자 손에 있는 모듈의 부품 · 펌웨어 오류를 앱이 읽어 서버(`POST /module/faults`)로 옮긴다. 소유자 세션(S4) 전용이고 session AEAD 로 봉인된다. 코드표는 `firmware_optb/include/fault_log.h` 가 정본이다.

**`0x74` GET_FAULT_LOG**

```
req   [after_seq(4 LE)]
resp  [format=1][fw_version(4 LE)][boot(4 LE)][serial(4)][dropped(2 LE)][more(1)][n(1)][record × n]
record (24B)  [seq(4)][boot(4)][uptime_ms(4)][detail(4)][detail2(4)][code(1)][sub(1)][count(1)][rsv(1)]
```

`after_seq` 보다 큰 미확인 기록을 번호 오름차순으로 최대 5건 준다. `more=1` 이면 마지막 `seq` 로 이어서 요청한다. 5건으로 묶은 이유는 프레임이 iOS 의 흔한 ATT MTU 185 안에 들어가야 하기 때문이다(헤더 + 고정부 + 기록 + 태그 = 157B). `dropped` 는 읽히기 전에 덮어쓴 기록의 누적 수다.

**`0x75` ACK_FAULT_LOG**

```
req   [up_to_seq(4 LE)]
resp  (없음)
```

**서버 저장을 확인한 뒤에만** 보낸다. 아직 발급되지 않은 번호는 `MALFORMED` 다. 끊겨서 ACK 를 못 보내면 다음 연결에서 다시 올라가고 서버가 합친다. 이 명령을 모르는 옛 펌웨어는 `MALFORMED` 로 답하므로 앱은 조용히 넘어간다.

---

## OP · Code · 총정리 (opcodes.h · 정렬 · 소스 · truth)

| OP · byte | 의미 | Char |
|---|---|---|
| `0x10` | Mutual Auth · Init | 1 |
| `0x11` | Mutual Auth · Verify | 1 |
| `0x20` | GetKSeal | 2 |
| `0x30` | GetRoomKeys | 3 |
| `0x31` | MintRoomKeys | 3 |
| `0x32` | DestroyRoom | 3 |
| `0x33` | GetModuleIdentityPub · 32B Ed25519 pub · req 없음 · resp payload=[32B pub] · K_author 릴레이 서명 검증용 (Phase 2 · 2026-07-26 추가). | 3 |
| `0x34` | GetLock | 3 |
| `0x36` | ECDSA Sign | 4 |
| `0x37` | X3DH · DhEcdh | 5 |
| `0x60` | Liveness · Ping (Notify only) | 6 |
| `0x74` | GetFaultLog | 7 |
| `0x75` | AckFaultLog | 7 |
| `0x7F` | ERROR · 공용 | (응답 · 공용) |

## Timeout · 정책

앱측 · 요청 · timeout:

| OP | Timeout |
|---|---|
| Init/Verify | 3s |
| GetKSeal | 2s |
| GetRoomKeys | 3s (peer 수 · 많으면 · 여유) |
| MintRoomKeys | 5s (TRNG · NVS write) |
| DestroyRoom | 3s |
| SetLock/GetLock | 1s |
| Sign | 2s |
| DhEcdh | 2s |

Timeout · 초과 · 앱 · `SecretModuleRequestError('timeout')` · throw.

봉인 요청(Char 2~5 · 7)이 timeout 되거나 응답 tag 검증에 실패하면 앱은 세션을 버리고 연결을 끊는다 (reason=`session_lost` · 2026-11-15). 카운터가 어긋났을 수 있는 세션은 이어 쓰지 않고, 평소 재연결 + 상호인증으로 새 세션을 세운다. 주인(S4) 연결은 모듈이 끊지 않으므로 앱이 놓아야 한다. 고장 기록(`0x74`/`0x75`)은 이렇게 끊긴 뒤 30분 동안 다시 묻지 않는다. 연달아 세션을 잃으면(2분 안) 다시 붙기 전에 2 → 5 → 15 → 30 → 60초를 기다린다.

모듈측 · 연결 정리 (link guard · 2026-11-14 · `docs/PHASE3_MODULE_BINDING_FSM.md` § 4.4):

| 세션 | 모듈이 연결을 끊는 조건 |
|---|---|
| 인증 전 (S0~S2) | 연결 또는 마지막 `0x10` 부터 10s 안에 세션 미확립 (인증 없이 끊긴 연결이 이어지면 20 → 30s · 세션이 서면 10s 로 복귀) |
| 주인 아님 (S3 · S5) | 게이트를 통과한 요청이 15s 동안 없음 (처리 중에는 끊지 않음) |
| 주인 (S4) | 없음 |

앱은 S3 · S5 세션을 사용자 흐름 동안 붙잡을 때 `0x72 GET_OWNER_INFO` 를 5s 마다 보낸다.

이 keepalive 가 없는 이전 앱을 이 펌웨어와 섞어 쓰면 등록 · 초기화 · 인수 화면이 15s 뒤 끊긴다. 배포 순서(앱 먼저 · 펌웨어 나중)와 증상은 `PHASE3_MODULE_BINDING_FSM.md` § 4.4.

이 정리는 우리 앱끼리의 점유를 푸는 장치이며, 일부러 연결을 쥐는 central 은 막지 않는다 (설계서 § 4.4 · 상한을 두지 않는 이유).

---

## Phase 1.5 · 확장 · 예약

**Phase 1.5-a · SPK_priv · 모듈 이관**:
- `OP=0x50` · DhEcdh · `key_id=0x02 (SPK)` · 활성화.
- NVS · 스키마 · SPK_priv · 필드 · 추가 · `Char 4 · Sign` · 은 · identity 서명만 · 유지.

**Phase 1.5-b · DHs_priv · 모듈 이관**:
- 새 · OP · `0x51` · DhRatchet · 신설.
- 요청 · `peer_pub(32)` · 응답 · `[my_new_pub(32), dh_output_1(32), dh_output_2(32)]`.

이 · 두 · 확장 · 은 · Phase 1 · 종료 · 후 · 재검토 · 시 · 추가.

---

## 미결정 · 논의 · 지점

1. **UUID · 최종 · 확정** · placeholder · 팀 · 확정.
2. **Session AEAD · 시점** · Phase 1 · MVP · plain · 또는 · 바로 · 봉인. 권장 · **바로 · 봉인** · 감사 · 상 · 강력.
3. **Chunking · 최대 · TOTAL · 상한** · 그룹 · 방 · peer · 수 · 100 · 이면 · 총 · payload · ~3.4KB · 약 · 15 · chunk. peer · 상한 · = · 15 · peer / getRoomKeys · 이후 · 방 · 초대 · 재mint · 방식 · 채택 여부 · 결정.
4. **battery_low · tamper_detected · Notify · 액션** · UI · 배너 · 표시 · 방식.
5. **Reconnect · 재-Auth · 정책** · session_key · 재협상 · 매 · reconnect · 또는 · 캐시.

---

## 다음 · 문서

- **PHASE2_NVS_SCHEMA.md** · 모듈 · Flash · 레이아웃 · Wear leveling.
- **PHASE2_GOLDEN_VECTORS.md** · 앱-펌웨어 · 정합 · 테스트 · 벡터.
- **PHASE2_TIMELINE.md** · 3-8 주 · 스케줄 · 담당자 · 지정.
