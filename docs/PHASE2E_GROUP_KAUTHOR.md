# Phase 2-E · 비밀 그룹 K_author 프로토콜 (draft v1)

> **문서 상태**: draft v1 · 2026-08-03
> **스코프**: 비밀 그룹 채팅 · K_author 이중 봉인 · F5-recipient 방어
> **의존**: Phase 1 Option B (K_seal + 모듈 격리) · P2-B (봉인 GroupState · master key) · P2-CD (1:1 K_author peer 축)
> **관련 문서**:
> - `PHASE2_KAUTHOR_PROTOCOL.md` · 1:1 K_author 프로토콜 원본
> - `PHASE2_BLE_WIRE_SPEC.md` · BLE Char 계약
> - `DEVELOPMENT_PLAN_2026-08-02.md` · Phase 마스터 계획 line 167-190
> - `DEVELOPMENT_PLAN_TIER123_2026-08-03.md` · Tier 2 P2-E 실행 계획
> - `SECRET_GROUP_CHAT_ARCHITECTURE.md` · legacy MLS-lite (GKEK+K_S) · **P2-E 로 폐기**

---

## 목차

1. [동기 · 위협 · F5-recipient 그룹](#1-동기)
2. [설계 개요](#2-설계-개요)
3. [키 자산 매트릭스](#3-키-자산-매트릭스)
4. [프로토콜 상세](#4-프로토콜-상세)
5. [BLE opcodes](#5-ble-opcodes)
6. [NVS 스키마](#6-nvs-스키마)
7. [서버 API](#7-서버-api)
8. [앱 아키텍처](#8-앱-아키텍처)
9. [Legacy 폐기 범위](#9-legacy-폐기-범위)
10. [잔여 리스크](#10-잔여-리스크)
11. [구현 체크리스트](#11-구현-체크리스트)
12. [Golden Vector 요구](#12-golden-vector-요구)

---

## 1. 동기

### 1.1 방어 대상

> **F5-recipient · 그룹 확장**: 국가기관이 그룹 참여자 중 한 명 (Charlie) 의 폰 + 모듈을 동시 압수 · 자석 뗀 상태 → 그 참여자가 알던 그룹 K_author 전량 노출 → 그룹 전체 과거 메시지 평문 노출.

Signal Protocol Sender Keys 는 Forward Secrecy 를 제공하지만 · 이미 복호된 평문에는 무관. 그룹 K_author 이중 봉인만이 · **참여자 폰 압수 → 발신자 K_author 노출 → 발신자 메시지 평문 노출** 확산 사슬을 절단.

### 1.2 방어 가능한 시나리오

- Alice module 뗌 → 참여자 (Bob/Charlie/Dave) RAM 에서 · Alice K_author 즉시 삭제 → **Alice 과거 메시지 · 아무도 못 읽음**
- 참여자 폰만 압수 · 자석 뗀 상태 → **module NVS 접근 불가** · GKEK · K_author 다 안전
- 신규 참여자 (Dave) 초대 · Alice module 붙어있을 때 · Dave 가입 후 · Dave 는 Alice 과거 메시지 못 봄 (Signal Sender Keys 표준 · epoch rotate)

### 1.3 방어 못하는 시나리오

- Alice module + Alice 폰 동시 압수 · 자석 붙은 순간 (F5-self · Option B 다룸 · 사용자 자기 책임)
- Charlie module + Charlie 폰 동시 압수 · 자석 붙은 순간 → Charlie module NVS 의 GKEK 노출 → **그 시점의 서버 저장 K_author wrap 전량 풀림** · 그룹 전원 K_author 노출
- 참여자 화면 촬영 · 앱 조작 (본질적 한계)

---

## 2. 설계 개요

### 2.1 핵심 아이디어

**작성자가 통제하는 K_author 를 GKEK 로 봉인해서 서버에 저장 · GKEK 는 참여자 module NVS 에만.**

- 그룹당 하나의 GKEK · 그룹 생성 시 방장 module 이 생성 · 각 참여자 module 에 X25519 로 개별 배포 (module NVS 저장)
- 각 발신자별 K_author · 자기 module NVS 에 저장 (per-group 축)
- Alice K_author 를 GKEK 로 wrap · 서버 저장 · 참여자는 자기 module 로 GKEK 로드 · unwrap → RAM 캐시
- Alice module 뗌 → revoke 브로드캐스트 → 서버 wrap 삭제 + 참여자 RAM wipe
- 메시지 자체는 Signal Sender Keys (SKDM · 정상 그룹 동일) 로 크립토 · P2-B unified groups + P2-A SKDM 재사용

### 2.2 GKEK 위치 결정 · Module NVS

**결정**: GKEK 는 module NVS 에만 저장 · SecureStore · 서버 · 앱 저장 금지.

**이유**:
- SecureStore 는 Android hardware-backed 이지만 · unlocked 상태 폰 압수 시 leak 가능성
- Module NVS 는 K_seal (module 자체 부팅 시 생성) 로만 접근 가능 · 자석 뗀 상태에서 접근 불가
- Option B 원칙 (module 없으면 완전 잠금) 과 일관 · 그룹 조회도 module 필요

**대가 · UX 트레이드오프**:
- 자석 뗀 상태에서 · 그룹 이름 · 멤버 · 최신 상태 조회 불가 · P2-B encrypted_state blob 복호도 GKEK 필요
- 부팅 후 첫 module 연결 완료 후 · 그룹 리스트 최초 렌더
- 이는 Option B 의 일관된 규율 · 정상 그룹은 SecureStore 로 계속 · 비밀 그룹만 module NVS 로 격상

### 2.3 K_author 는 per-group 축

**결정**: K_author 는 `(group_id)` 축 · peer 축 아님.

**이유**:
- 그룹의 모든 참여자에게 동일한 K_author 로 봉인 (GKEK 로 배포)
- 1:1 (P2-CD) 의 peer 축과 다름 · 1:1 은 두 사람만 · peer 로 대칭성 확보 · 그룹은 다자간 · group 축이 자연
- Alice 는 자기 module 에 · 각 그룹마다 · K_author_A_for_group_X 저장

### 2.4 legacy 완전 폐기

**결정**: 현 legacy 비밀 그룹 (secret_group_rooms + GKEK+K_S wire + secret_group_conversations.py 라우터) · **완전 폐기**.

**이유**:
- Legacy 는 Phase 1 원본 · MLS-lite · K_author 개념 없음 · F5 방어 없음
- P2-B unified groups + P2-A SKDM 재사용 시 · 정상 그룹 코드 path 하나로 통합 · 유지보수 단순
- Legacy 유지 시 · 두 코드 path · 마이그레이션 복잡 · 개발 데이터 리셋 자유이므로 폐기 결정

---

## 3. 키 자산 매트릭스

| 자산 | 위치 | 크기 | 생성 시점 | 폐기 트리거 |
|---|---|---|---|---|
| **GKEK** (그룹 마스터 키) | 각 참여자 module NVS | 32B | 방장 module (그룹 생성 시) | 방 폭파 · 방 나가기 |
| **K_author_A_for_group_X** | Alice module NVS | 32B | Alice module (mint 요청) | Alice 방 나가기 · Alice 모듈 wipe |
| **K_author_A wrap** (서버 저장) | 서버 · opaque blob | ~48B (nonce+ct+tag) | Alice 앱이 GKEK 로 봉인 후 PUT | Alice module 뗌 (revoke) · 방 폭파 |
| **K_author_A RAM 캐시** (참여자) | Bob/Charlie/Dave 앱 RAM | 32B | 서버 fetch → module GKEK 로 unwrap | Alice module 뗌 (revoke broadcast) · 앱 종료 · 30s BG flush |
| **Signal Sender Keys** (K_S) | 각 참여자 앱 (Signal Store) | Signal 표준 | SKDM Signal 프로토콜 | Signal epoch rotate |
| **encrypted_state blob** (P2-B) | 서버 · opaque | ~1KB | 방장 앱 (GKEK 로 봉인) | 방 폭파 · state 업데이트 |

**핵심 · module NVS 에 있는 것 · 자석 뗀 순간 접근 불가**:
- GKEK (per group)
- K_author (per author · per group)

---

## 4. 프로토콜 상세

### 4.1 그룹 생성 (방장)

1. 방장 앱 · P2-B lifecycle 시작 · owner keypair 생성 (SecureStore)
2. 방장 app → 방장 module: `MINT_GKEK(group_id)` · module 이 32B random 생성 · NVS 저장 · 반환 없음 (module 안 나감)
3. 방장 app → 방장 module: `MINT_GROUP_KAUTHOR(group_id)` · module 이 32B random 생성 · NVS 저장 · 반환 없음
4. 방장 app · P2-B `groups/create` POST · pinned_owner_pub_key + encrypted_state (자기 GKEK 로 봉인)
5. 방장 app · GKEK 를 각 초대자 module 에 배포 (§4.2)
6. 방장 app · 자기 K_author_owner 를 GKEK 로 wrap 후 서버 PUT (§4.3)

### 4.2 GKEK 배포 (신규 참여자 initialize)

**전제**: Alice (방장 또는 K_author 소유자) module 붙어있음 · 새 참여자 Dave 초대.

1. Alice app · Dave 의 module ECIES pubkey 조회 (`GET /users/{dave}/device_key`)
2. Alice app → Alice module: `WRAP_GKEK_FOR_PEER(group_id, dave_pubkey)` · module 이 자기 GKEK 로드 · X25519 ephemeral + HKDF + AES-GCM · Dave 만 풀 수 있는 봉인 반환
3. Alice app · 서버 relay 요청 · `POST /groups/{group_id}/gkek_wrap` body: `{recipient: dave, wrapped_gkek: <blob>}`
4. 서버 · Dave 에게 WS push `group_gkek_wrap_offered(group_id, wrapped_gkek)`
5. Dave app · wrapped_gkek 수신 · Dave module → `INSTALL_GKEK(group_id, wrapped_gkek)` · module 이 X25519 unwrap · NVS 저장
6. Dave module 이 응답: ack (no key 반환) · Dave 는 이제 그룹 참여자

### 4.3 K_author 발급 · 서버 저장

**전제**: Alice module 붙어있음 · 그룹 참여자.

1. Alice app · 그룹 진입 · K_author 필요 감지 · Alice module 에 K_author 발급 요청
2. Alice app → Alice module: `MINT_GROUP_KAUTHOR(group_id)` · 없으면 32B random 생성 · NVS 저장 · 있으면 기존 재사용
3. Alice app → Alice module: `SEAL_KAUTHOR_UNDER_GKEK(group_id)` · module 이 K_author 를 GKEK (같은 group_id) 로 AES-GCM 봉인 · nonce + ciphertext + tag 반환
4. Alice app · 서버 PUT · `PUT /groups/{group_id}/author_key` body: `{author: alice, wrap: <blob>, signature: <ed25519 identity sig>}`
5. 서버 · signature 검증 (Alice identity key) · 저장 · 다른 참여자에게 WS push `group_kauthor_offered(group_id, author=alice, wrap=<blob>)`

### 4.4 K_author 획득 (참여자)

**전제**: Bob module 붙어있음 · 그룹 참여자.

1. Bob app · WS push 수신 or 최초 그룹 진입 시 `GET /groups/{group_id}/author_keys` 로 목록 fetch
2. Bob app · 각 wrap 에 대해 · Bob module → `UNWRAP_KAUTHOR_UNDER_GKEK(group_id, wrap)` · module 이 자기 GKEK 로 AES-GCM 언봉 · K_author 32B 반환
3. Bob app · RAM 캐시 · `Map<group_id, Map<author, K_author>>` (zustand 비영속)

### 4.5 메시지 발송 (Alice)

1. Alice app · handleSend text · Signal Sender Keys 사용 · SKDM 이미 배포됨 (P2-A · 정상 그룹과 동일)
2. Alice app · plaintext 봉인 (Signal Sender Keys) · 서버 fan-out
3. Alice app · 로컬 SQLCipher 저장 시 · plaintext 를 · **자기 K_author 로 AES-GCM 봉인 후 저장** · plaintext 즉시 zeroize

### 4.6 메시지 수신 (Bob)

1. Bob app · WS delivery frame 수신
2. Bob app · Signal Sender Keys 로 언봉 → plaintext
3. Bob app · Alice K_author RAM 캐시 조회 → 있으면 · plaintext 를 Alice K_author 로 AES-GCM 재봉인 후 SQLCipher 저장 · plaintext zeroize
4. 없으면 · § 4.4 로 K_author fetch 시도 · timeout 시 locked 표시

### 4.7 Alice module 뗌 → revoke

1. Alice module Hall 센서 · DETACH_IMMINENT notify
2. Alice app · WS 로 `POST /groups/{group_id}/author_key/revoke` (또는 자동 broadcast)
3. 서버 · Alice K_author wrap 삭제 · 다른 참여자에게 `group_kauthor_revoked(group_id, author=alice)` broadcast
4. Bob/Charlie/Dave app · RAM 에서 Alice K_author 즉시 삭제
5. 이후 · Alice 의 과거 메시지는 SQLCipher 에서 Alice K_author 로 봉인되어 있으므로 · **아무도 못 읽음** (RAM wipe 됨)
6. 30s BG 폴백 · AppState listener · flushAll

### 4.8 Alice 재부착 → K_author 복구

1. Alice module Hall 센서 · attach
2. Alice app · § 4.3 SEAL_KAUTHOR_UNDER_GKEK + PUT 반복 · 서버 저장
3. 참여자 · `group_kauthor_offered` 수신 · § 4.4 반복 · RAM 캐시 · 과거 메시지 다시 읽힘 (SQLCipher K_author 복호 가능)

### 4.9 신규 참여자 초대 (Dave 가입 · Alice 과거 메시지 못 봄)

1. 방장 · Dave 초대 · § 4.2 로 Dave module 에 GKEK 배포
2. 방장 · P2-B state update · Dave 를 멤버 리스트에 추가 · new_epoch (Signal SKDM epoch rotate)
3. Dave · new_epoch 부터 Signal Sender Keys 초기화 · 이전 epoch 메시지는 Sender Keys 없어서 못 봄
4. **핵심** · Dave 는 · GKEK 는 있지만 · 이전 epoch Signal Sender Keys 없음 → 서버 저장된 이전 메시지 봉투 (Sender Keys 봉인) 못 품 → 과거 메시지 못 봄
5. K_author wrap 서버 저장은 fetch 가능 · unwrap 도 가능 · 하지만 · SQLCipher 는 각자 로컬이므로 Dave 는 자기 로컬만 봄 · 과거 봉투는 Sender Keys 없어서 못 봄

---

## 5. BLE opcodes

기존 1:1 K_author opcodes (0x30-0x41) 재사용 안 함 · group 축이라 · 신설 (0x50-0x57 대역).

**Step 4 (2026-08-04) 확정 사양** · firmware `firmware_optb/src/group_kauthor.c` 실장 기준:

| Opcode | 이름 | 방향 | Payload (req) | Payload (resp) |
|---|---|---|---|---|
| 0x50 | MINT_GKEK | app → module | group_id_hash (32B) | ack (async) |
| 0x51 | WRAP_GKEK_FOR_PEER | app → module | group_id_hash (32B) + peer_x25519_pub (32B) = 64B | eph_x25519_pub (32B) + nonce (12B) + ct (32B) + tag (16B) = 92B |
| 0x52 | INSTALL_GKEK | app → module | group_id_hash (32B) + wrap (92B) = 124B | ack |
| 0x53 | DESTROY_GKEK | app → module | group_id_hash (32B) | ack |
| 0x54 | MINT_GROUP_KAUTHOR | app → module | group_id_hash (32B) | ack (async) |
| 0x55 | DESTROY_GROUP_KAUTHOR | app → module | group_id_hash (32B) | ack |
| 0x56 | SEAL_KAUTHOR_UNDER_GKEK | app → module | group_id_hash (32B) | wrap (12B nonce + 32B ct + 16B tag = 60B) |
| 0x57 | UNWRAP_KAUTHOR_UNDER_GKEK | app → module | group_id_hash (32B) + wrap (60B) = 92B | k_author (32B) |

group_id_hash · **SHA-256(group_id_string) 32B 고정** · zero-knowledge 규율.

Chunking · MTU 247 · 헤더 4B · session AEAD tag 16B · 여유 227B · 모든 opcode 단일 프레임 안전.

**Peer 공개키 형식** (2026-08-03 결정 · Option 2):
- peer_x25519_pub 은 **32B X25519 pub** · SEC1 65B 아님
- 앱 층 이 · peer Ed25519 identity_pub (32B) 를 · X25519 pub (32B) 로 birational 변환 · 서버에 device_x25519_pub 필드로 사전 등록 · Alice 앱이 fetch 후 module 에 전달
- module 은 32B X25519 을 직접 사용 · birational 은 앱/서버 사이드에서 처리
- INSTALL 시 자기 X25519 private scalar 는 · module 이 자기 identity_priv seed (32B Ed25519) 로부터 · SHA-512 + RFC 7748 clamp 로 파생 · NVS 별도 저장 아님

**HKDF · GKEK 배포 파생 규약** (2026-08-03 결정):
- IKM · X25519 ECDH shared secret (32B)
- salt · 32B all-zero
- info · ASCII `"P2E_GKEK_WRAP_v1"` (16B · v1 tag · rotation 시 v2 신규)
- OKM · 32B session_key (AES-256-GCM 키)

**AES-GCM · 규약** (WRAP/INSTALL_GKEK · SEAL/UNWRAP_KAUTHOR 공통):
- 알고리즘 · AES-256-GCM
- 키 · 32B (session_key · GKEK · K_author 별로 다름)
- nonce · 12B · TRNG · 매 호출 새로 (module 이 생성)
- AAD · 없음 (empty · `new Uint8Array(0)`)
- tag · 16B

**보안 규율**:
- GKEK · K_author · **module 밖으로 raw bytes 나감 금지** · unwrap 결과 K_author 는 app RAM 캐시 (참여자 폰만 · 이건 어쩔 수 없음 · SQLCipher 재봉인용)
- SEAL_KAUTHOR_UNDER_GKEK 결과 (wrap) 는 서버 저장 · GKEK 없이는 못 품
- WRAP_GKEK_FOR_PEER 결과 는 peer 만 unwrap 가능 · 서버에 저장 안 함 (relay only)
- Ed25519 identity 회전 시 X25519 pub 도 재계산 · GKEK 재배급 필요 · Signal Safety Number 변경 흐름에 자연 편입

---

## 6. NVS 스키마

기존 (P2-CD Step 7) 스키마에 · 그룹 슬롯 추가.

```c
// firmware_optb/include/nvs_helpers.h (실제 구현 위치 · 설계 당시 가칭은 nvs_layout.h 였다)

#define NVS_KEY_GKEK_PREFIX          0x5000  // + group_id_hash % 0x0FFF
#define NVS_KEY_GROUP_KAUTHOR_PREFIX 0x6000  // + group_id_hash % 0x0FFF

// group_id_hash · SHA-256(group_id_string)[0..3] 을 uint16_t 로 fold
// collision · 극히 낮음 (참여 그룹 수 <100) · fold 후 32B key 자체는 별도 저장하여 lookup 검증

struct NvsGkekEntry {
  uint8_t group_id[32];  // full SHA-256 of group_id string · collision detect
  uint8_t gkek[32];
  uint32_t installed_ms;
};

struct NvsGroupKAuthorEntry {
  uint8_t group_id[32];
  uint8_t k_author[32];
  uint32_t minted_ms;
};
```

- Max entries · 100 groups per module · Zephyr NVS 4KB region · 100 * (32+32+4) = 6800B → 8KB 확보 필요
- Wipe on module reset · `NVS_KEY_GKEK_PREFIX` + `NVS_KEY_GROUP_KAUTHOR_PREFIX` prefix scan + delete

---

## 7. 서버 API

### 7.1 신설 라우터 · `POST /groups/{group_id}/gkek_wrap`

- Auth · JWT 필요 (Alice)
- Body · `{recipient: username, wrapped_gkek: base64(~113B)}`
- 서버 · Alice 가 그룹 멤버인지 검증 (P2-B state signature 로) · recipient WS push `group_gkek_wrap_offered(group_id, from_user, wrapped_gkek)`
- 저장 안 함 · relay only

### 7.2 신설 라우터 · `PUT /groups/{group_id}/author_key`

- Auth · JWT (Alice · sender_id = 자기 자신)
- Body · `{wrap: base64(60B), signature: hex(ed25519)}`
- 서버 · Alice identity key 로 signature 검증 · `group_author_keys` 테이블에 `(group_id, author_id, wrap, signature, updated_at)` upsert
- 다른 참여자에게 WS push `group_kauthor_offered(group_id, author=alice, wrap=<blob>)`

### 7.3 신설 라우터 · `GET /groups/{group_id}/author_keys`

- Auth · JWT
- 응답 · `[{author_id, wrap, signature, updated_at}]` · 그룹 참여자 전원의 K_author wrap 목록
- 참여자 아닌 사용자도 GET 가능 (blob 자체가 opaque) · P2-B 정책 일관

### 7.4 신설 라우터 · `POST /groups/{group_id}/author_key/revoke`

- Auth · JWT (본인 K_author 만 revoke 가능)
- Body · 없음
- 서버 · `group_author_keys` 에서 `(group_id, author_id=jwt_sub)` 삭제 · 참여자에게 WS push `group_kauthor_revoked(group_id, author)`

### 7.5 legacy 폐기

- `secret_group_conversations.py` 전체 삭제 · `POST /conversations/secret-group` · `POST /conversations/{id}/secret-group/messages` · 나머지 rekey/blast 엔드포인트
- `secret_group_rooms` · `secret_group_gkek_wraps` · `secret_group_sender_keys` · `secret_group_member_join_epoch` 테이블 drop
- 서버 fan-out · 정상 그룹 SKDM 라우터 (`normal_e2ee/groups.py`) 로 통합 · sg_ 접두 방 ID 라우팅 유지

### 7.6 신설 테이블 · `group_author_keys`

```sql
CREATE TABLE group_author_keys (
  group_id VARCHAR(64) NOT NULL,
  author_id VARCHAR(64) NOT NULL,
  wrap BYTEA NOT NULL,          -- 60B (12B nonce + 32B ct + 16B tag)
  signature BYTEA NOT NULL,     -- 64B ed25519
  updated_at TIMESTAMP DEFAULT NOW(),
  PRIMARY KEY (group_id, author_id)
);
CREATE INDEX idx_group_author_keys_group ON group_author_keys(group_id);
```

---

## 8. 앱 아키텍처

### 8.1 신설 파일

- `app-rn/src/crypto/group-kauthor-crypto.ts` · GKEK wrap · K_author seal/unseal (module 호출 wrapper)
- `app-rn/src/features/module/option-b/group-kauthor-store.ts` · `Map<group_id, Map<author_id, K_author>>` zustand 비영속
- `app-rn/src/features/module/option-b/group-kauthor-relay-dispatcher.ts` · 1:1 dispatcher 확장 · fan-out 지원
- `app-rn/src/api/schemas/group-author-key.ts` · zod 스키마
- `app-rn/src/features/chats/secret-group-message-adapter.ts` · Sender Keys 언봉 → K_author 재봉인 → SQLCipher 저장

### 8.2 재사용 · P2-B unified groups · P2-A SKDM

- `use-normal-group.ts` · 비밀 그룹도 지원하도록 확장 · `sg_` 접두 감지 → K_author 층 추가
- 정상 그룹 코드 path 그대로 · fan-out · SKDM · master_key_dist · encrypted_state 모두 재사용

### 8.3 폐기 파일

- `app-rn/src/features/chats/use-start-secret-group.ts` · legacy
- `app-rn/src/features/chats/use-secret-group-messaging.ts` · legacy
- `app-rn/src/features/chats/secret-group-model.ts` · GKEK+K_S 크립토
- `app-rn/src/features/chats/secret-group-message-store.ts` · legacy
- `app-rn/src/features/chats/secret-group-store.ts` · legacy zustand
- `app-rn/src/crypto/group-kek.ts` · legacy GKEK ECIES
- `app-rn/src/api/schemas/secret-group.ts` · legacy zod
- 관련 컴포넌트 · `secret-group-chat-thread.tsx` 등 · 정상 그룹 컴포넌트로 통합

### 8.4 Revoke 배선

- 기존 1:1 revoke 흐름 (`kauthor-revocation.ts` · Hall 감지 + BG flush) 에 · **그룹 fan-out 추가**
- `revokeMyKAuthorForGroup(group_id)` · 서버 POST + local RAM wipe
- WS 리스너 · `group_kauthor_revoked(group_id, author)` · store 에서 삭제

---

## 9. Legacy 폐기 범위

**서버**:
- `services/secret_groups.py` · 폐기
- `api/routers/secret_group_conversations.py` · 폐기
- Model · `SecretGroupRoom` · `SecretGroupGkekWrap` · `SecretGroupSenderKey` · `SecretGroupMemberJoinEpoch` · drop
- Migration · 프로덕션 없음 · 개발 DB 리셋

**앱**:
- § 8.3 파일 목록 · 8+ 파일 삭제

**펌웨어**:
- 기존 1:1 K_author opcode (0x30-0x41) · 유지 · 비밀 1:1 계속 사용
- 신설 group opcode (0x50-0x57) · 추가

---

## 10. 잔여 리스크

| 리스크 | 완화 |
|---|---|
| 참여자 module + 폰 동시 압수 · 자석 붙은 순간 → 그룹 전원 K_author 노출 | 근본적으로 방어 불가 · Option 1 (peer 별 봉인) 만 · 하지만 UX 대가 · 사용자 결정 · 이 방식 채택 |
| Module NVS · 100 그룹 슬롯 · 초과 시 | NVS overflow · 앱 UX 로 그룹 정리 유도 · Wipe 정책 문서화 |
| GKEK 배포 신규 참여자 · Alice module 필수 · Alice offline 시 대기 | UX · 방장 module 필요 명시 · 다중 배포자 지원 옵션 (신규 참여자에게 여러 참여자 중 online 인 사람이 배포 · 이후 확장) |
| 앱 재설치 시 · RAM 캐시 · 유실 → 재fetch 필요 | 정상 · 참여자 module 붙이면 자동 복구 · 대기 UI 표시 |
| Signal Sender Keys epoch rotate · 그룹 초대 시 이전 메시지 유실 | Signal 표준 · 문서화 · UX 명시 |
| Revoke race · Alice 뗌 신호 · Bob 못 받은 시점에 Bob 이 이미 K_author fetch · 30s BG flush 로 대체 | 30s 최대 지연 · Signal Forward Secrecy 만큼은 아니지만 · 실용 |

---

## 11. 구현 체크리스트

**Step 1 · 문서** (이 문서 · 완료 시)
- [x] docs/PHASE2E_GROUP_KAUTHOR.md draft v1 작성
- [ ] 팀 리뷰 · 이상원 · 승인

**Step 2 · 서버 · 2일**
- [ ] `group_author_keys` 테이블 · alembic
- [ ] `PUT /groups/{gid}/author_key` · signature 검증 + upsert + WS push
- [ ] `GET /groups/{gid}/author_keys` · 목록 조회
- [ ] `POST /groups/{gid}/author_key/revoke` · 삭제 + broadcast
- [ ] `POST /groups/{gid}/gkek_wrap` · relay only
- [ ] Legacy 라우터 · 모델 삭제
- [ ] pytest 신규 · 회귀

**Step 3 · 앱 · 3일**
- [ ] `group-kauthor-crypto.ts` · module wrapper
- [ ] `group-kauthor-store.ts` · zustand
- [ ] `group-kauthor-relay-dispatcher.ts` · fan-out
- [ ] `secret-group-message-adapter.ts` · Sender Keys ↔ K_author 층
- [ ] `use-normal-group.ts` · 비밀 그룹 지원 확장 (sg_ 접두 감지)
- [ ] Legacy 파일 삭제 · § 8.3
- [ ] Revoke 배선 · Hall 감지 → fan-out
- [ ] typecheck · lint · jest

**Step 4 · 펌웨어 · 완료 · 2026-08-04**
- [x] NVS layout 확장 · `BINU_OB_NVS_KEY_GKEK_BASE 0x5000` · `BINU_OB_NVS_KEY_GROUP_AUTHOR_BASE 0x6000` · group_index at 0x0011 · MAX_GROUPS=32
- [x] Opcodes 0x50-0x57 · handler 실장 · `firmware_optb/src/group_kauthor.c`
- [x] X25519 ephemeral + HKDF-SHA256 + AES-GCM (WRAP_GKEK_FOR_PEER · INSTALL_GKEK)
- [x] AES-GCM (SEAL_KAUTHOR_UNDER_GKEK · UNWRAP_KAUTHOR_UNDER_GKEK · TRNG nonce)
- [x] Ed25519 seed → X25519 scalar · SHA-512 + RFC 7748 clamp · Option 2
- [x] Char 3 dispatcher 확장 · session AEAD 자동
- [x] west build · nrf52840dk · FLASH 23.98% · RAM 53.01%
- [ ] west flash · SEGGER RTT 실기기 · MINT_GKEK → SEAL → UNWRAP 왕복 (Step 4-G · 대기)

**Step 5 · 골든벡터**
- [ ] `docs/PHASE2_GOLDEN_VECTORS.md` · group K_author 벡터 추가
- [ ] X25519 · HKDF · AES-GCM · 결정성 시드로 앱-펌웨어 동시 검증

**Step 6 · 실기기 검증**
- [ ] 두 폰 + 두 모듈 · 비밀 그룹 왕복
- [ ] Alice 자석 뗌 → Bob/Charlie 즉시 잠금 (< 5s)
- [ ] Alice 재부착 → 자동 복구
- [ ] 신규 참여자 Dave · 이전 메시지 못 봄 (Sender Keys epoch rotate)
- [ ] 4채팅 유형 회귀 없음

---

## 12. Golden Vector 요구

`docs/PHASE2_GOLDEN_VECTORS.md` 에 추가:

- Group WRAP_GKEK_FOR_PEER · seed=det + peer_pubkey_test · 결정성 wrap 벡터
- SEAL_KAUTHOR_UNDER_GKEK · nonce=det + gkek_test + k_author_test · AES-GCM 결정성 벡터
- UNWRAP_KAUTHOR_UNDER_GKEK · 역방향 결정성 벡터
- 그룹 3명 · 각자 자기 K_author 봉인 · Bob 이 3명 것 다 unwrap · 32B 회복 검증

앱-펌웨어 · Jest + Zephyr Unity · 같은 fixture 로 검증.
