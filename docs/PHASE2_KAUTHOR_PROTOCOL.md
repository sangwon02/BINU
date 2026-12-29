# Phase 2 · K_author 프로토콜 사양 · 작성자 통제 사후 폐기

> **문서 상태**: draft v3 · 2026-07-25
> **스코프**: Phase 2 · 비밀 채팅 · 작성자 통제 사후 폐기 (Author-Controlled Post-Delivery Revocation)
> **의존**: Phase 1 Option B (K_seal + 모듈 격리)
> **관련 문서**:
> - `_TEAM_MSG_secret_chat_option_b.md` · Option B 아키텍처
> - `PHASE2_BLE_WIRE_SPEC.md` · BLE Char 계약
> - `PHASE2_TIMELINE.md` · Phase 2 로드맵
> - `THREAT_MODEL.md` · Phase 1 위협 모델 (T-DEVICE)
>
> **원 K_recv/K_self_R + lock_state 계획 대체**: Phase 2 주 4-5에서 원래 K_recv/K_self_R 방별 격리 + lock_state를 넣기로 했으나, K_author 프로토콜로 통합 대체. 이유:
> - K_recv는 F5-recipient (상대 폰+모듈 압수) 방어 못함, K_author는 함
> - K_self와 K_me는 같은 역할 (작성자 소유 재봉인 키)이라 K_author 하나로 통합 가능
> - lock_state는 K_author 배급 게이팅에 자연 흡수 (작성자 모듈 부재 → 자동 잠금)

---

## 목차

1. [동기 · F5-recipient 위협](#1-동기--f5-recipient-위협)
2. [설계 개요](#2-설계-개요)
3. [프로토콜 상세](#3-프로토콜-상세)
4. [키 자산 매트릭스](#4-키-자산-매트릭스)
5. [배터리 · UX 트레이드오프](#5-배터리--ux-트레이드오프)
6. [잔여 리스크](#6-잔여-리스크)
7. [Option B 기존 계층과의 관계](#7-option-b-기존-계층과의-관계)
8. [구현 체크리스트](#8-구현-체크리스트)
9. [Golden Vector 요구](#9-golden-vector-요구)

---

## 1. 동기 · F5-recipient 위협

### 1.1 Phase 1 이후에도 남는 위협

Phase 1 Option B 완결 후에도 다음 시나리오는 방어되지 않는다:

> **국가기관 등이 상대의 폰과 상대의 모듈을 동시에 압수** → 내가 상대에게 보냈던 과거 메시지 평문 전량 노출.

이유: 상대는 내 메시지를 읽어야 하므로 반드시 복호가 발생하고, 복호된 평문은 상대 로컬 SQLCipher DB에 저장된다. 상대 K_seal이 상대 모듈에 있으므로, 두 기기가 동시에 압수되면 SQLCipher가 열려 평문 전량이 노출된다.

Signal Protocol의 Forward Secrecy는 이 시나리오를 방어하지 못한다. FS는 "전송 구간 ciphertext + 미래 키 유출" 시나리오만 방어한다. 이미 복호되어 저장된 평문에는 무관하다.

### 1.2 왜 상대의 K_recv 격리로도 부족한가

원 Option B 설계의 K_recv를 방별로 격리해도 위 시나리오는 방어 못한다. K_recv는 chain_state를 봉인하는 키일 뿐, 이미 복호된 메시지 평문에는 개입하지 않는다.

### 1.3 K_author의 방어 대상

이 문서가 다루는 위협:
- **F5-recipient**: 상대 폰 + 상대 모듈 압수 → 내 과거 메시지 노출

이 문서가 다루지 않는 위협:
- **F5-self**: 내 폰 + 내 모듈 압수 (Option B가 다룸 · 사용자 자기 책임)
- **상대가 화면 촬영/복사** (본질적 한계 · UX 정책으로만 완화 가능)
- **상대 앱 조작** (Play Integrity / App Attest로 부분 완화)

---

## 2. 설계 개요

### 2.1 핵심 아이디어

**작성자가 통제하는 K_author로 그 작성자의 메시지를 어느 기기에서든 재봉인.** 자신의 로컬 저장과 상대 로컬 저장 모두 같은 K_author로 봉인. K_author는 작성자 모듈이 붙어 있는 세션 동안에만 상대에게 전달되고, 상대의 앱 RAM에만 존재. 작성자가 모듈을 떼면 상대는 그 작성자의 과거 메시지를 읽을 수 없음.

### 2.2 K_self / K_me 통합 → K_author

원 설계는 두 키가 분리:
- `K_self_R` (내 모듈, 방별): 내가 보낸 메시지를 내 폰에 저장할 때 봉인
- `K_me` (내 모듈, 방별): 내가 보낸 메시지를 상대 폰에 저장할 때 봉인용으로 배급

둘 다 "내가 보낸 메시지 보호" 목적. **하나의 키로 통합**:

```
K_author (내 모듈, 방마다 하나):
  ├─ 내 폰: 로컬 저장 시 이 키로 봉인 (구 K_self_R 역할)
  └─ 상대 폰: 세션마다 상대 앱 RAM에 배급되어 봉인 (구 K_me 역할)
```

Alice와 Bob의 방 하나 기준:
- Alice 모듈: `K_author_A` (Alice가 보낸 메시지 봉인)
- Bob 모듈: `K_author_B` (Bob이 보낸 메시지 봉인)
- Alice 폰 SQLCipher: Alice 메시지는 `K_author_A`로, Bob 메시지는 `K_author_B`로 봉인
- Bob 폰 SQLCipher: Bob 메시지는 `K_author_B`로, Alice 메시지는 `K_author_A`로 봉인

### 2.3 lock_state 제거

원 설계의 lock_state (SET_LOCK / GET_LOCK 옵코드)는 K_author 배급 게이팅에 자연 흡수:

| 원 lock 시나리오 | K_author 방식 |
|---|---|
| 상대가 모듈 뗌 → 내가 상대 메시지 못 읽음 | 상대 모듈 부재 → KAUTHOR_REQUEST 타임아웃 → 자동 읽기 불가 |
| 상대가 명시적 "잠금" 걸음 | 상대 모듈이 DESTROY_KAUTHOR → 그 방 완전 폐기 |
| 상태 조회 | 앱이 KAUTHOR_REQUEST 결과로 판단 |

별도 lock_state 필드 · 옵코드 · NVS 슬롯 모두 제거.

### 2.4 갈래 선택 · Variant A (강력형)

세 가지 설계 갈래 중 **Variant A** 채택.

| 갈래 | 방식 | 채택 여부 |
|---|---|---|
| **A** (채택) | K_author는 작성자 모듈에만 저장. 매 세션마다 새로 파생된 세션키로 상대에게 봉인 전달. 상대는 세션 동안 앱 RAM에만 보유 | ✅ 크립토적 강제 |
| B | 상대 모듈에 저장하고 TTL 로테이션 | ❌ 최대 TTL만큼 노출 창 |
| C | 상대 모듈에 영구 저장하고 revoke 신호 브로드캐스트 | ❌ 상대 앱 정직성에만 의존 |

---

## 3. 프로토콜 상세

### 3.1 참여자 · 표기

- **A** = 작성자 (Author). `A_module`, `A_phone`
- **R** = 상대, 읽는 사람 (Reader). `R_module`, `R_phone`
- **Srv** = 서버. 릴레이만, 내용 못 봄

키:
- `IK_A`, `IK_R` = 각자 identity Ed25519 키쌍 (X3DH에서 이미 교환됨)
- `E_A`, `E_R` = 이 프로토콜용 ephemeral X25519 키쌍 (세션마다 새로 생성)
- `K_author_A` = A가 자신의 메시지 재봉인용으로 생성한 32B 대칭키

### 3.2 K_author 생성 (A측 부트스트랩, 방 개설 시 1회)

A가 R과 비밀방을 개설하거나 그 방에서 처음 메시지를 쓸 때:

```
A_module (MINT_KAUTHOR opcode 처리):
  K_author_A[room_id] = TRNG(32)           # nRF52840 CryptoCell TRNG
  NVS.write("kauthor/{room_id}", K_author_A, sealed_by=K_seal_A)
```

`K_author_A`는 A_module 내부에만 존재. 방마다 하나.

### 3.3 세션당 K_author 전달 (R이 A의 메시지를 열고자 할 때)

R이 앱을 열어 A와의 방에 들어옴:

```
── Step 1: R 측 준비 ──
R_module:
  (E_R_priv, E_R_pub) = X25519.generate()   # ephemeral, 세션 단위
  session_state.set(peer=A_id, E_R_priv)    # RAM only

R_phone:
  request = {
    op: "KAUTHOR_REQUEST",
    author: A_id,
    room_id: R_id,
    E_R_pub: E_R_pub,
    nonce: TRNG(16),
    timestamp: unix_ms(),
  }
  send(Srv, request)

── Step 2: 서버 릴레이 ──
Srv:
  route(request, target=A_phone)   # 내용 못 봄, 있는 그대로 전달

── Step 3: A 측 처리 ──
A_phone:
  send(A_module, request)

A_module:
  if not module_attached: return ERROR("module_detached")

  # ephemeral 키 생성
  (E_A_priv, E_A_pub) = X25519.generate()

  # ECDH
  shared = X25519(E_A_priv, request.E_R_pub)

  # 세션키 파생
  session_key = HKDF-SHA256(
      IKM = shared,
      salt = 0x00 * 32,
      # base 27B = ASCII 26글자 "binu_ob_kauthor_peer_v2___" || 0x00 (C 종단 NUL)
      info = "binu_ob_kauthor_peer_v2___" || 0x00 || request.nonce,   # 27 + 16 = 43B
      L = 32
  )

  # K_author 봉인
  K_author = NVS.read("kauthor/{request.room_id}", unseal_with=K_seal_A)
  aad = request.room_id || request.timestamp
  wrapped = AES-256-GCM.encrypt(
      key = session_key,
      nonce = 0x00 * 12,           # 세션키가 매번 새로 파생되므로 fixed nonce 안전
      plaintext = K_author,
      aad = aad
  )

  # MITM 방어 서명 (A_module의 identity_priv로 E_A_pub 서명)
  sig = Ed25519.sign(
      priv = IK_A_priv,
      msg = E_A_pub || request.E_R_pub || request.nonce || request.timestamp
  )

  # 반환
  response = {
      op: "KAUTHOR_RESPONSE",
      E_A_pub: E_A_pub,
      wrapped: wrapped,
      sig: sig,
  }

── Step 4: 서버 릴레이 (역방향) ──
Srv:
  route(response, target=R_phone)

── Step 5: R 측 복호 ──
R_phone:
  send(R_module, response)

R_module:
  # 서명 검증 (A의 identity_pub는 X3DH에서 획득)
  if not Ed25519.verify(IK_A_pub, response.E_A_pub || E_R_pub || nonce || timestamp, response.sig):
      return ERROR("mitm_or_forged")

  # ECDH
  shared = X25519(E_R_priv, response.E_A_pub)
  assert shared == A측_shared    # 수학적으로 동일

  # 세션키 파생 (A 측과 완전히 동일 · 같은 43B info)
  session_key = HKDF-SHA256(
      IKM = shared,
      salt = 0x00 * 32,
      info = "binu_ob_kauthor_peer_v2___" || 0x00 || nonce,          # 27 + 16 = 43B
      L = 32
  )

  # K_author 복호
  K_author_A = AES-256-GCM.decrypt(session_key, wrapped, aad)

  # BLE Char 1 세션 AEAD로 감싸 R_phone에 전달
  ble_send(R_phone, K_author_A)   # 기존 세션 AEAD 재사용

── Step 6: R 앱 사용 ──
R_phone:
  memory_K_author[A_id][R_id] = K_author_A    # RAM only, zustand 비영속 슬라이스
  # 이후 SQLCipher에서 A가 보낸 메시지 복호에 사용
```

> ⚠️ **HKDF info 의 종단 NUL 은 버그처럼 보이지만 정본 계약이다** · A(SERVE)·R(ACCEPT)
> **양쪽 모두** info = 27B base ‖ nonce(16B) = **43B** 이고, base 는 ASCII 26글자
> `"binu_ob_kauthor_peer_v2___"` 뒤에 `0x00` 이 붙은 형태다 (`info[26] == 0x00`).
> 펌웨어 `firmware_optb/src/k_author.c` 의 `HKDF_INFO_KAUTHOR_BASE_LEN 27` 이 v1 태그
> (`"binu_ob_kauthor_delivery_v1"` · 정확히 27글자) 시절 길이에서 온 것이라 v2(26글자)
> 로 개명한 지금은 `memcpy` 가 C 리터럴의 종단 NUL 까지 복사하기 때문이다. **태생은
> 사고여도 이미 플래시된 모듈이 이 값으로 동작하므로 이것이 wire 계약이다** — 펌웨어를
> "고쳐서" 26B 로 바꾸면 기존 모듈과 session_key 가 갈려 비밀 1:1 이 양방향으로 깨진다.
> 바이트 정본은 `docs/PHASE2_GOLDEN_VECTORS.md` § KAUTHOR delivery,
> 앱 측 정본은 `app-rn/src/features/module/option-b/kauthor-wire-format.ts`.
>
> 위 의사코드의 **v1 잔재** (AAD = `room_id || timestamp`, 가변 길이 payload) 는
> P2-CD (2026-08-03) 에서 `aad = peer_id_hash(32) || ts_le(8)` · 고정 길이 payload 로
> 대체됐다. 필드 레이아웃은 golden vectors 문서를 정본으로 본다.

### 3.4 K_author로 메시지 저장 (Phase D · Wire 이중 봉인 · 2026-08-05)

> **Phase D 재작성** · Race window 구조적 폐쇄. Signal Sealed Sender wire 를 · K_author 로 한 번 더 봉인해서 서버로 보내고 · 수신측은 K_author 없으면 Signal 복호를 시도조차 안 함. 자세한 사양 · `docs/PHASE_D_WIRE_KAUTHOR_WRAP.md` 참고.

A가 R에게 메시지 M을 보낼 때:

```
A_phone:
  # Signal Double Ratchet (Phase 1과 동일, 변경 없음)
  ct_signal = signal_encrypt(M, session_A_R)   # Sealed Sender wire

  # Phase D · K_author 로 한 번 더 봉인
  ct_double = AES-256-GCM.encrypt(K_author_A, ct_signal, nonce=TRNG(12), aad=version||authorId)
  send(Srv, ct_double)   # 서버는 opaque relay · 두 봉인 다 못 봄

  # A 로컬 저장: K_author_A로 봉인 (자기 메시지도 자기 K_author로)
  ct_local = AES-256-GCM.encrypt(K_author_A_cached, M, nonce=TRNG(12))
  SQLCipher.insert(secret_signal_messages, ct_local, author=A_id)
```

R측 수신 시 (Phase D · 순서 뒤집힘):

```
R_phone:
  # WS로 ct_double 수신 (Signal 복호 시도 전에 K_author 게이팅)
  authorId = peek_author_id(ct_double)   # ct_double 헤더에서 라우팅 정보

  # K_author 캐시 lookup
  K_author_A = memory_K_author[authorId]
  if K_author_A is None:
      # 미도착 · pending 큐에 · ct_double 그대로 보관 · NO-ACK
      # 서버 재전송 · K_author 도착 시 · 자연 복구
      pending_queue.enqueue(authorId, ct_double, receiptId)
      return   # ⚠️ 평문 생성 안 함 · Race window 구조적 폐쇄

  # K_author 있음 · unwrap 후 정상 Signal 복호
  ct_signal = AES-256-GCM.decrypt(K_author_A, ct_double)
  if ct_signal is None:
      # GCM auth fail · fail-closed · onError · NO-ACK
      return

  M_plaintext = signal_decrypt(ct_signal, session_R_A)   # 이 순간에만 평문 존재

  # R 로컬 저장: K_author_A 로 재봉인 (같은 K_author 재사용)
  ct_local = AES-256-GCM.encrypt(K_author_A, M_plaintext, nonce=TRNG(12))
  SQLCipher.insert(secret_signal_messages, ct_local, author=A_id)

  # M_plaintext는 즉시 화면 표시 후 zeroize
```

**핵심 성질**: K_author 없이는 Signal 복호를 시도조차 못 함. Alice 자석 뗀 상태에서 Bob 폰 압수 시 · 평문이 애초에 만들어지지 않음 (F5-recipient race window 구조적 폐쇄).

### 3.5 K_author 자기 사용 (내가 내 과거 메시지 읽을 때)

A가 자기 폰에서 자기가 보낸 과거 메시지를 열 때:

```
A_phone:
  # 자기 모듈이 붙어 있음 → K_author_A 획득 (BLE Char 3 · GetKAuthor · 로컬)
  # 상대 프로토콜 §3.3 은 원거리용, 자기 것은 그냥 Char 3 로 요청
  K_author_A = ble_get_kauthor(A_module, room_id)
  memory_K_author[A_id][room_id] = K_author_A

  # SQLCipher에서 자기가 저장한 ct_local 조회
  for ct in SQLCipher.select(author=A_id, room=room_id):
      M = AES-256-GCM.decrypt(K_author_A, ct)
      display(M)
```

### 3.6 세션 종료 · K_author 무효화

```
R_phone (앱 종료 · 백그라운드 30초 · 로그아웃):
  memory_K_author.clear_all()   # 각 K_author 32B .fill(0) 후 delete

R_module (BLE disconnect · 재부팅):
  session_state.clear()   # E_R_priv 등 전부 zeroize
```

다음 접근 시:
- 작성자 A가 모듈 붙어 있음 → K_author_A 재획득 성공
- 작성자 A가 모듈 떼짐 → A_module 응답 없음 (KAUTHOR_REQUEST 타임아웃) → R은 A의 과거 메시지 못 읽음

### 3.7 방 폭파 · K_author 삭제

```
A가 DESTROY_KAUTHOR 요청 → A_module:
  NVS.delete("kauthor/{room_id}")
  # 이후 어떤 KAUTHOR_REQUEST도 UNKNOWN_ROOM 반환
  # A 자기 폰의 그 방 메시지도 영구 복호 불가 (자기 재봉인도 K_author 필요)
  # R 폰의 A 메시지도 영구 복호 불가
```

방 폭파는 **작성자별로 자기 K_author만 삭제**. Bob이 자기 K_author_B를 지우면 Bob 메시지는 사라지지만 Alice 메시지는 Alice가 자기 K_author_A를 지워야 사라짐.

---

## 4. 키 자산 매트릭스

| 키 | 저장 위치 | 형태 | 영구성 | 소유 주체 |
|---|---|---|---|---|
| `K_author_A` | A 모듈 NVS (K_seal_A 봉인) | 32B AES-256 | A가 모듈 소지 · 방 존재 동안 | A 모듈 |
| `K_author_A` 사본 (내 로컬) | A 앱 RAM | 32B | A 앱 세션 동안 | A 앱 RAM |
| `K_author_A` 사본 (상대 로컬) | R 앱 RAM | 32B | R 앱 세션 동안 | R 앱 RAM |
| `E_A_priv`, `E_A_pub` | A 모듈 RAM | X25519 32B | 단일 KAUTHOR_REQUEST 왕복 동안 | A 모듈 |
| `E_R_priv`, `E_R_pub` | R 모듈 RAM | X25519 32B | 단일 KAUTHOR_REQUEST 왕복 동안 | R 모듈 |
| `session_key` | 양 모듈 RAM | 32B HKDF 파생 | wrap/unwrap 순간 | 양 모듈 |
| `IK_A_pub` (검증용) | R 모듈 NVS | Ed25519 32B | X3DH 이후 영구 | R 모듈 |

**서버가 절대 못 보는 것**: `K_author_A`, `session_key`, `M_plaintext`, `IK_A_priv`, `E_A_priv`, `E_R_priv`.
**서버가 보는 것**: `E_A_pub`, `E_R_pub`, `wrapped` (봉인 상태), `sig`, `nonce`, `timestamp`.

---

## 5. 배터리 · UX 트레이드오프

### 5.1 배터리 (A 모듈 CR2032 기준)

- 매 세션당 (R이 앱 열 때) 1회 wake-up 필요
- 1회 wake-up 비용: BLE 수신 + X25519 keygen + X25519 ECDH + HKDF + AES-GCM + Ed25519 sign ≈ 20-40ms 활성 시간
- 하루 5회 세션 가정 시 추가 소모: 100-200ms/day → 무시할 수준
- **주의**: 매 메시지가 아니라 매 세션임을 UX와 구현 양쪽에서 강제해야 함

### 5.2 UX

- **작성자가 오프라인 (모듈 떼짐)** → 상대는 그 작성자의 과거 메시지 못 봄
  - 이것이 원래 방어 목적. UX상 "작성자가 자리를 떠서 메시지가 잠겨 있음" 표시 필요
  - 카톡의 "비동기 아무 때나 읽기"와 다름. 사용자에게 명확히 알려야 함
- **자기가 자기 과거 메시지 읽기** → 자기 모듈 필요. Option B의 K_seal도 마찬가지이므로 추가 부담 없음
- **동시 여러 방** → 방별로 K_author 별도 요청. 대량 방 시 초기 획득 시간 증가

---

## 6. 잔여 리스크

### 6.1 K_author가 R 앱 RAM에 있는 동안

- **R 폰 라이브 압수 · RAM dump** → K_author 노출 → 압수 시점의 메시지 전량 복호 가능
  - 완화: Screen lock 30초 자동 K_author 플러시 (백그라운드 진입 시)
  - Cold boot attack 등 국가급 exploit은 완전 방어 어려움

### 6.2 R 앱 조작 (root/jailbreak)

- R 앱이 조작되어 K_author를 SQLCipher에 몰래 저장하면 방어 무효
  - 완화: Play Integrity / App Attest로 조작 감지
  - 정직한 R 앱만 신뢰 가능. 완전 방어 아님

### 6.3 화면 촬영 · 스크린샷

- R이 읽는 순간 평문이 화면에 표시됨 → 카메라 촬영, OCR 등 방어 불가
  - 완화: `expo-screen-capture`로 앱 내 캡처 차단 (release 빌드)
  - 물리 카메라는 근본적으로 방어 불가

### 6.4 서버가 KAUTHOR_REQUEST 릴레이를 차단

- 서버가 악의적으로 KAUTHOR_REQUEST를 A에게 전달하지 않으면 R은 K_author를 받지 못함
  - 이건 서비스 거부 (DoS)일 뿐 K_author 유출 아님
  - 자연스러운 fail-closed (읽기 실패 = 방어 성공)

### 6.5 서버의 트래픽 분석

- 서버는 KAUTHOR_REQUEST 왕복 시각을 볼 수 있음 → A와 R 간 통신 빈도 추론 가능
  - Phase 3 후속으로 Tor 또는 mixnet 검토

---

## 7. Option B 기존 계층과의 관계

K_author 층은 Option B의 기존 계층 위에 통합 추가되어 원 K_recv/K_self_R/lock_state 슬롯을 대체:

```
┌──────────────────────────────────────────────────┐
│  Signal Protocol (X3DH + Double Ratchet)        │  ← Phase 1 완료
│    - 전송 구간 E2EE                              │
└──────────────────────────────────────────────────┘
                    ↓
┌──────────────────────────────────────────────────┐
│  Option B · K_seal 봉인 (SQLCipher 마스터)      │  ← Phase 1 완료
│    - chain_state · prekey · SenderKey · 메시지 │
│      SQLCipher 안에 모듈이 봉인                  │
└──────────────────────────────────────────────────┘
                    ↓
┌──────────────────────────────────────────────────┐
│  ★ K_author · 작성자 통제 사후 폐기 (Phase 2)  │
│    - 방별 · 작성자별 재봉인 키                   │
│    - 원 K_recv/K_self_R/lock_state 슬롯 대체    │
│    - F5-recipient 방어                          │
└──────────────────────────────────────────────────┘
```

각 층은 독립적. K_author 층이 뚫려도 아래 층은 여전히 방어. Signal 프로토콜 무결성은 전혀 건드리지 않음.

---

## 8. 구현 체크리스트

### 8.1 펌웨어 (firmware_optb/)

- [ ] `k_author.c` 신규 · MINT_KAUTHOR · DESTROY_KAUTHOR · GetKAuthor (자기 폰 로컬) · KAUTHOR_REQUEST · KAUTHOR_RESPONSE 핸들러
- [ ] `opcodes.h` 갱신 · MINT/DESTROY/KAUTHOR_REQUEST/RESPONSE 옵코드 · SET_LOCK · GET_LOCK 제거
- [ ] `nvs_helpers.h` 갱신 · ROOM_AUTHOR_BASE 슬롯 하나 · ROOM_SELF · ROOM_PEER · ROOM_LOCK 슬롯 제거 · lock API 제거
- [ ] `ecdsa_sign.c` 재사용 (E_A_pub 서명)
- [ ] `mutual_auth.c` 재사용 (BLE Char 1 세션 AEAD)
- [ ] `room_keys.c` 삭제 (k_author.c 로 흡수)

### 8.2 앱 (app-rn/)

- [ ] `secret-module-client.ts` 인터페이스 · `requestKAuthor(authorId, roomId)` · `mintKAuthor(roomId)` · `destroyKAuthor(roomId)` · `getMyKAuthor(roomId)` · lock 관련 제거
- [ ] `mock-secret-module-client.ts` mock 구현
- [ ] `real-secret-module-client.ts` 실 BLE 구현
- [ ] `use-kauthor-session.ts` 신규 · zustand 비영속 슬라이스 · `memory_K_author[authorId][roomId]`
- [ ] `secret-signal-message-db.ts` 수정 · 저장/조회 시 작성자 K_author로 재봉인
- [ ] Screen lock hook · 30초 백그라운드 시 K_author 플러시
- [ ] UI · "작성자 모듈 부재로 메시지 잠김" 표시

### 8.3 서버 (server/)

- [ ] WS opcode `kauthor_request` / `kauthor_response` 릴레이 라우터
- [ ] Rate limit · 세션당 정상 빈도 초과 시 429
- [ ] 로그에 K_author 관련 필드 절대 기록 안 함 (Sealed 상태 그대로만)

### 8.4 테스트

- [ ] Jest · K_author 부트스트랩 · 세션 왕복 시뮬레이션
- [ ] pytest · 서버 릴레이 · 내용 blob으로만 처리 검증
- [ ] Playwright/Detox · A 모듈 떼짐 시 R이 읽기 실패하는 e2e

---

## 9. Golden Vector 요구

`PHASE2_GOLDEN_VECTORS.md`에 다음 벡터 추가 필요:

- **X25519 ECDH**: (E_A_priv, E_R_pub) → shared_secret 재현
- **HKDF-SHA256 with info=`"binu_ob_kauthor_peer_v2___"` ‖ `0x00` ‖ nonce (43B)**:
  shared_secret + nonce → session_key · A/R 양쪽 동일 · base 는 종단 NUL 포함 27B
- **AES-256-GCM (fixed nonce 0)**: session_key + K_author + aad → wrapped
- **Ed25519 sign/verify**: IK_A_priv, (E_A_pub || E_R_pub || nonce || ts) → sig

이 4개 벡터를 앱-펌웨어 양쪽 CI에서 통과해야 배포 게이트 통과.

---

## 부록 A · Signal Protocol과의 관계

Signal의 Forward Secrecy (FS)와 Post-Compromise Security (PCS)는 **전송 구간**의 방어책이다. K_author는 **로컬 저장 구간**의 방어책이다. 두 층은 직교하며 서로 대체하지 않는다.

Signal이 이 문제를 안 다루는 이유:
- Signal은 "recipient가 자기 기기에서 자기 데이터를 어떻게 저장하든 자유"라는 관점
- Disappearing messages 기능이 유일한 정책적 완화책
- 하드웨어 모듈 없이는 크립토적 강제 자체가 불가능

BINU는 하드웨어 모듈이 있기 때문에 이 층을 실현할 수 있다. 이것이 Option B 아키텍처의 실제 차별점이 되는 지점.

---

## 부록 B · 명명 결정 이력

- **K_me** (2026-07-25 초안): 최초 제안. 소유격이 애매 (누구 관점의 me?)
- **K_author** (2026-07-25 확정): "이 메시지의 작성자가 통제하는 키". Signal의 "Sender Keys"(SKDM)와 충돌 방지. 개념이 명확.

원 Option B의 두 키 통합:
- 원 `K_self_R`: 내가 보낸 메시지를 내 폰에 저장할 때 봉인 → K_author 자기 사용 케이스
- 원 `K_me`: 내가 보낸 메시지를 상대 폰에 저장할 때 봉인용 배급 → K_author 상대 배급 케이스

둘 다 K_author 하나로 통합. 방마다 작성자마다 하나의 K_author.
