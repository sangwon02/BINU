# BINU 최종 아키텍처 · 팀 공식 계약

> **문서 상태**: v1.3 · 2026-08-24 (firmware_optb `e7d8669` 기준 코드 재대조)
> **스코프**: 하드웨어 모듈 기반 E2EE 메신저 · 전체 시스템 아키텍처 개요
> **대상**: 신규 팀원 온보딩 · 팀 내부 리뷰 · 발표 자료 근거
> **정본 코드**: `firmware_optb/` (Option B 펌웨어) · `app-rn/src/features/module/option-b/` ·
> `server/binu_server/api/routers/normal_e2ee/`. 레거시 `firmware/` (BINU3 라인) 는 이 문서와 무관.
> **변경 이력**
> - v1.3 · 2026-08-24 · **firmware_optb 코드 재대조.** 모듈 자체 Ed25519 identity 키쌍을
>   재료 표 · 배급 프로토콜 · Q5 에 명시 (K_author 배급 서명 주체 = **모듈** identity_priv ·
>   폰 OS 의 Signal identity 와 별개) · 상대 모듈 pub 이 서버 경유라는 신뢰 한계 명시 ·
>   wrapped 의 AAD/nonce · BLE Mutual Auth 와이어 · Session AEAD 범위 · 모듈 NVS 슬롯
>   재사용 버그(2026-08-10) 이력 · 그룹 슬롯 미회수 · GKEK 배급이 1:1 과 다른 점(서명 없음 ·
>   장기키 · FS 없음) · 자석 뗌 펌웨어 시퀀스 · 휴면 Char(4·5) 정리
> - v1.2 · 2026-08-07 · **실기기 검증 결과 반영 · 전 항목 코드 대조.** K_author 배급
>   HKDF 파라미터 v2 정정 · 자석 뗌/재부착 두 경로 명시 · 생존 증명 만료 층 추가 ·
>   ct_double 봉투의 평문 작성자 명시 · 서버 저장 내역 표 · 모듈 슬롯/Group ID 한계 (Q10·Q11)
> - v1.1 · 2026-08-06 · Phase D · Wire K_author 봉인 · Race window 구조적 폐쇄 반영 ·
>   상세 · `docs/PHASE_D_WIRE_KAUTHOR_WRAP.md`

---

## 목차

1. [큰 그림 · 3층 방어](#1-큰-그림--3층-방어)
2. [핵심 재료 · 어디에 뭐가 있나](#2-핵심-재료--어디에-뭐가-있나)
3. [기능 A · 메시지 봉인 (이중잠금)](#3-기능-a--메시지-봉인-이중잠금)
4. [기능 B · K_author 안전 배급](#4-기능-b--k_author-안전-배급)
5. [기능 C · 로컬 저장 봉인](#5-기능-c--로컬-저장-봉인)
6. [자석 = 절대 통제권](#6-자석--절대-통제권)
7. [위협 방어 · 시나리오별](#7-위협-방어--시나리오별)
8. [자주 나오는 질문](#8-자주-나오는-질문)

---

## 1. 큰 그림 · 3층 방어

BINU 는 Signal 프로토콜을 **그대로** 채용하고, 그 위에 하드웨어 모듈로 두 개의 방어층을 추가합니다.

```
┌────────────────────────────────────────────────────────┐
│  1층 · Signal 프로토콜 (전송 구간)                     │
│  → message_key 로 개별 메시지 봉인                     │
│  → 서버는 절대 못 봄                                    │
│  → Forward Secrecy · Post-Compromise Security          │
└────────────────────────────────────────────────────────┘
                          ↓
┌────────────────────────────────────────────────────────┐
│  2층 · K_author 작성자 봉인 (BINU 추가층)              │
│  → 작성자가 통제 · 물리 자석으로 제어                  │
│  → 자석 뗌 = 상대 폰에서도 못 읽음                     │
│  → F5-recipient 방어                                    │
└────────────────────────────────────────────────────────┘
                          ↓
┌────────────────────────────────────────────────────────┐
│  3층 · K_seal SQLCipher 저장 봉인                      │
│  → 로컬 파일을 하드웨어 모듈 열쇠로 잠금               │
│  → 모듈 없으면 파일 자체를 못 엶                       │
│  → F5-self 방어                                         │
└────────────────────────────────────────────────────────┘
```

**핵심 원칙**: 각 층은 독립. 한 층이 뚫려도 나머지 층이 방어. Signal 프로토콜 무결성은 전혀 건드리지 않음.

---

## 2. 핵심 재료 · 어디에 뭐가 있나

세 개의 독립된 하드웨어 신뢰 루트를 사용합니다.

| 저장소 | 무엇 | 특성 |
|--------|------|------|
| **폰 OS 보안 칩** (Android Keystore / iOS Keychain) | **Signal** `identity_priv` (Ed25519 · 계정의 평생 신원 · X3DH/Sealed Sender 서명) | 회원가입 시 생성 · 계정 삭제까지 유지 · JS 로 안 나옴 (`crypto/normal/identity/native-identity.ts`) |
| **BINU 하드웨어 모듈** (nRF52840 · NVS) | **모듈** `identity_priv/pub` (Ed25519 · 모듈 자체 신원 · 첫 부팅 TRNG) · `K_seal` (32B) · `pairing_fingerprint` (16B · TOFU) · `K_author` (peer 별 · 그룹 별 32B) · `GKEK` (그룹별 32B) · `boot_counter` (4B) | 자석 스위치로 물리 통제 · 개인키 · K_author · GKEK 원본은 BLE 로 안 나감 (`module_identity.c` · `nvs_helpers.h`) |
| **폰 SQLCipher** (파일시스템) | Signal Ratchet 상태 · prekey · Sender Keys · 저장된 메시지 | K_seal 파생 vault key 로 AES-256 봉인 |
| **앱 RAM** (프로세스 메모리) | Vault Keys · K_author 사본 · Message Keys · BLE session_key | 세션 동안만 · 자석 뗌/BG 30s/로그아웃 시 즉시 파괴 |

> **⚠️ "identity_priv" 는 두 개다.** 폰 OS 의 Signal identity (계정 = 사람) 와 모듈 NVS 의
> 모듈 identity (하드웨어 = 세션 통제기) 는 **완전히 다른 키쌍**입니다. 이 문서에서
> "Alice identity_priv" 라고만 쓰면 헷갈리므로 아래부터는 **폰 identity** / **모듈 identity**
> 로 구분합니다. K_author 배급 서명 · BLE Mutual Auth 서명 · 생존 증명 서명은 전부
> **모듈 identity** 입니다 (`k_author.c kauthor_ed25519_sign` · `mutual_auth.c` ·
> `liveness_ping.c`). X3DH · Sealed Sender · Sender Key 서명은 **폰 identity** 입니다.
> 앱은 자기 모듈 identity_pub 을 `GET_MODULE_IDENTITY_PUB (0x33)` 로 읽어 서버
> `/module_identity/register` 에 올리고, 상대는 `/module_identity/{user_id}` 로 조회합니다.

---

## 3. 기능 A · 메시지 봉인 (이중잠금) · **Phase D**

### 원리 · Wire 이중 봉인 (Race window 구조적 폐쇄)

```
평문 "안녕!"
    ↓ [1층] Signal Double Ratchet + Sealed Sender
    ↓        AES-256-GCM(message_key, "안녕!") · Sealed Sender wrap
ct_signal (= Signal wire)
    ↓ [2층 · Phase D] Alice K_author 로 한 번 더 봉인
    ↓        AES-256-GCM(Alice K_author, ct_signal, aad=version||authorId)
ct_double (서버로 나가는 최종 형태)
```

**최종 형태**: `AES-GCM(K_author, AES-GCM(message_key, "안녕!") + Sealed Sender wrap)`

**Phase D 의 결정적 성질** · Bob 이 K_author 없으면 **Signal 복호를 시도조차 못 함** · 평문이 Bob RAM 어디에도 만들어지지 않음 (F5-recipient race window 구조적 폐쇄). ct_double 을 pending 큐에 보관하고 · Alice 자석 복귀 시 자연 복구.

### message_key 는 어떻게 만들어지나 · Signal Double Ratchet

Alice · Bob 이 각자 자기 개인키와 상대 공개키로 대칭적 계산 → 같은 message_key 도달.

```
[Step 1 · 최초 1회 · X3DH]
Bob Pre-Key + Alice Priv-Key → X25519 × 4 + HKDF-SHA256 → Root Key (SK)

[Step 2 · 매 왕복 · DH Ratchet]
Root Key + 새 X25519 ECDH → HKDF → New Root Key + Chain Key

[Step 3 · 매 메시지 · Symmetric Ratchet]
Chain Key → HKDF → Message Key + Next Chain Key

[Step 4 · 메시지 봉인]
Message Key + 평문 → AES-256-GCM → ct_signal
```

Message Key 는 사용 즉시 파괴 · Chain Key 도 forward 되며 이전 값 zeroize (Forward Secrecy).

### K_author 는 어떻게 얻나

- **Alice** · 자기 모듈에서 언제든 조회 (BLE Char 3 · `GET_KAUTHOR 0x30` · 상대별 ·
  키는 상대 user_id 의 SHA-256 32B · 없으면 `MINT_KAUTHOR 0x31` 로 TRNG 생성 · 멱등)
- **Bob** · Alice 모듈에서 세션당 1회 배급받아 앱 RAM 캐시

Bob 이 K_author 를 받는 프로토콜은 **기능 B** 참조.

> K_author 는 **peer(상대) 별**입니다 — "방" 이 아니라 "누구에게 쓰는가" 의 축
> (P2-CD Step 7 · 2026-08-03 · `nvs_helpers.h`). Alice 가 Bob 에게 쓰는 K_author 와
> Charlie 에게 쓰는 K_author 는 다른 32B 입니다. 비밀 그룹은 별도 축 (그룹 ID 해시 별 ·
> `MINT_GROUP_KAUTHOR 0x54`).

---

## 4. 기능 B · K_author 안전 배급

**팀원 질문의 정답 부분.** K_author 자체를 그대로 보내지 않음. 매 세션마다 새로 만든 임시 X25519 키쌍으로 봉인해서 전달.

### 프로토콜 · KAUTHOR_REQUEST / RESPONSE

세 옵코드가 모두 BLE Char 3 위에서 돌고, 폰끼리는 서버가 opaque 로 중계합니다
(`k_author.c` `handle_kauthor_init / serve / accept`).

```
[Bob 세션 시작 · 채팅방 진입]

1. Bob 폰 → Bob 모듈 · KAUTHOR_INIT (0x40) · [author_id_hash(32) ‖ peer_id_hash(32)]
   Bob 모듈: 임시 X25519 키쌍 (E_R) 생성 · nonce 16B TRNG · timestamp = 모듈 uptime(ms)
             → { E_R_pub, nonce, timestamp } 반환 · E_R_priv 는 모듈 RAM 에만 (단일 슬롯)
                    ↓
2. Bob → Alice · { E_R_pub, nonce, timestamp }
                    ↓ (서버 릴레이 · opaque)
3. Alice 폰 → Alice 모듈 · KAUTHOR_SERVE (0x41) · [peer_id_hash(32) ‖ E_R_pub ‖ nonce ‖ ts]
   Alice 모듈:
   E_A = X25519.generate()                     ← Alice 임시 키쌍
   shared      = X25519(E_A_priv, E_R_pub)     ← ECDH
   session_key = HKDF-SHA256(
       ikm  = shared,
       salt = zero32,                              ← 0x00 × 32
       info = "binu_ob_kauthor_peer_v2___" || 0x00 || nonce
   )                                           ← 26B 태그 + 종단 NUL(1B) + 16B = 43B
                                               ← NUL 은 펌웨어가 C 리터럴을
                                                  27B (= sizeof) 로 복사해서 생긴다
   wrapped     = AES-256-GCM(
       key   = session_key,
       nonce = 0x00 × 12,                      ← 고정 영 nonce · session_key 가 매번 새
                                                  것이라 안전 (`kauthor_aes_gcm_encrypt`)
       aad   = peer_id_hash(32) || timestamp(8B LE),
       pt    = K_author(32)
   )                                           ← 48B (32 + tag 16)
   sig         = Ed25519(
       Alice **모듈** identity_priv,
       E_A_pub || E_R_pub || nonce || timestamp   ← 88B
   )                                            ← MITM 방어
                    ↓
4. Alice → Bob · { E_A_pub, wrapped, sig }
                    ↓
5. Bob 폰 → Bob 모듈 · KAUTHOR_ACCEPT (0x42) · [E_A_pub ‖ wrapped ‖ sig ‖ author_module_pub(32)]
   Bob 모듈:
   Ed25519.verify(Alice 모듈 identity_pub, ...) ← 실패 시 AUTH_FAIL · pending 소각
   shared      = X25519(E_R_priv, E_A_pub)     ← 대칭 계산 · 같은 값
   session_key = HKDF-SHA256(
       ikm  = shared,
       salt = zero32,
       info = "binu_ob_kauthor_peer_v2___" || 0x00 || nonce
   )                                           ← Alice 측(3번)과 **완전히 동일한 43B**
                                                  26B 태그 + 종단 NUL(1B) + 16B nonce
                                               ← 펌웨어도 양쪽 다 같은 헬퍼
                                                  (`kauthor_build_hkdf_info`) 를 쓴다
   K_author    = AES-GCM.decrypt(session_key, wrapped, aad 동일)
                    ↓ 모듈 → 폰 응답은 BLE Session AEAD 로 다시 봉인 · E_R_priv 즉시 zeroize
6. Bob 앱 RAM 캐시 (파일 저장 X · 세션 종료 시 소각)
```

> **author_module_pub 은 어디서 오나** · Bob 앱이 서버 `/module_identity/{alice}` 에서
> 받아 ACCEPT 요청에 실어 줍니다 (`kauthor-relay-dispatcher.ts` → `fetchModuleIdentityPub`).
> 메모리 캐시만 있고 **대역 외 검증이나 핀 고정은 없습니다.** 따라서 5번의 서명 검증이
> 막는 것은 *서버를 통과하는 제3자* 와 *수동적인 서버* 이고, **능동적으로 악의적인
> 서버** (상대 모듈 pub 을 자기 것으로 바꿔치기 + 2번의 E_R_pub 을 자기 것으로 바꿔치기)
> 는 이론상 막지 못합니다. 모듈 pub fingerprint 를 QR 등으로 대역 외 확인하는 UX 가
> 닫아야 할 구멍이고 **아직 없습니다.** (X3DH identity 에는 TOFU 가 있지만 모듈 pub
> 에는 없음.)

> **v2 태그 주의** · P2-CD (2026-08-03) 에서 방 축을 peer 축으로 바꾸며 info 태그를
> `..._delivery_v1` → `..._peer_v2___` 로 올리고 nonce 를 salt 에서 info 로 옮겼습니다.
> 정본은 `firmware_optb/src/k_author.c` (`HKDF_INFO_KAUTHOR_BASE`) 이고, 골든 벡터도
> v2 로 재생성돼 있습니다. 옛 v1 문자열로 검증하면 값이 안 맞습니다.
>
> ⚠️ **종단 NUL 1B 는 고치면 안 되는 정본 계약** · 펌웨어의
> `HKDF_INFO_KAUTHOR_BASE_LEN 27` 은 v1 태그가 딱 27글자였던 시절의 길이가 v2(26글자)
> 로 개명한 뒤에도 남은 것이라, `memcpy` 가 C 리터럴의 **종단 `0x00` 까지** 복사한다 —
> 태생은 사고지만 이미 플래시된 모듈이 이 43B 로 동작하므로 **이것이 정본 wire 계약**이다.
> "버그니까 26B 로 고치자" 며 펌웨어를 바꾸면 기존 모듈과 session_key 가 갈려
> **비밀 1:1 이 양방향 모두 깨진다** (2026-08-09 앱 mock 이 42B 로 만들었다가 실기기↔에뮬
> `kauthorAccept` 이 GCM 태그 실패로 전멸한 실적 있음). 앱·문서·골든 벡터가 43B 에 맞춘다.
>
> 비밀 그룹의 GKEK wrap 은 별도 태그 `"P2E_GKEK_WRAP_v1"` (salt=zero32) 를 씁니다
> (`firmware_optb/src/group_kauthor.c`).

### 이 프로토콜이 보장하는 3가지

| 보장 | 실현 방식 |
|------|----------|
| **기밀성** | 서버는 `wrapped` 만 봄 · session_key 없이는 못 엶 |
| **Forward Secrecy** | 매번 새 임시 키 · 세션 끝나면 파괴 → 미래 유출로 과거 복호 불가 |
| **위조 방지** (MITM) | Alice **모듈** identity_priv 서명 · Bob 모듈이 Alice 모듈 identity_pub 로 검증. 단 그 pub 의 출처가 서버라 **악의적 서버는 예외** (위 주의) |

### 왜 상대의 장기 공개키로 안 하나

만약 Bob 의 장기 공개키로 K_author 를 봉인하면 · **미래에 Bob 장기 개인키가 유출되는 순간 · 과거 모든 K_author 배급 봉투를 다 복호 가능**. 임시 키 방식은 세션 종료 후 임시 개인키를 파괴하므로 · 어떤 미래 유출로도 과거 세션은 복호 불가.

### 배급 빈도

**세션당 1회** · Bob 이 채팅방 열 때 · 이후 캐시 재사용

**언제 파괴되나**:
- Alice 자석 뗌 → 서버 브로드캐스트 → Bob RAM 즉시 파괴
- Bob 앱 백그라운드 30초 → 자동 flush
- Bob 로그아웃 · 앱 종료 → 자동 flush

**다시 필요하면** · Bob 이 다시 요청 · Alice 모듈이 붙어 있으면 즉시 응답 (author_online broadcast + restore_kauthor sweep 자동)

---

## 5. 기능 C · 로컬 저장 봉인

### 4개 SQLCipher DB · K_seal 파생 vault key 로 잠금

```
[Bob 세션 부팅]

BINU 모듈 (Bob)
     ↓ BLE Mutual Auth
K_seal (32B) 앱 RAM 배급
     ↓ HKDF 4 도메인 파생
     ↓ (info = "binu-secret-{domain}-v1")
Vault Keys × 4
     ↓ SQLCipher 파일 오픈
📁 sessions.db     ← Signal 상태 (root_key · chain_key · dh_priv)
📁 prekeys.db      ← X3DH signed_prekey · one_time_prekey 개인키
📁 senderkeys.db   ← 그룹 Sender Keys
📁 messages.db     ← 저장된 ct_local (K_author 봉인 상태)
```

**모듈 없으면** · K_seal 없음 → Vault Keys 파생 불가 → SQLCipher 4개 파일 다 못 엶 → Signal 프로토콜이 아예 시작조차 못 함.

### BLE Mutual Auth · K_seal 이 폰으로 오는 길 (`mutual_auth.c` · `session_aead.c`)

```
앱 → 모듈 · AUTH_INIT (0x10)   [E_A_pub(32)]                         ← 앱 임시 X25519
모듈 → 앱 · AUTH_INIT 응답     [E_M_pub(32) ‖ pairing_fingerprint(16)
                               ‖ module_identity_pub(32)
                               ‖ sig(64) = Ed25519(모듈 identity_priv,
                                                    E_M_pub ‖ SHA-256(E_A_pub))]
앱:   sig 검증 · fingerprint/identity_pub TOFU (첫 페어링 저장 · 이후 불일치면 접속 거부)
      session_key = HKDF-SHA256(X25519(E_A_priv, E_M_pub), salt=zero32,
                                info="binu_ob_session_v1")
앱 → 모듈 · AUTH_VERIFY (0x11) [E_A_pub(32)]  ← 모듈이 INIT 때 값과 대조 (replay 방어)
                               → 이후 Char 2·3·4·5 의 요청/응답 payload 는
                                 AES-256-GCM(session_key) 봉인
                                 nonce = [direction(1B) ‖ counter(11B LE)]
앱 → 모듈 · GET_K_SEAL (0x20)  → [K_seal(32)]  (Session AEAD 안)
```

> **펌웨어 쪽 한계 (정직하게)** · `ble_control_service.c` 는 "세션이 활성이면 AEAD, 아니면
> 평문 통과" 입니다. 즉 인증 전 `GET_K_SEAL` 을 **펌웨어가 거부하지 않습니다.** 순서는
> 앱이 강제합니다 (`real-secret-module-client.ts` `requireReady()` → Mutual Auth 완결 전엔
> 어떤 op 도 안 보냄). 인증 없는 요청을 모듈이 거절하게 만드는 건 Phase 3 하드닝 과제.
> 지금 공격자가 이 틈을 쓰려면 **모듈을 물리적으로 갖고 자기 BLE 클라를 붙여야** 하므로
> Q7 의 "모듈 자체를 훔쳐야 한다" 와 같은 등급이긴 합니다.

### 저장 형태 · 이중 봉인

메시지는 messages.db 안에 **`K_author` 로 재봉인된 상태** 로 저장됩니다.

```
┌─ 겉봉투 · SQLCipher 파일 (Bob K_seal 로 잠금) ────┐
│                                                    │
│    ┌─ 안쪽 · 개별 메시지 ct_local ─────────────┐  │
│    │  🔒 열쇠 · Alice K_author (Alice 모듈)   │  │
│    │       → 평문 "안녕!"                      │  │
│    └────────────────────────────────────────────┘  │
│                                                    │
│    ┌─ 안쪽 · 다른 메시지 ─────────────────────┐   │
│    │  🔒 열쇠 · Charlie K_author              │   │
│    │       → "밥아 안녕"                      │   │
│    └───────────────────────────────────────────┘   │
└────────────────────────────────────────────────────┘
```

즉 **한 파일 안에서도 · 각 메시지는 그 작성자의 K_author 로 별도 봉인**. 작성자마다 다른 열쇠 · 각 작성자 모듈이 필요.

### 미디어도 같은 규율 (사진 · 동영상 · 파일 · 카드)

미디어는 크기에 따라 두 경로로 나뉘지만, **"미디어를 여는 열쇠가 K_author 봉투 안에 있다"** 는 점은 같습니다. 그래서 두 경로의 보안 등급이 동일합니다.

**소용량 (사진 · 짧은 영상 · 문서 · 100MB 이하)**

```
파일 바이트 → media_key (파일마다 새 랜덤 32B) 로 AES-GCM 봉인
           → 암호문만 CDN 업로드 (서버는 opaque 바이트만 봄)

media_key + nonce + digest → MediaBody → 메시지 본문에 실림
           → 본문 전체가 Signal 봉인 → (비밀방이면) K_author 봉인 → SQLCipher
```

**대용량 (긴 영상 · 100MB 초과 · 최대 5GB)**

```
파일 → file_key (랜덤 32B) 로 16MB 청크 단위 AES-GCM → blob 업로드
media_ref = {url, file_key, size, mime, ...} → 메시지 본문에 실림
           → 소용량과 똑같이 Signal + K_author + SQLCipher 봉인
```

대용량은 blob 자체를 다시 감싸지 않습니다. **file_key 가 K_author 봉투 안에 있으므로 blob 은 자연히 opaque** 이기 때문입니다 (봉인된 금고 안에 열쇠가 있는 잠긴 상자). 100MB 영상을 K_author 로 한 번 더 통째 재암호화하면 재생 지연만 생기고 방어 이득은 없습니다.

**결과 · F5-recipient (Bob 폰 + Bob 모듈 압수) 방어**

| 공격자가 얻는 것 | 미디어를 열 수 있나 |
|---|---|
| CDN 의 암호문 blob | ❌ media_key / file_key 없음 |
| Bob K_seal → SQLCipher 오픈 | ❌ Alice 메시지는 ciphertext_kauthor · opaque |
| Bob 모듈의 K_author 전부 | ❌ Alice K_author 는 Alice 모듈에만 |

**평문 수명 규율** · 비밀방에서 미디어를 열면 복호 평문이 잠시 필요합니다. 이 평문은 (1) 소용량은 RAM 에만 (`useSecretMediaCache` · 제거 시 `fill(0)`), (2) 대용량 재생은 임시 파일이지만 **뷰어를 닫는 순간 삭제** 되고 앱 시작 시 sweep 이 잔존분을 걷어냅니다. 방 폭파 · 로그아웃 시에도 RAM 캐시를 zeroize 합니다.

**연락처 · 프로필 카드는 미디어가 아닙니다.** 본문에 태그를 붙인 순수 텍스트라 CDN 업로드도 media_key 도 없고, 텍스트와 완전히 같은 경로로 보호됩니다.

---

## 6. 자석 = 절대 통제권

BINU 아키텍처의 핵심 UX 성질.

### 자석 뗌 흐름

자석을 떼면 Alice 앱에는 **두 사건 중 하나**가 옵니다. 어느 쪽이 올지는 타이밍
문제라 예측할 수 없고, **2026-08-07 실측(펌웨어 재작성 전)에서는 두 번째가 더 흔했습니다**
(Hall notify 없이 링크부터 끊긴 경우가 대부분 · 원인과 수정은 아래 "모듈 쪽" 참고).

```
[Alice 자석 뗌]
     ├─ (A) Hall 센서 감지 → BLE DETACH_IMMINENT notify → Alice 앱
     └─ (B) notify 없이 BLE 링크부터 끊김 → 'disconnected' 이벤트
              (전원 차단 · 거리 이탈 · notify 유실)
     ↓
      두 경로 모두 같은 함수로 수렴 · revokeEverywhereOnModuleLoss()
     ↓
   ┌─ 1:1 축 ─────────────┐   ┌─ 그룹 축 ──────────────────┐
   │ author_offline       │   │ 참여 중인 비밀 그룹 전부에  │
   │  → 서버 fan-out      │   │ group_kauthor_revoked relay │
   │  → revoke_kauthor    │   │  (서버는 저장 없이 중계만)  │
   └──────────────────────┘   └─────────────────────────────┘
     ↓
연관된 모든 Bob 폰:
     ↓ 프레임 수신 · Alice K_author 캐시 즉시 파괴 (32B zeroize)
     ↓ 화면 재-hydrate (loadConversation / loadGroup)
     → 🔒 "작성자 부재로 메시지 잠김" UI 표시
```

> **⚠️ 구현 규율** · 두 경로가 **같은 함수**를 부르게 유지할 것. 예전에 그룹
> fan-out 이 (A) 경로에만 있어서, 실기기에서 실제로 도는 (B) 경로에서는 비밀
> 그룹이 통째로 안 잠겼습니다. 같은 일을 하는 진입점이 둘이면 한쪽에서 조용히
> 빠집니다 — 2026-08-07 에 같은 모양의 버그를 다섯 건 고쳤습니다.

**모듈 쪽에서 실제로 일어나는 일** (`hall_sensor.c` · 2026-08-19 재작성 후)

```
Hall 핀 edge (ISR) → 120ms 디바운스 → 워크큐
  step NOTIFY     · DETACH_IMMINENT (0x61) · [ver ‖ op] 2B 를 Session AEAD 로 봉인해
                    Char 6 notify (30B) · 세션 없으면 skip (평문 fallback 없음)
  ↓ 150ms         · notify 가 큐에서 실제로 나갈 시간
  step DISCONNECT · 활성 링크 끊음
  ↓ 200ms
  step OFF        · 광고 정지 → Hall 핀 sense latch → System OFF (~0.4µA)
자석 재부착      · 핀 LOW → wake → **칩 리셋 → 재부팅** → 광고 재개 → 앱 재연결 · Mutual Auth 부터
```

- 단계 사이에 자석이 다시 붙으면 어느 단계든 **중단하고 되돌립니다** (예약된 OFF 취소).
  2026-08-19 이전엔 이 취소가 없어 뗐다 바로 붙이면 세션이 이유 없이 끊겼습니다.
- "자석 뗌 = 모듈 전원 차단" 이므로 모듈 RAM 의 BLE session_key · K_author 배급 pending
  상태는 자연히 사라집니다. NVS 의 K_author · K_seal 은 남습니다 (다음 부팅에 다시 씀).
- 2026-08-07 실측에서 (B) 가 흔했던 **원인이 이 재작성으로 밝혀졌습니다** — 옛 핸들러는
  한 워크 안에서 `k_msleep(150)+(200)` 으로 시스템 워크큐를 붙잡았는데, BLE notify 도
  **같은 워크큐**로 나가므로 DETACH_IMMINENT 가 큐에만 쌓인 채 disconnect 가 먼저 갔습니다.
  지금은 단계마다 워크를 다시 예약해 워크큐를 놓아주므로 (A) 도달률이 올라가야 정상 ·
  **재작성 후 실기기 재실측은 아직 없음.** 어느 쪽이 와도 앱은 같은 함수로 수렴하므로
  동작 차이는 없습니다 (아래 규율).

### 신호가 못 오는 경우 · 생존 증명 만료 (fail-closed 폴백)

위 흐름은 "**신호가 오면 잠근다**" 입니다. 그래서 신호가 못 가면 (서버 다운 ·
상대가 비행기 모드로 회피 · 배터리 탈거로 BLE 끊김조차 안 옴) 아무 일도
일어나지 않습니다. 그 구멍을 반대 방향의 층이 막습니다.

```
Alice 모듈 → 30초마다 서명된 생존 증명 (Ed25519 · 72B) → 서버 중계 → Bob
     ↓
Bob 앱 · 90초간 증명이 끊기면
     ↓ 1:1 축 + 그룹 축 K_author 모두 폐기 · 화면 재-hydrate
     → 🔒 잠금
```

**와이어** (`liveness_ping.c` · op `LIVENESS_ATTEST 0x62` · Char 6 · 앱 `author-alive-tracker.ts`)

```
payload 72B = boot_counter(4B LE) ‖ uptime_ms(4B LE) ‖ sig(64B)
sig = Ed25519(모듈 identity_priv, "binu/module-alive/v1" ‖ boot_counter ‖ uptime_ms)
```

- 800ms 평문 liveness ping(`0x60` · 5B · 내 폰용) 37 tick 마다 한 번을 서명본으로
  바꿔 보냅니다 — BLE 트래픽 증가 없음 · 모듈 일은 Ed25519 서명 1회/30초.
- **재생 방어** · 모듈엔 시계가 없어 절대 시각 대신 `(boot_counter, uptime)` 쌍을 씁니다.
  `boot_counter` 는 NVS 에 있고 **켤 때마다 +1** (자석 재부착 = 재부팅 = +1) · uptime 은
  그 부팅 안에서 단조. 수신자는 마지막으로 본 쌍보다 **큰 것만** 받아들이므로 적대적
  서버가 옛 프레임을 다시 틀어도 거부됩니다.
- 검증 키는 Alice **모듈** identity_pub (서버 `/module_identity/{alice}` 에서 조회) —
  따라서 기능 B 와 같은 한계가 있습니다 (악의적 서버가 pub 을 바꿔치기하면 가짜 증명도
  가능). 수동적 서버 · 중계 장애 · 상대의 신호 회피에 대해서는 정확히 설계대로 닫힙니다.

서버는 이 증명을 **만들 수도 열 수도 없습니다** — 모듈만 서명할 수 있고 검증은
받는 쪽이 합니다. 적대적 서버가 가짜 생존 증명을 지어낼 수 없다는 것이 이 층의
핵심입니다 (상대 모듈 pub 을 진짜로 갖고 있다는 전제 하에).

그 밖의 폴백: Bob 앱 백그라운드 30초 · 상대 `module_off` / `peer_left` 신호 ·
로그아웃 — 모두 **두 축을 함께** 비웁니다.

### 자석 재부착 · 자동 복구

복구 방향이 **두 축에서 서로 다릅니다.** 1:1 은 서버가 상대에게 밀어 주지만,
그룹 wrap 은 내 모듈만 만들 수 있어 서버가 대신 밀 수 없습니다.

```
[Alice 자석 재부착]
     ↓ Alice 모듈 재부팅 · BLE 재연결 · Mutual Auth 완결 (phase=ready)
     ↓
   ┌─ 1:1 축 · 서버가 민다 ────────┐  ┌─ 그룹 축 · 내가 직접 뿌린다 ──────┐
   │ author_online broadcast       │  │ 참여 중인 비밀 그룹 전부에         │
   │  → 서버가 restore_kauthor push│  │ K_author wrap 재-relay             │
   │  → Bob 이 알아서 재요청       │  │ (MINT 는 멱등 · 키 회전 없음)      │
   └───────────────────────────────┘  └────────────────────────────────────┘
     ↓
Bob 앱 · 캐시 회복 + 화면 재-hydrate → 🔒 UI 해제 · 메시지 자동 표시
```

> **⚠️ 구현 규율** · 그룹 재배포를 **방 화면 마운트에만** 걸지 말 것. 그러면 그
> 방을 열기 전까지 상대 화면이 잠긴 채 남습니다. 모듈 ready 와 소켓 재연결에
> 걸어야 화면과 무관하게 풀립니다.
>
> 그리고 키를 받은 뒤 **반드시 화면을 다시 그릴 것.** 이미 복호돼 그려진 행은
> 키 캐시가 바뀌어도 저절로 갱신되지 않습니다. "재삽입할 행이 없으면 재렌더를
> 건너뛰는" 최적화가 정확히 이 경우를 깨뜨렸습니다.

### 결과

Alice 는 자기가 보낸 메시지의 **실질적 접근권을 · 자석 스위치 하나로 완전 통제**. 상대 폰에 데이터가 남아 있어도 · 열쇠는 Alice 손에.

---

## 7. 위협 방어 · 시나리오별

| 공격 시나리오 | 공격자가 못 하는 이유 |
|--------------|----------------------|
| **Bob 폰만 압수** (모듈 없이) | K_seal 없음 → SQLCipher 못 엶 → 봉인된 파일만 |
| **Bob 폰 + Bob 모듈 압수** (F5-self) | 파일은 열림 · 하지만 각 메시지는 K_author 봉인 · Alice 모듈까지 필요 |
| **Bob 폰 + Bob 모듈 + Alice 자석 off** (F5-recipient) | K_author 획득 불가 · Alice 자석 붙기 전까지 저장된 Alice 메시지 못 읽음 |
| **서버 압수** (사후 · 수동) | ct_double 만 봄 · 두 봉인 다 못 풀음 · 서버 저장 자체 없음 |
| **네트워크 도청** | TLS + 이중 봉인 · 서버 관점과 동일 |
| **폰 identity_priv 유출** (Signal) | 과거 메시지 안전 (Q4 · X3DH EK 파괴 + ratchet) · 미래 위장은 Signal TOFU fingerprint 재검증으로 감지 |
| **Alice 모듈 identity_priv 유출** (SWD 로 NVS 덤프 등) | 과거 K_author 배급 봉투는 안전 (임시 X25519 · FS) · 하지만 **그 모듈의 K_author · K_seal · GKEK 도 같은 NVS 에 있으므로** 유출 = 모듈 탈취와 동일 등급 (Q7) · 가짜 생존 증명 · 가짜 배급 서명 가능 |
| **능동적 악의 서버** (운영 중 실시간 MITM) | ⚠️ **현재 한계.** 상대 *모듈* identity_pub 을 서버에서 받기 때문에 (대역 외 검증 없음) 서버가 pub 과 E_R_pub 을 바꿔치기하면 K_author 배급과 생존 증명을 중간에서 가로챌 수 있음. Signal 층(폰 identity · TOFU)은 그대로 막히므로 **평문은 안 나가지만 K_author 층이 무력화** 됨. 대책: 모듈 pub fingerprint 대역 외 확인 UX (미구현) |

> 위협 모델 요약 · BINU 의 추가 두 층이 전제하는 적은 **수동적 서버 + 사후 압수 +
> 상대 폰/모듈 압수** 입니다. 실시간으로 악의적인 서버는 Signal 층이 막고, K_author
> 층은 모듈 pub 대역 외 검증이 붙어야 같은 수준이 됩니다.

---

## 8. 자주 나오는 질문

### Q1. 메시지가 이중잠금인데 message_key 는 Signal 로 얻고 · K_author 는 어떻게 안전하게 상대까지 가나요?

**답**: 매 세션마다 새 임시 X25519 키쌍으로 ECDH → HKDF 로 세션 키 파생 → AES-GCM 으로 K_author 봉인 → Alice **모듈** 신원키로 서명 → 서버 릴레이 → Bob 모듈이 대칭 계산으로 세션 키 복원 → K_author 복호. 상대의 장기 공개키 대신 임시 키를 쓰는 이유는 미래 유출로부터 과거 세션을 지키기 위함 (Forward Secrecy). 양쪽 모듈 밖으로는 임시 공개키 · 봉인된 48B · 서명만 나갑니다.

### Q2. K_author 는 매 메시지마다 배급되나요?

**아니오**. 세션당 1회 (Bob 이 채팅방 열 때). 이후 Bob 앱 RAM 캐시에서 재사용. AES-GCM 연산은 매 메시지 · 캐시된 32B 로 실행하므로 무료 수준.

### Q3. root_key 는 저장되나요? 저장되면 유출 시 위험하지 않나요?

**저장됩니다** (sessions.db 안). 하지만:
- 파일은 K_seal 로 잠긴 SQLCipher · 모듈 없으면 못 엶
- 이전 root_key 값은 DH ratchet 시 zeroize · 항상 현재 값만 존재
- 과거 값을 되돌리는 수학적 함수 없음 (HKDF 일방향) → Forward Secrecy

### Q4. identity_priv 유출되면 과거 메시지 다 뚫리나요?

**아니오**. X3DH 는 4개 DH 결과가 필요한데 · 그 중 Alice EK_priv 는 계산 직후 파괴됨. identity_priv 만으로는 EK_priv 없이 X3DH 재구성 불가. 게다가 Signal 은 매 왕복마다 root_key 자체를 갱신하므로 · 과거 상태 자체가 수학적으로 재구성 불가.

### Q5. 왜 Signal identity_priv 는 BINU 모듈이 아니라 폰 OS 에 있나요? 모듈엔 키가 없나요?

**역할 분리** — 키는 양쪽에 하나씩 있고 역할이 다릅니다:
- OS 보안 칩 · **폰 identity** (Signal) = "이 사람이 그 사람이 맞다" (계정의 평생 신원 · X3DH · Sealed Sender)
- BINU 모듈 · **모듈 identity** = "이 하드웨어가 그 하드웨어가 맞고 지금 살아 있다" (BLE Mutual Auth 서명 · K_author 배급 서명 · 생존 증명 서명)

Signal 계정 신원을 모듈에 넣으면 · 모듈 분실 = 계정 소멸이라 UX 파괴. 반대로 모듈 신원을 폰에 넣으면 · 폰만 압수해도 모듈 행세가 가능. 그래서 **두 개의 독립된 신뢰 루트**를 둡니다 (defense-in-depth). 모듈을 잃어버리면 모듈 identity 와 그 안의 K_author 는 같이 사라지고 — 이게 의도입니다 — 계정은 그대로입니다.

펌웨어 Char 4 (`ECDSA_SIGN 0x36` · 모듈 identity 로 임의 메시지 서명) 와 Char 5 (`X3DH_DH_ECDH 0x37`) 는 "Signal 신원 연산을 모듈로 오프로드" 하는 옵션으로 **구현돼 있지만 앱 플로우에서 호출자가 없습니다** (휴면). Signal 서명은 폰 identity 가 합니다 (`native-identity.ts`).

### Q6. 서버는 어떤 것을 보나요? 어떤 것을 못 보나요?

**서버가 보는 것**: ct_double (이중 봉인 상태), E_A_pub, E_R_pub, wrapped (K_author
봉인 상태), Ed25519 서명, nonce, timestamp, 발신자 · 수신자 ID

**서버가 못 보는 것**: 평문 메시지, message_key, K_author, K_seal, session_key,
모든 개인키

> **⚠️ 작성자 ID 는 봉투 안에도 평문으로 있습니다.** `ct_double` wire 는
> `version(1B) || authorId_len(1B) || authorId || nonce(12B) || ct_and_tag` 형식이고
> `authorId` 는 UTF-8 평문입니다 (받는 쪽이 **어느 K_author 로 열지 고르는** 라우팅
> 정보라 봉인 밖에 있어야 합니다 · GCM AAD 로 위조는 막습니다).
>
> 즉 서버는 라우팅 헤더뿐 아니라 봉투 자체에서도 작성자를 압니다. Sealed Sender
> (Phase 8) 가 덮어야 할 자리이고 **아직 배선 전입니다** — 모듈은 있으나 전송
> 경로에 붙지 않았습니다.

### 서버에 실제로 남는 것 (네 채팅 유형 공통)

| 항목 | 수명 |
|------|------|
| `normal_message_queue` · **암호문 봉투만** | 상대가 ACK 하면 즉시 삭제 · 미수신 시 48h TTL |
| `peer_kauthor_meta` · 관계 + "내 메시지 잠금" 설정 | 관계 유지 동안 (**키 값 없음**) |
| `groups` · 방 이름 · 멤버가 **봉인된 blob** | 방 존속 동안 (서버는 못 엶) |
| `room_members` · fan-out 대상 사용자명 | 방 존속 동안 |
| 읽음 커서 · 푸시 토큰 · 친구 관계 · 프로필 | 일반 서비스 데이터 |

네 유형(일반 1:1 · 일반 그룹 · 비밀 1:1 · 비밀 그룹)이 **같은 큐 경로**를 씁니다.
`chat_logs` 테이블은 시스템 이벤트(입장 · 퇴장 · 방 이름 변경)만 쓰고 대화 본문은
쓰지 않습니다.

정확한 표현은 "서버에 아무것도 안 남는다" 가 아니라 **"서버가 열 수 있는 것이
아무것도 없다"** 입니다.

### Q7. K_seal 이 유출되면?

- **모듈 자체를 훔쳐야** 함 · 원격 유출 불가 (모듈은 BLE 로 K_seal 을 배급만 하고 원본 보유 · 배급은 Session AEAD 안)
- 모듈 SWD 로 NVS 를 통째로 뽑을 수 있음 · **APPROTECT 는 아직 꺼져 있음** (`prj.conf` 에 관련 설정 없음 · `liveness_ping.c` `check_tamper()` 도 no-op stub) · Phase 3 하드닝 과제. 뽑히면 K_seal 뿐 아니라 모듈 identity_priv · 모든 K_author · GKEK 가 같이 나감 (§7 표)
- K_seal 만 유출되면 그 사람 SQLCipher 는 열리지만 · 개별 메시지는 각 작성자 K_author 로 여전히 봉인 (F5-recipient 방어 유지)
- 펌웨어는 인증 전 `GET_K_SEAL` 을 거부하지 않음 (§5 주의) — 역시 "모듈을 손에 쥔 사람" 전제

### Q8. 그룹 채팅은 어떻게 다른가요?

- **정상 그룹**: Master Key 배포 · Signal Sender Keys 사용
- **비밀 그룹**: 위에 **GKEK** (Group Key Encryption Key · 방장 모듈이 `MINT_GKEK 0x50` 으로 mint · 모든 멤버 모듈에 배급) 추가 · 각 작성자의 그룹 K_author 는 GKEK 으로 봉인해서 (`SEAL_KAUTHOR_UNDER_GKEK 0x56` · AES-GCM · TRNG nonce 12B · AAD 없음 · 60B) 서버에 올려 두고 멤버가 `UNWRAP 0x57` 로 풂.

**GKEK 배급은 1:1 K_author 배급과 같지 않습니다** (`group_kauthor.c` `WRAP_GKEK_FOR_PEER 0x51` / `INSTALL_GKEK 0x52`):

```
방장 모듈: eph = X25519.generate()
          shared = X25519(eph_priv, 멤버 모듈 X25519_pub)     ← 멤버 모듈 Ed25519 identity_pub 을
                                                              birational 변환한 **장기** 키
          key = HKDF-SHA256(shared, salt=zero32, info="P2E_GKEK_WRAP_v1")
          wrap = eph_pub(32) ‖ nonce(12 TRNG) ‖ AES-GCM(key, GKEK)(48)   = 92B
서버 relay · POST /groups/{gid}/gkek_wrap → WSS group_gkek_wrap_offered
멤버 모듈: X25519 scalar = clamp(SHA-512(identity_priv seed)[0..32]) 로 대칭 계산 → GKEK 설치
```

| | 1:1 K_author 배급 (기능 B) | GKEK 배급 |
|---|---|---|
| 수신 측 키 | 임시 X25519 (INIT 때 생성 · 쓰고 파괴) | **장기** (모듈 identity 에서 파생) |
| Forward Secrecy | 있음 | **없음** — 멤버 모듈 identity_priv 가 나중에 유출되면 과거 GKEK wrap 을 다 풀 수 있음 |
| 발신 측 서명 | Ed25519 (모듈 identity) | **없음** — wrap 자체에 인증 정보 없음 · "누가 보냈나" 는 서버 relay 경로와 그룹 멤버십에 의존 |
| 재설치 | — | 같은 gid 에 다시 오면 **덮어씀** (rotate/re-issue 용도) |

이 차이는 설계 결정(2026-08-03 · Option 2) 이지 버그는 아니지만, "K_author 배급 프로토콜의 그룹 버전" 이라고만 말하면 FS 와 서명이 있는 것처럼 들리므로 발표 때 주의. 세부는 `docs/PHASE2E_GROUP_KAUTHOR.md` 참고.

### Q9. 사진이나 동영상도 텍스트와 같은 보안 등급인가요?

네. **미디어를 여는 열쇠 (media_key · file_key) 가 메시지 본문 안에 실려서, 본문과 똑같이 Signal + K_author + SQLCipher 로 봉인** 되기 때문입니다. 서버와 CDN 은 열쇠 없는 암호문 덩어리와 그 크기만 봅니다 (파일 종류조차 안 보냅니다).

크기에 따라 경로가 둘로 나뉘지만 (소용량은 바이트를 직접 봉인 · 대용량은 blob 을 따로 두고 그 열쇠만 봉투 안에), 뚫으려면 필요한 열쇠가 같아서 실효 등급이 같습니다. 자세한 구조는 § 5 "미디어도 같은 규율" 참고.

한 가지 솔직한 차이: **대용량 영상은 재생하려면 복호된 평문이 잠시 디스크에 있어야** 합니다 (플레이어가 파일 경로를 요구). 뷰어를 닫으면 즉시 지우고 앱 시작 시 잔존분을 쓸어내지만, 재생 중 그 순간은 존재합니다. 이건 Signal 을 포함한 모든 메신저가 동영상 재생에서 감수하는 트레이드오프입니다. 반대로 **열어보지 않은** 미디어에 대해서는 BINU 가 Signal 보다 강합니다 — Signal 은 폰 잠금이 뚫리면 다 열리지만, BINU 는 폰 + 모듈 + (상대 메시지면) 그 작성자의 K_author 까지 필요합니다.

### Q10. 모듈 하나가 방을 몇 개까지 감당하나요?

`firmware_optb/include/nvs_helpers.h`:

```c
#define BINU_OB_MAX_PEERS   256   // 비밀 1:1 상대
#define BINU_OB_MAX_GROUPS  256   // 비밀 그룹
```

두 축이 독립이라 **비밀 1:1 256 + 비밀 그룹 256 = 512 방**을 동시에 들고 있습니다.
**일반채팅은 모듈 슬롯을 쓰지 않아 제한이 없습니다** (K_author 층이 없음).

한계는 인덱스 blob 이 스택에 올라가야 해서입니다 — `256 × (32+2+2) + 4 = 9,220 B`
(BLE RX 스택 12KB · 워크큐 24KB 안). 더 늘리려면 페이지드 인덱스로 바꿔야 하고
Phase 3 과제입니다.

**미구현** · 슬롯이 다 차면 지금은 실패(`NVS_FULL 0x05`)만 반환합니다. 사용자 안내
UX 도, 오래된 슬롯 자동 회수도 없습니다. NVS 물리 용량을 512슬롯으로 채워 본 실측도
없습니다.

**슬롯 회수 규칙 — 두 축이 다릅니다**

- **1:1 peer 축** · `DESTROY_KAUTHOR 0x32` 가 K_author 를 zeroize 한 뒤 인덱스에서
  빼고, 다음 MINT 는 **사용 중 slot_id 비트맵의 최소 빈 자리**를 재사용합니다
  (`k_author.c allocate_peer_slot`). 그래서 256 은 *동시* 상한입니다.
- **그룹 축** · `DESTROY_GKEK 0x53` / `DESTROY_GROUP_KAUTHOR 0x55` 는 키만 zeroize 하고
  **인덱스 슬롯은 남깁니다** (Phase 3 compaction 예정 · `group_kauthor.c` 헤더). 따라서
  256 은 그 모듈이 *평생* 참여할 수 있는 비밀 그룹 수입니다. 같은 gid 가 다시 오면
  기존 슬롯을 재사용하므로 "나갔다 다시 들어옴" 은 슬롯을 더 먹지 않습니다.

> **⚠️ 2026-08-10 치명 버그 이력 (`e2a10ac`)** · peer 축의 옛 할당 코드는 `slot_id =
> entry_count` 였는데, DESTROY 가 마지막 entry 를 빈 자리로 당기면서 그 entry 의 slot_id
> 를 그대로 들고 와 배열 위치와 slot_id 가 어긋났습니다. 삭제 한 번 뒤 MINT 하면
> **서로 다른 두 상대가 같은 NVS 키(= 같은 K_author)** 를 받았고 — 에러도 안 났습니다
> (B 가 A 의 "C 에게 쓴 메시지" 를 열 수 있는 키 분리 붕괴). 비트맵 할당으로 고쳤고
> 같이 zeroize 실패 은폐도 제거했습니다 (이제 zeroize 성공을 확인한 뒤에만 슬롯을 풉니다).
> **이 수정 이전에 플래시된 모듈은 재플래시 필요** — 이미 충돌한 두 관계는 수정으로
> 치유되지 않고 DESTROY 후 재-MINT 하거나 NVS 를 밀어야 합니다. 펌웨어에 단위 테스트
> 인프라가 없어 회귀는 실기기 수동 확인: `MINT(A) MINT(B) MINT(C) → DESTROY(A) → MINT(D)`
> 뒤 `GET(D) ≠ GET(C)` 이어야 합니다.

인덱스는 NVS 섹터(4096B) 한계 때문에 통짜 blob 이 아니라 entry 별로 분해 저장합니다
(`0x0200+i` / `0x0300+i` · entries 먼저 · count 마지막 → 전원 차단 시 고아 entry 는
count 뒤라 안 보임 · crash-safe).

### Q11. 전 세계에서 그룹을 몇 개까지 만들 수 있나요?

Group ID 는 **256비트**입니다.

```
sg_ + hex 64자
identifier = HKDF-SHA256(master_key(32B CSPRNG), salt=zero32, info=..., 32B)
```

- 총 공간 `2^256 ≈ 1.16 × 10^77`
- **서버가 발급하지 않고 각 클라이언트가 독립 생성** (Phase A · 서버 `_gen_room_id` 폐기)
- 충돌은 생일 문제로 `2^128` (≈3.4 × 10^38) 개를 만들어야 50% — 사실상 0

서버가 ID 를 발급하지 않는 것이 Signal 정합의 핵심입니다. 발급자가 없어야 서버가
그룹을 열거할 수 없습니다.

---

## 부록 A · 사용된 암호 알고리즘 요약

| 알고리즘 | 용도 | 어디서 |
|----------|------|--------|
| **Ed25519** | 디지털 서명 · 신원 증명 | **폰**: Signal identity · signed_prekey · Sealed Sender · Sender Key — **모듈**: BLE Mutual Auth · K_author 배급 MITM 방어 · 생존 증명 |
| **X25519** (Curve25519 ECDH) | 키 합의 | X3DH · Double Ratchet · BLE session_key · K_author 배급 세션 키 · GKEK wrap (모듈 Ed25519 → X25519 birational) |
| **HKDF-SHA256** | 키 파생 · 도메인 분리 | X3DH SK · root/chain/message key · K_seal vault key (`binu-secret-{domain}-v1`) · BLE session (`binu_ob_session_v1`) · K_author 배급 (`binu_ob_kauthor_peer_v2___`+NUL+nonce) · GKEK wrap (`P2E_GKEK_WRAP_v1`) |
| **AES-256-GCM** | 대칭 봉인 (AEAD) | Signal 메시지 · K_author 이중 봉인 · SQLCipher · K_author 배급 wrapped · BLE Session AEAD · GKEK wrap · K_author-under-GKEK |
| **SHA-256** | 해시 | HKDF · Ed25519 내부 · TOFU fingerprint · peer_id_hash / group_id_hash (모듈엔 user_id 평문 대신 해시만 감) |
| **SHA-512** | Ed25519 seed → X25519 scalar | 모듈 GKEK 설치 (RFC 7748 clamp) |

**라이브러리** · 앱: @noble/curves + @noble/hashes + @noble/ciphers (MIT · 순수 TypeScript) · 모듈: mbedTLS PSA Crypto (nRF Connect SDK · CryptoCell 310 백엔드 · TRNG 포함)

---

## 부록 B · 관련 문서

- `PROTOCOL_SPEC.md` · Signal 프로토콜 상세 사양
- `PHASE2_KAUTHOR_PROTOCOL.md` · K_author 프로토콜 상세
- `PHASE2E_GROUP_KAUTHOR.md` · 비밀 그룹 GKEK 설계
- `PHASE2_BLE_WIRE_SPEC.md` · BLE Char 계약
- `PHASE2_NVS_SCHEMA.md` · 모듈 NVS 슬롯 정의
- `PHASE2_GOLDEN_VECTORS.md` · 크립토 골든 벡터
- `GROUP_ID_SIGNAL_PARITY.md` · Group ID 256bit 설계
- `SECRET_GROUP_CHAT_ARCHITECTURE.md` · 비밀 그룹 아키텍처
- `BINU_TEAM_OVERVIEW.md` · 팀 개요

**코드 정본** (문서와 코드가 다르면 코드가 이긴다 — 그 다음 이 문서를 고친다):
- `firmware_optb/include/opcodes.h` · `ble_uuids.h` · `nvs_helpers.h` — 옵코드 · Char · NVS 키
- `firmware_optb/src/k_author.c` — 기능 B 전체 · HKDF 43B 계약 · 슬롯 비트맵
- `firmware_optb/src/group_kauthor.c` — GKEK · 그룹 K_author
- `firmware_optb/src/mutual_auth.c` · `session_aead.c` · `ble_control_service.c` — BLE 세션
- `firmware_optb/src/liveness_ping.c` · `hall_sensor.c` — 생존 증명 · 자석 시퀀스
- `app-rn/src/features/module/option-b/` — 앱 측 짝 (`real-secret-module-client.ts` · `kauthor-wire-format.ts` · `kauthor-relay-dispatcher.ts` · `author-alive-tracker.ts` · `module-identity-api.ts`)
- `server/binu_server/api/routers/normal_e2ee/module_identity.py` — 모듈 pub 등록/조회

---

## 부록 C · 모듈 BLE 계약 한눈에 (`firmware_optb`)

서비스 UUID `a1b2c3d4-5e6f-7890-1234-567890abcdef` (`ble_uuids.h` · placeholder · 팀 확정 전) ·
MTU 247 · 요청 `[VER=0x01][OP][LEN u16 LE][payload]` · 응답 `[VER][OP][STATUS][LEN u8][payload]`

| Char | UUID 끝 | 용도 | 옵코드 | Session AEAD | 앱 사용 |
|------|---------|------|--------|--------------|---------|
| 1 | `…0001…` | Mutual Auth | `0x10 INIT` `0x11 VERIFY` | 평문 (세션 만드는 중) | ✅ |
| 2 | `…0002…` | K_seal | `0x20 GET_K_SEAL` | ✅ (세션 활성 시) | ✅ |
| 3 | `…0003…` | K_author · 그룹 | `0x30-0x33` 로컬 · `0x40-0x42` 배급 · `0x50-0x58` 그룹 | ✅ | ✅ |
| 4 | `…0004…` | 모듈 identity 서명 | `0x36 ECDSA_SIGN` | ✅ | ❌ 휴면 |
| 5 | `…0005…` | X3DH ECDH 오프로드 | `0x37` (key_id IK 만) | ✅ | ❌ 휴면 |
| 6 | `…0006…` | Notify 전용 | `0x60 PING` 800ms 평문 5B · `0x61 DETACH_IMMINENT` AEAD 30B · `0x62 ATTEST` 30s 서명 72B payload (76B wire) | 혼합 (길이로 구분) | ✅ |

무거운 op (MINT 계열 · TRNG + NVS erase) 는 BLE RX 스레드가 아니라 워크큐에서 돌고
응답은 완료 시점에 notify 로 옵니다 (`resp_len=0` 비동기 신호). 동시 MINT 는 앱이 직렬화.

---

## 한 문장 아키텍처

> **BINU 는 Signal 프로토콜을 그대로 쓴 위에 · 하드웨어 모듈이 발행한 K_author 로 메시지를 한 번 더 봉인하고 · 그 K_author 자체는 세션마다 새 임시 X25519 키로 안전하게 배급 (Forward Secrecy · 모듈 자체 Ed25519 신원으로 서명) · 저장은 별도 하드웨어 모듈의 K_seal 로 잠긴 SQLCipher 파일에 · 자석 스위치와 30초 서명 생존 증명으로 작성자가 실시간 통제.**
