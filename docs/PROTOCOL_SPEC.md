# BINU E2EE Protocol Specification · Phase 1 · 일반 채팅

> **문서 상태**: draft v1 · 2026-07-19
> **스코프**: 일반 채팅 (1:1) · 일반 그룹 · 미디어 전송 · 시그널 프로토콜 표준 이식
> **비스코프**: 비밀 채팅 · 비밀 그룹 · 모듈 · Phase 2 (별도 문서)
> **참조 규격**:
> - Signal Protocol · X3DH · Double Ratchet · Sender Keys (Trevor Perrin · Moxie Marlinspike)
> - Signal Attachment Encryption
> - RFC 5869 (HKDF) · RFC 7748 (X25519) · RFC 8032 (Ed25519) · RFC 5116 (AEAD)
> **관련 문서**:
> - `_DESIGN_phase1_e2ee_signal_migration.md` (Phase 1 실행 설계)
> - `_DESIGN_pe2ee_signal_room_type_separation.md` (전체 그림)

---

## 목차

1. [Overview](#1-overview)
2. [Cryptographic Primitives](#2-cryptographic-primitives)
3. [Identity Layer](#3-identity-layer)
4. [Prekey Bundle](#4-prekey-bundle)
5. [X3DH · 1:1 세션 수립](#5-x3dh--11-세션-수립)
6. [Double Ratchet · 1:1 메시지](#6-double-ratchet--11-메시지)
7. [Sender Keys · 그룹 메시지](#7-sender-keys--그룹-메시지)
8. [Sealed Sender · Metadata 은닉](#8-sealed-sender--metadata-은닉)
9. [Safety Number · MITM 방어](#9-safety-number--mitm-방어)
10. [Deniability](#10-deniability)
11. [미디어 · 첨부 파일 프로토콜](#11-미디어--첨부-파일-프로토콜)
12. [Wire Format](#12-wire-format)
13. [Server API](#13-server-api)
14. [State Machine](#14-state-machine)
15. [Error Handling · Failure Modes](#15-error-handling--failure-modes)
16. [Golden Vectors · CI 게이트](#16-golden-vectors--ci-게이트)
17. [Security Considerations](#17-security-considerations)
18. [Versioning · Compatibility](#18-versioning--compatibility)
19. [Terminology](#19-terminology)
20. [References](#20-references)

---

## 1. Overview

### 1.1 목표

**일반 채팅 · 일반 그룹 · 미디어 전송** 을 · **시그널 프로토콜 표준** 이식 (하이브리드 · 아래 § 1.5).

- 감사된 규격 · @noble primitive · 자체 실장 (libsignal AGPLv3 회피)
- Signal 공식 골든 벡터 통과 필수 · CI 회귀 게이트
- 비밀 채팅 · 모듈 · 손대지 않음 · 별도 프로토콜 병존

### 1.5 하이브리드 스택 · Signal 정확 이식 vs 자체 결정

**핵심 강도 부분** 은 Signal 규격 정확 이식 · **현대 크립토 채택 · 실장 간결 부분** 은 자체 결정.

| 항목 | 처리 | 이유 |
|---|---|---|
| **X3DH · Double Ratchet · Sender Keys 절차** | Signal 규격 그대로 | 감사 · 학계 검증 스택 |
| **Signed Prekey 회전 · 48시간** | Signal 규격 그대로 | Signal 실전 정책 |
| **Safety Number · 5200 반복 SHA-512** | Signal 규격 그대로 | 브루트포스 저항 · MITM 방어 핵심 |
| **봉투 padding · 160B 배수** | Signal 규격 그대로 | 봉투 크기 은닉 · 트래픽 분석 저항 |
| **HKDF Info 문자열** | `"binu-*"` 접두 · 도메인 분리 원칙 유지 | Signal 스타일 · 자체 도메인 |
| **미디어 봉인** | AES-256-GCM (Signal 은 CBC+HMAC) | 현대 표준 · 성능 · @noble 재활용 · 성질 동등 |
| **Sealed Sender 발신자 인증** | 자체 서명 · delivery_token | Signal 은 서버 인증서 · 우린 서버 신뢰 최소화 |
| **Wire format** | Protobuf · BINU 자체 규격 | Signal 앱 호환 목표 아님 · byte 자유 |

**결과**: Signal 등급 크립토 강도 · BINU 자체 wire · 감사 대응 시 · 정확 매핑 가능.

### 1.2 방 타입 매핑

| conversation.type | 프로토콜 | 이 문서 스코프 |
|---|---|---|
| `normal` | Signal 1:1 (§5-6) | ✅ |
| `normal_group` | Signal Sender Keys (§7) | ✅ |
| `secret` | K_S · ROOM_OPEN (지금 규율) | ❌ (별도) |
| `secret_group` | GKEK · Owner ECDSA (지금 규율) | ❌ (별도) |

### 1.3 프로토콜 스택

```
┌────────────────────────────────────────────┐
│  Application (UI · zustand · TanStack Query) │
├────────────────────────────────────────────┤
│  Media Layer (§11)                          │
│    - AES-256-GCM 개별 봉인 · CDN 업로드      │
├────────────────────────────────────────────┤
│  Session Layer                              │
│    - 1:1: Double Ratchet (§6)               │
│    - 그룹: Sender Keys (§7)                  │
├────────────────────────────────────────────┤
│  Handshake Layer                            │
│    - X3DH (§5)                              │
├────────────────────────────────────────────┤
│  Envelope Layer                             │
│    - Sealed Sender (§8) · AEAD              │
├────────────────────────────────────────────┤
│  Identity Layer (§3)                        │
│    - Ed25519 · Keystore/Keychain            │
├────────────────────────────────────────────┤
│  Primitive Layer (§2)                       │
│    - @noble/curves · hashes · ciphers       │
└────────────────────────────────────────────┘
```

### 1.4 보안 성질 (Phase 1)

- **Forward Secrecy** · Double Ratchet chain_key KDF forward
- **Post-Compromise Security** · Double Ratchet DH ratchet
- **MITM 방어** · Safety Number 대조 · Signed Prekey
- **관계 그래프 은닉** · Sealed Sender
- **Deniability** · MAC only · 사후 부인 가능
- **자기 폰 포렌식 저항** · 부분 (Keystore/Keychain 하드웨어 격리 · SQLCipher 층만)

---

## 2. Cryptographic Primitives

### 2.1 라이브러리 · 스택

| 목적 | 라이브러리 | 알고리즘 |
|---|---|---|
| Curve · DH · 서명 | `@noble/curves` | Curve25519 (X25519 DH) · Ed25519 서명 |
| 해시 · KDF | `@noble/hashes` | SHA-256 · HKDF-SHA256 · HMAC-SHA256 |
| AEAD · 대칭 암호 | `@noble/ciphers` | AES-256-GCM · ChaCha20-Poly1305 (미디어 fallback) |
| 랜덤 | `@noble/hashes/crypto` | CSPRNG (`crypto.getRandomValues`) |

**금지**:
- libsignal (AGPLv3)
- 자체 crypto primitive
- Node.js `crypto.createCipheriv` 등 · React Native 호환성 이유

### 2.2 파라미터 · 크기 (규격 고정)

| 항목 | 크기 | 비고 |
|---|---|---|
| Curve25519 pub | 32 bytes | X25519 |
| Curve25519 priv | 32 bytes | X25519 |
| Ed25519 pub | 32 bytes | |
| Ed25519 priv | 32 bytes | signing scalar (clamped) |
| Ed25519 signature | 64 bytes | r ‖ s |
| SHA-256 output | 32 bytes | |
| HKDF output | 가변 (일반 32 bytes) | RFC 5869 |
| AES-256-GCM key | 32 bytes | |
| AES-256-GCM nonce | 12 bytes | |
| AES-256-GCM tag | 16 bytes | |

### 2.3 HKDF Domain Separation · Info 문자열

| 목적 | Info 문자열 |
|---|---|
| X3DH SK 도출 | `"binu-e2ee-x3dh-v1"` |
| Root key 파생 | `"binu-e2ee-root-v1"` |
| Chain key (send/recv) 파생 | `"binu-e2ee-chain-v1"` |
| Message key 파생 | `"binu-e2ee-msg-v1"` |
| Chain key next (KDF forward) | `"binu-e2ee-next-v1"` |
| Sender Chain key 파생 | `"binu-e2ee-group-chain-v1"` |
| Sender Message key 파생 | `"binu-e2ee-group-msg-v1"` |
| Sealed Sender envelope key | `"binu-e2ee-sealed-sender-v1"` |
| Media key 파생 | `"binu-e2ee-media-v1"` |

### 2.4a Plaintext Padding (Signal 규격 · 봉투 크기 은닉)

**모든 1:1 · 그룹 봉투** · 발송 전 · plaintext 를 · **160 바이트 배수** 로 padding · 트래픽 분석 저항.

```
padPlaintext(plaintext: bytes) → padded: bytes:
    // Signal 규격: 다음 160 배수까지 채움 · 0x80 || 0x00 × N
    pad_len = 160 - ((plaintext.length + 1) % 160)
    if pad_len == 160:
        pad_len = 0   // exact multiple 시 · 1 byte terminator 만
    padded = plaintext || 0x80 || 0x00 × pad_len

unpadPlaintext(padded: bytes) → plaintext: bytes:
    // 마지막 non-zero byte 를 찾음 · 0x80 이어야 함
    i = padded.length - 1
    while i > 0 and padded[i] == 0x00:
        i -= 1
    if padded[i] != 0x80:
        raise InvalidPadding   // fail-closed
    return padded[0:i]
```

**적용 규율**:
- **1:1 봉투** (§6.2 · §6.3) · plaintext → padPlaintext → AES-GCM 잠금
- **그룹 봉투** (§7.3 · §7.4) · 동일
- **미디어** (§11) · 별도 padding · size hiding bucket
- **Sealed Sender 봉투** · inner_envelope 는 이미 봉인된 봉투 · padding 대상 아님

**보안 성질**:
- 짧은 메시지 (예: "네" · 2B) · padding 후 160B · 크기 유출 방어
- 트래픽 분석 · 봉투 크기로 대화 패턴 유추 · 저항 강화

**규율**: info 문자열 재사용 · 재해석 · 규격 무단 변경 금지. 변경 시 · CI 골든 벡터 재생성 필요.

### 2.4 AES-256-GCM 규율

- Key 32B · Nonce 12B · Tag 128 bits (16B) · Additional Data (AD) 옵션
- **Nonce 는 절대 재사용 금지** · 같은 키로 두 번 같은 nonce 사용 시 · 치명적
- 봉투 별 nonce 랜덤 12B · 세션 key + nonce 조합 유일성 검증
- Chain key 는 nonce = 0 고정 · 매 메시지 key 자체가 다르므로 안전

### 2.5 Ed25519 서명 규율

- Signature encoding: **raw 64 bytes** (r ‖ s) · DER 금지
- 배치 검증 옵션 (Sender Keys 그룹 수신 시)

---

## 3. Identity Layer

### 3.1 Identity Keypair

**한 유저당 하나** · Ed25519 · 평생 (앱 재설치 · 명시적 재발급 전까지).

```
identity_priv    Ed25519 seed 32B (raw)
identity_pub     Ed25519 point 32B
```

### 3.2 저장

**Android**:
```
저장소: Android Keystore
Alias:   binu.identity.ed25519.v1
Backend: StrongBox (Pixel · 삼성 최신) 우선 · TrustZone fallback
Access:  setUserAuthenticationRequired(true)
         setUserAuthenticationValidityDurationSeconds(300)
         setIsStrongBoxBacked(true) 시도
Attestation: setAttestationChallenge (선택 · Phase 2 module attestation 과 별개)
```

**iOS**:
```
저장소: iOS Keychain
Service: com.binu.identity
Account: <user_id>
Accessibility: kSecAttrAccessibleAfterFirstUnlock
              (재부팅 후 최소 1회 unlock 필요)
iCloud sync: false (kSecAttrSynchronizable = false)
```

**주의**: iOS Secure Enclave 는 P-256 만 지원. Ed25519 는 Keychain 파일 보호. **Open Question**: P-256 대체 검토 (§ 20).

### 3.3 생성 · 등록

**앱 회원가입 시**:

```
1. 앱: identity_priv = crypto.getRandomValues(32)
2. 앱: identity_pub = ed25519.getPublicKey(identity_priv)
3. 앱: identity_priv 를 Keystore/Keychain 저장
4. 앱 → 서버: POST /identity/register
   { user_id, identity_pub: base64(identity_pub) }
5. 서버: identity_pub 저장 · user_id 매핑
6. 서버 응답: 201 Created
```

### 3.4 재발급

**앱 재설치 · Keystore 삭제 시**:

- 새 identity_priv 생성 · 새 identity_pub 등록
- 서버는 **이전 identity 를 아카이브** · 새 identity 만 활성
- 상대에게 · UI 로 "안전 번호 변경됨" 알림 (§9)

**주의**: identity 재발급 시 · 모든 세션 재수립 필요 · UX 부담. Backup · Restore 정책 (§17.3).

---

## 4. Prekey Bundle

### 4.1 Prekey 종류

| Prekey | 알고리즘 | 수명 | 재고 |
|---|---|---|---|
| `identity_pub` | Ed25519 | 평생 | 1 |
| `signed_prekey_pub` | X25519 | **48시간** (권장 · Signal) · 90일 (최대) | 1 (회전) |
| `signed_prekey_signature` | Ed25519 (identity_priv 서명) | signed_prekey 수명 | 1 |
| `one_time_prekey_pub` | X25519 | 1회용 | 100 (배치) |

### 4.2 회전 정책

**signed_prekey**:
- **48시간마다 자동 회전** (백그라운드 태스크 · Signal 규격)
- 최대 90일 · 지난 회전 실패 시 · UX 경고
- 이전 signed_prekey 은 · 48시간 서버에 유지 (기존 세션 수립 재시도 대비) 후 폐기

**one_time_prekey**:
- 회원가입 시 100개 초기 업로드
- 서버 재고 < 20 개 감지 시 · 클라이언트 백그라운드 태스크로 100개 재업로드
- 서버는 배포 시 · **원자적으로 하나 pop · 즉시 폐기** · 재사용 불가

### 4.3 서명 · 검증

**Bob 이 signed_prekey 회전 시**:

```
1. Bob: signed_prekey_priv, signed_prekey_pub 새로 생성 (X25519)
2. Bob: signature = Ed25519_sign(identity_priv,
                                  bytes = 0x05 || signed_prekey_pub)
                    (0x05 는 X25519 pub 도메인 태그 · libsignal 관례)
3. Bob → 서버: POST /prekeys/upload
   { signed_prekey_pub, signature, timestamp }
```

**Alice 가 prekey bundle 다운로드 시**:

```
1. Alice → 서버: GET /prekeys/{user_id_bob}
2. 서버 응답: { identity_pub, signed_prekey_pub, signature,
              one_time_prekey_pub, one_time_prekey_id }
3. Alice: valid = Ed25519_verify(identity_pub, signature,
                                  bytes = 0x05 || signed_prekey_pub)
4. Alice: valid == true 아니면 · fail-closed · 세션 중단 · UX 경고
```

### 4.4 One-Time Prekey 배포 · 폐기

- 서버는 원자적 트랜잭션 · SELECT + DELETE (또는 UPDATE SET used=true)
- 재고 소진 시 · one_time_prekey 없이 세션 수립 (DH4 없이) · 첫 세션 강도 살짝 저하
- 서버는 · 재고 상황을 Bob 클라이언트에게 · WS 이벤트로 알림 (재업로드 트리거)

---

## 5. X3DH · 1:1 세션 수립

### 5.1 목적

Alice 가 · Bob 오프라인이어도 · Bob 신원 검증하면서 · 첫 메시지 준비.

### 5.2 X3DH 절차 · 발송자 (Alice → Bob)

**Step 1 · Prekey bundle 다운로드**:

```
Alice → 서버: GET /prekeys/{user_id_bob}
서버 응답:
  identity_pub_B          32B Ed25519
  signed_prekey_pub_B     32B X25519
  signed_prekey_signature 64B Ed25519 sig
  one_time_prekey_pub_B   32B X25519 (또는 null 재고 소진 시)
  one_time_prekey_id      integer (또는 null)
```

**Step 2 · Signed Prekey 서명 검증**:

```
if not Ed25519_verify(identity_pub_B,
                      signed_prekey_signature,
                      0x05 || signed_prekey_pub_B):
    abort "prekey signature invalid"
```

**Step 3 · Ephemeral Key 생성**:

```
EK_A_priv = crypto.getRandomValues(32)  // X25519 · RFC 7748 clamp 적용
EK_A_pub  = x25519.getPublicKey(EK_A_priv)
```

**Step 4 · 4개 DH 계산** (재고 소진 시 DH4 생략):

```
identity_priv_A_x25519 = ed25519_to_x25519(identity_priv_A)
                          // Signal 관례: Ed25519 identity → X25519 로 변환 후 DH

DH1 = x25519(identity_priv_A_x25519, signed_prekey_pub_B)
DH2 = x25519(EK_A_priv,               ed25519_to_x25519_pub(identity_pub_B))
DH3 = x25519(EK_A_priv,               signed_prekey_pub_B)
DH4 = x25519(EK_A_priv,               one_time_prekey_pub_B)  // if present
```

**Step 5 · SK 도출 · HKDF-SHA256**:

```
if DH4 present:
    ikm = 0xFF (32 bytes prefix)  || DH1 || DH2 || DH3 || DH4
else:
    ikm = 0xFF (32 bytes prefix)  || DH1 || DH2 || DH3

salt = 0x00 (32 bytes)
SK   = HKDF-SHA256(ikm, salt, "binu-e2ee-x3dh-v1", 32)
```

**주의**: `0xFF` prefix 는 · Signal 규격 (`Extended Triple Diffie-Hellman` § 3.3) · X25519 소량 부분군 공격 방어.

**Step 6 · Session 초기화**:

```
associated_data (AD) = identity_pub_A || identity_pub_B
                      (총 64B · 발송자 · 수신자 신원 결합)

root_key      = HKDF-SHA256(SK, 0x00×32, "binu-e2ee-root-v1", 32)
chain_key_A_0 = HKDF-SHA256(root_key, 0x00×32, "binu-e2ee-chain-v1", 32)

dh_priv_A_0 = crypto.getRandomValues(32)  // X25519
dh_pub_A_0  = x25519.getPublicKey(dh_priv_A_0)
```

**Step 7 · 첫 메시지 봉투**:

`§ 6.2 Send` 그대로. 헤더에 `EK_A_pub` · `one_time_prekey_id` · `dh_pub_A_0` · `message_number = 0` 포함.

### 5.3 X3DH 절차 · 수신자 (Bob)

Bob 은 첫 봉투 받으면 · 대칭적으로 SK 를 재계산해 세션 수립.

```
Step 1: 봉투 헤더에서 EK_A_pub · one_time_prekey_id 추출

Step 2: 자기 signed_prekey_priv · one_time_prekey_priv (id 로 조회) · identity_priv 로 대칭 DH
  DH1 = x25519(signed_prekey_priv_B,   ed25519_to_x25519_pub(identity_pub_A))
  DH2 = x25519(identity_priv_B_x25519, EK_A_pub)
  DH3 = x25519(signed_prekey_priv_B,   EK_A_pub)
  DH4 = x25519(one_time_prekey_priv_B, EK_A_pub)  // if used

Step 3: 같은 방식으로 SK · root_key · chain_key_B_recv_0 · 도출
        (chain_key 는 A 발송 chain 을 B 가 recv 하는 것 · 값 같음)

Step 4: 자기 새 dh_priv_B_0 · dh_pub_B_0 생성
        recv_chain 상태 · 저장
        one_time_prekey_priv 폐기 (사용됨)

Step 5: 첫 메시지 복호 (§ 6.3)
```

### 5.4 Ed25519 ↔ X25519 변환

**identity keypair 는 Ed25519 · X3DH 는 X25519 필요**.

Signal 관례:
- **Ed25519 priv → X25519 priv**: SHA-512(seed) → 처음 32B → clamp
- **Ed25519 pub → X25519 pub**: Edwards → Montgomery 좌표 변환 (birational map)

`@noble/curves` · 이 변환 함수 제공:
```typescript
import { ed25519, x25519 } from '@noble/curves/ed25519';
const x25519Priv = ed25519.utils.getExtendedPublicKey(ed25519Priv).scalar;
                    // 또는 별도 유틸
```

**Open Question**: `@noble/curves` API 이름 · 정확 확인 필요. libsignal 은 `identity_key_to_x25519` 이름.

---

## 6. Double Ratchet · 1:1 메시지

### 6.1 Session 상태

```typescript
interface SessionState {
  // Root
  root_key: Uint8Array;              // 32B

  // Send chain (내가 발송용)
  send_chain: {
    dh_priv: Uint8Array;              // 32B X25519
    dh_pub:  Uint8Array;              // 32B X25519
    chain_key: Uint8Array;            // 32B
    message_number: number;
  };

  // Recv chain (상대 발송 · 내가 수신)
  recv_chain: {
    dh_pub: Uint8Array;               // 32B · 상대 최신 ratchet pub
    chain_key: Uint8Array;            // 32B
    message_number: number;
  } | null;                            // null · 아직 상대 응답 없음

  // Skipped keys (out-of-order 대응)
  skipped_message_keys: Map<
    string,                            // key = base64(dh_pub) + ":" + msg_num
    Uint8Array                         // message_key 32B
  >;
  skipped_max: 1000;                   // 상한 · LRU 축출
  skipped_ttl_ms: 604800000;           // 7일

  // 이전 send chain 길이 (DH ratchet 시 상대에게 전달)
  previous_counter: number;

  // AD (X3DH 시 확정 · 불변)
  associated_data: Uint8Array;         // 64B (identity_pub_A || identity_pub_B)
}
```

### 6.2 Send · 발송 절차

```
INPUT:  plaintext, session_state
OUTPUT: envelope (wire bytes), new session_state

1. header = {
     dh_pub:          session.send_chain.dh_pub,
     previous_counter: session.previous_counter,
     message_number:  session.send_chain.message_number,
   }

2. message_key = HKDF-SHA256(
        session.send_chain.chain_key,
        salt = 0x00×32,
        info = "binu-e2ee-msg-v1",
        length = 32)

3. AD_full = session.associated_data || serialize(header)

4. nonce = 0x00×12  (chain 안 매 message_key 가 유일하므로 nonce 고정 안전)

4a. // Padding (§2.4a · Signal 규격 · 봉투 크기 은닉)
    padded_plaintext = padPlaintext(plaintext)

5. ciphertext = AES-256-GCM.encrypt(
        key = message_key,
        nonce = nonce,
        plaintext = padded_plaintext,
        aad = AD_full)

6. session.send_chain.chain_key = HKDF-SHA256(
        session.send_chain.chain_key,
        salt = 0x00×32,
        info = "binu-e2ee-next-v1",
        length = 32)

7. session.send_chain.message_number += 1

8. envelope = serialize({
        header: header,
        ciphertext: ciphertext,  // includes GCM tag
   })

9. message_key.fill(0)  // zeroize immediately

RETURN envelope, session
```

### 6.3 Recv · 수신 절차

```
INPUT:  envelope, session_state
OUTPUT: plaintext, new session_state

1. header = envelope.header
   ciphertext = envelope.ciphertext

2. // Try skipped keys first
   skipped_key_id = base64(header.dh_pub) + ":" + header.message_number
   if session.skipped_message_keys.has(skipped_key_id):
       message_key = session.skipped_message_keys.get(skipped_key_id)
       session.skipped_message_keys.delete(skipped_key_id)
       goto step 6

3. // DH ratchet step if new dh_pub
   if session.recv_chain == null || !bytes_equal(header.dh_pub, session.recv_chain.dh_pub):
       // Store skipped from current recv chain (up to skipped_max)
       skip_until(session, header.previous_counter)
       // New DH ratchet
       DH = x25519(session.send_chain.dh_priv, header.dh_pub)
       (new_root, new_recv_chain_key) = HKDF-SHA256(
           DH, session.root_key,
           "binu-e2ee-root-v1", 64  // 32B root + 32B recv chain
       ).split(32)
       session.root_key = new_root
       session.recv_chain = {
           dh_pub: header.dh_pub,
           chain_key: new_recv_chain_key,
           message_number: 0
       }
       // Generate new send DH pair · root advance
       new_dh_priv = crypto.getRandomValues(32)
       new_dh_pub = x25519.getPublicKey(new_dh_priv)
       DH2 = x25519(new_dh_priv, header.dh_pub)
       (new_root2, new_send_chain_key) = HKDF-SHA256(
           DH2, session.root_key,
           "binu-e2ee-root-v1", 64
       ).split(32)
       session.root_key = new_root2
       session.previous_counter = session.send_chain.message_number
       session.send_chain = {
           dh_priv: new_dh_priv,
           dh_pub: new_dh_pub,
           chain_key: new_send_chain_key,
           message_number: 0
       }

4. // Skip forward in current recv chain if needed
   while session.recv_chain.message_number < header.message_number:
       skip_key = HKDF-SHA256(
           session.recv_chain.chain_key, 0x00×32,
           "binu-e2ee-msg-v1", 32)
       skip_key_id = base64(session.recv_chain.dh_pub) + ":" + session.recv_chain.message_number
       session.skipped_message_keys.set(skip_key_id, skip_key)
       enforce_skipped_limit(session)  // LRU · TTL 축출
       session.recv_chain.chain_key = HKDF-SHA256(
           session.recv_chain.chain_key, 0x00×32,
           "binu-e2ee-next-v1", 32)
       session.recv_chain.message_number += 1

5. // Derive this message_key
   message_key = HKDF-SHA256(
       session.recv_chain.chain_key, 0x00×32,
       "binu-e2ee-msg-v1", 32)
   session.recv_chain.chain_key = HKDF-SHA256(
       session.recv_chain.chain_key, 0x00×32,
       "binu-e2ee-next-v1", 32)
   session.recv_chain.message_number += 1

6. // Decrypt
   AD_full = session.associated_data || serialize(header)
   nonce = 0x00×12
   padded_plaintext = AES-256-GCM.decrypt(
       key = message_key,
       nonce = nonce,
       ciphertext = ciphertext,
       aad = AD_full)
   if padded_plaintext == null:  // tag verify fail
       raise DecryptFail
   message_key.fill(0)

7. // Unpadding (§2.4a)
   plaintext = unpadPlaintext(padded_plaintext)
   // Raises InvalidPadding on fail · fail-closed

RETURN plaintext, session
```

### 6.4 Skipped Keys 관리

- **상한**: 총 1000 keys (전 세션 합계)
- **TTL**: 7일 (7 * 24 * 3600 * 1000 ms)
- **축출**: LRU + TTL · 초과 시 오래된 것부터
- **저장**: session_state 안 · SQLCipher 저장 시 함께 · 복원 시 함께
- **재수립 트리거**: skipped_max 도달 시 · 세션 재수립 UX 안내

### 6.5 세션 재수립

**트리거**:
- skipped_message_keys 상한 초과 · 큰 gap 감지
- 상대 identity 변경 감지 (Safety Number 변경)
- 명시적 사용자 요청 ("안전 번호 재확인 · 재수립")

**절차**:
- 새 X3DH · 새 SK · 새 session state · 이전 것 폐기
- 상대에게 UI 로 "안전 번호 변경됨" 알림

---

## 7. Sender Keys · 그룹 메시지

### 7.1 GroupSession 상태

```typescript
interface GroupSession {
  group_id: string;
  members: string[];                            // user_ids

  // 자기 발송용 chain
  own_sender_chain: {
    chain_key: Uint8Array;                       // 32B
    signing_priv: Uint8Array;                    // 32B Ed25519
    signing_pub:  Uint8Array;                    // 32B Ed25519
    message_number: number;
  };

  // 다른 참가자 recv chain (참가자별)
  other_sender_chains: Map<
    string,                                       // member_id
    {
      chain_key: Uint8Array;
      signing_pub: Uint8Array;
      message_number: number;
    }
  >;
}
```

### 7.2 Seed 배포 · 방 생성 · 참가자 초대 시

```
방 owner 가 새 sender chain seed 생성 · 각 참가자에게 1:1 시그널 세션으로 배포:

1. Owner: 자기 sender chain 생성
   chain_key_own      = crypto.getRandomValues(32)
   signing_priv_own   = crypto.getRandomValues(32)  // Ed25519
   signing_pub_own    = ed25519.getPublicKey(signing_priv_own)

2. Owner → 각 참가자 (1:1 세션으로 발송):
   {
     type: "sender_key_distribution",
     group_id: G,
     sender_id: owner_id,
     chain_key: chain_key_own,
     signing_pub: signing_pub_own,
     message_number: 0
   }

3. 각 참가자 → 자기 sender chain 생성 · owner 것과 동일 방식
   → 다른 참가자에게 · 자기 것 배포 (초대받은 사람만)
```

**참가자 N 명** = **N 개의 sender chain** · 각자 자기 것 발송 · 남 것 수신.

### 7.3 Send · 그룹 발송

```
INPUT:  plaintext, group_session
OUTPUT: group_envelope

1. message_key = HKDF-SHA256(
        group_session.own_sender_chain.chain_key,
        0x00×32,
        "binu-e2ee-group-msg-v1", 32)

2. AD = group_id || own_id || own_sender_chain.message_number.toBigEndian(4)

2a. // Padding (§2.4a · Signal 규격 · 봉투 크기 은닉)
    padded_plaintext = padPlaintext(plaintext)

3. nonce = 0x00×12
4. ciphertext = AES-256-GCM.encrypt(
        message_key,
        nonce,
        padded_plaintext,
        aad = AD)

5. signature = Ed25519_sign(
        group_session.own_sender_chain.signing_priv,
        message = header_bytes || ciphertext)

6. group_session.own_sender_chain.chain_key = HKDF-SHA256(
        group_session.own_sender_chain.chain_key,
        0x00×32,
        "binu-e2ee-group-chain-v1", 32)

7. group_session.own_sender_chain.message_number += 1

8. envelope = {
     group_id, sender_id: own_id,
     message_number: (from step 5),
     ciphertext, signature
   }

9. message_key.fill(0)

RETURN envelope
```

### 7.4 Recv · 그룹 수신

```
INPUT:  envelope, group_session
OUTPUT: plaintext, new group_session

1. sender_chain = group_session.other_sender_chains.get(envelope.sender_id)
   if sender_chain == null:
       raise UnknownSender  // fail-closed · seed 아직 못 받음

2. // Signature verify
   valid = Ed25519_verify(
        sender_chain.signing_pub,
        envelope.signature,
        message = header_bytes || envelope.ciphertext)
   if not valid:
       raise SignatureInvalid

3. // Skip forward in sender_chain if needed
   while sender_chain.message_number < envelope.message_number:
       skip_key = HKDF-SHA256(sender_chain.chain_key, 0x00×32, "binu-e2ee-group-msg-v1", 32)
       // Store as skipped (bounded)
       sender_chain.chain_key = HKDF-SHA256(sender_chain.chain_key, 0x00×32, "binu-e2ee-group-chain-v1", 32)
       sender_chain.message_number += 1

4. // Derive current message_key
   message_key = HKDF-SHA256(sender_chain.chain_key, 0x00×32, "binu-e2ee-group-msg-v1", 32)
   sender_chain.chain_key = HKDF-SHA256(sender_chain.chain_key, 0x00×32, "binu-e2ee-group-chain-v1", 32)
   sender_chain.message_number += 1

5. // Decrypt
   AD = envelope.group_id || envelope.sender_id || envelope.message_number.toBigEndian(4)
   padded_plaintext = AES-256-GCM.decrypt(
        message_key, 0x00×12, envelope.ciphertext, aad = AD)
   message_key.fill(0)

6. // Unpadding (§2.4a)
   plaintext = unpadPlaintext(padded_plaintext)
   // Raises InvalidPadding on fail · fail-closed

RETURN plaintext, group_session
```

### 7.5 참가자 관리

**초대**:
- Owner 가 새 참가자에게 · 기존 seed 배포 (owner + 다른 참가자 것 다)
- 다른 참가자도 · 자기 seed 를 새 참가자에게 배포
- **기존 chain 유지** · 초대 이전 메시지 재전송 없음

**탈퇴**:
- 남은 참가자 전원 · **새 seed 재생성** · 다시 배포
- 탈퇴자 · 새 seed 못 받음 · 이후 메시지 복호 불가
- 서버 · 방 멤버십에서 탈퇴자 제거

**Owner 변경**:
- 정책 결정 필요 · Open Question

### 7.6 그룹 상한

- Phase 1 · **100명** 상한 (실기기 벤치 후 조정)
- 초대 봉투 = 참가자 수 * (다른 참가자 seed 배포) = O(N²) 초기 · N=100 시 100 * 99 = 9900 봉투
- 서버 배송 큐 · TTL · 오프라인 참가자 대응

---

## 8. Sealed Sender · Metadata 은닉

### 8.1 목적

서버가 · 발신자 · 관계 그래프 못 보게. 봉투 라벨 에서 sender 제거.

### 8.2 봉투 구조

```
outer_envelope (서버 · 평문 필요):
  recipient_id             string · 배송 대상
  timestamp                integer · 서버 시각
  message_id               UUID · 중복 배송 방어
  encrypted_sender_cert    bytes · 봉인 (§8.3)
  inner_envelope           bytes · 봉인 (§8.4)
```

### 8.3 encrypted_sender_cert · 발신자 인증서

```
sender_cert = {
  sender_id: string,
  sender_identity_pub: bytes (32B Ed25519),
  timestamp: integer,
  signature: bytes (64B) = Ed25519_sign(
      identity_priv_sender,
      msg = sender_id || sender_identity_pub || timestamp
  )
}

encrypted_sender_cert = ECIES_encrypt(
    recipient_identity_pub_ed25519 → x25519 변환,
    plaintext = serialize(sender_cert)
)
```

**ECIES 상세** (X25519 + HKDF + AES-256-GCM):

```
1. Alice: ephemeral EK_priv · EK_pub 생성
2. Alice: shared = x25519(EK_priv, recipient_x25519_pub)
3. Alice: key = HKDF-SHA256(shared, 0x00×32,
                             "binu-e2ee-sealed-sender-v1", 32)
4. Alice: nonce = 랜덤 12B
5. Alice: ciphertext = AES-256-GCM.encrypt(key, nonce, sender_cert_bytes)
6. Alice: sealed_cert = EK_pub || nonce || ciphertext
```

**recipient 복호**:
```
1. Bob: EK_pub || nonce || ciphertext = sealed_cert
2. Bob: shared = x25519(identity_priv_x25519, EK_pub)
3. Bob: key = HKDF-SHA256(shared, 0x00×32, "binu-e2ee-sealed-sender-v1", 32)
4. Bob: sender_cert = AES-256-GCM.decrypt(key, nonce, ciphertext)
5. Bob: Ed25519_verify(sender_cert.sender_identity_pub,
                        sender_cert.signature,
                        msg = ...)
```

### 8.4 inner_envelope · 실제 봉투

```
inner_envelope = {
  // 1:1 첫 세션 수립 봉투:
  //   EK_A_pub, one_time_prekey_id, dh_pub_A_0, message_number=0, ciphertext
  // 1:1 후속 봉투 (§6.2):
  //   header (dh_pub, previous_counter, message_number), ciphertext
  // 그룹 봉투 (§7.3):
  //   group_id, sender_id, message_number, ciphertext, signature
}
```

### 8.5 Delivery Token

- Bob 이 · 자기와 대화 시작할 사람들에게 · delivery_token 발급 (long-lived UUID)
- Alice 는 · Sealed Sender 발송 시 · 이 token 포함
- 서버 · token 유효성만 확인 · sender 미확인
- 남용 · 스팸 시 Bob 이 · token 회수 (`POST /delivery_tokens/revoke`)
- 회수 후 · Alice 는 · Sealed Sender 못 씀 → 발신자 공개 fallback (`sender_id` 명시 · Sealed Sender 없이)

### 8.6 서버 · 절대 못 보는 것

- 발신자 (encrypted_sender_cert 안)
- 메시지 내용 (inner_envelope 안)
- 세션 상태 · chain_key
- 그룹 seed

### 8.7 서버 · 볼 수 있는 것

- 수신자 (recipient_id · 배송 필요)
- 시각 · message_id
- 봉투 크기 (metadata)
- 접속 IP · 세션 (Sealed Sender 는 이건 못 막음 · 시그널 자신도 인정)

---

## 9. Safety Number · MITM 방어

### 9.1 계산 · Signal 규격 (5200 반복 SHA-512)

**Signal Fingerprint 규격 그대로 이식**. 브루트포스 저항 · 반복 SHA-512 로 강화.

```
INPUT:
  my_identity_pub    32B Ed25519
  their_identity_pub 32B Ed25519

Step 1 · 각자 fingerprint 계산 (일방향 · 서로 대칭)
  fp_mine   = compute_fingerprint(my_identity_pub, their_identity_pub)
  fp_theirs = compute_fingerprint(their_identity_pub, my_identity_pub)

Step 2 · 사전순 정렬 · 결합
  (a, b) = sort(fp_mine, fp_theirs)  // lexicographic
  combined = a || b  // 60B

Step 3 · 60자리 base10 인코딩
  number_string = base10_encode_blocks(combined)
                   // 5자리 × 12블록 · 공백으로 구분

# compute_fingerprint · Signal 규격 · SHA-512 5200 반복
def compute_fingerprint(my_pub: bytes, their_pub: bytes) -> bytes:
    version = 0x00 || 0x00  // 2B version prefix
    hash = version || my_pub || their_pub  // 66B initial

    for i in range(5200):  // Signal 규격 · key stretching
        hash = SHA-512(hash || my_pub)

    return hash[:30]  // 30B truncate
```

**성능**: React Native JS · 5200 iteration · **100-200ms** · 대조 UI 표시 시에만 · 사용자 체감 없음
**골든 벡터**: Signal 공식 벡터 (`libsignal-protocol-*/test/vectors/fingerprint_*`) 재활용 · CI 게이트 필수

### 9.2 QR 코드

```
qr_payload = base64(identity_pub_A || identity_pub_B)
              // 스캔 후 · 자기 identity_pub 과 비교
```

### 9.3 UX

- 대화 상단 · "안전 번호" 버튼
- 60자리 숫자 표시 · QR 버튼
- Alice · Bob 각자 화면 · 대조
- 다르면 · 경고 · MITM 의심 UX
- 세션 재수립 시 · "안전 번호 변경됨" 알림 · 사용자 재확인 요구

### 9.4 TOFU (Trust On First Use)

- 첫 세션 수립 시 · Safety Number 자동 신뢰 (Alice · Bob 처음 만남)
- 이후 identity 변경 감지 시 · "안전 번호 변경됨" · 사용자 확인
- 확인 안 하면 · UX 상 경고 배너 지속

---

## 10. Deniability

### 10.1 규율

- **개별 메시지 봉투** · MAC only (AEAD tag) · 서명 없음
- **발신자 identity** · 세션 수립 시에만 서명 (signed_prekey_signature)
- **개별 메시지** · 사후 · 제 3자에게 · Alice 가 보냈다 증명 불가

### 10.2 예외

- **Sender Keys 그룹** · sender_signature 있음 · 그러나 · signing_key 는 그룹 seed 에서 유도 · 그룹 외부에겐 부인 가능
- **encrypted_sender_cert** · 서명 포함 · 다만 · recipient 만 봄 · 사후 유출 시 증명 가능성 있음 (약한 형태의 identifiability)

### 10.3 사용 사례

- Whistleblower · 언론 소스: 개별 메시지 유출돼도 · Alice 가 발송 증명 불가
- 시그널 · 같은 규율

---

## 11. 미디어 · 첨부 파일 프로토콜

### 11.1 지원 미디어

- 이미지 (JPEG · PNG · WebP · HEIC)
- 비디오 (MP4 · H.264/H.265)
- 오디오 (M4A · MP3 · OGG)
- 문서 (PDF · 기타 임의 바이너리)
- Voice message (M4A · Opus)

### 11.2 미디어 봉인 · 발송 절차

**Alice 가 파일 발송 시**:

```
STEP 1 · 미디어 키 생성
    media_key = crypto.getRandomValues(32)   // AES-256-GCM key
    media_nonce = crypto.getRandomValues(12) // 봉투당 유일

STEP 2 · 파일 봉인
    // 파일 크기 padding · size hiding
    padded_plaintext = pad(file_bytes)
       // Padding: file_bytes || 0x80 || 0x00 × N
       //   where N chosen to hide exact size
       //   next multiple of · 예: 250 bytes bucket

    associated_data (AD) = message_id || content_type || original_size (8B big-endian)

    ciphertext = AES-256-GCM.encrypt(
        key = media_key,
        nonce = media_nonce,
        plaintext = padded_plaintext,
        aad = AD)

STEP 3 · 무결성 digest
    digest = SHA-256(ciphertext)   // 32B

STEP 4 · CDN 업로드
    upload_ticket = POST /media/upload_ticket
        { size, content_type }
        → { upload_url (signed · TTL 5분), attachment_id }
    HTTP PUT upload_url · body = ciphertext
        → CDN 저장 (server 이 · 봉인된 바이트만 봄)

STEP 5 · 메시지 봉투 안 내용
    inner_body = {
      type: "media",
      attachment_id: string,
      content_type: string,          // MIME
      original_size: integer,
      digest: bytes (32B),
      media_key: bytes (32B),
      media_nonce: bytes (12B),
      thumbnail: {                    // 옵션 · 작은 미리보기
        blob: bytes (봉인 안 · 저해상도),
        // 또는 별도 attachment 로 처리
      } | null,
      caption: string | null,         // 자막 · plaintext (봉투 안에서 봉인)
    }

STEP 6 · 봉투 발송 (§6.2 · §7.3 · Sealed Sender)
    plaintext = JSON.stringify(inner_body) → Double Ratchet · Sealed Sender
```

### 11.3 미디어 수신 · 복호 절차

**Bob 이 미디어 봉투 수신 시**:

```
STEP 1 · 봉투 복호 (Double Ratchet · Sealed Sender)
    inner_body = plaintext

STEP 2 · CDN 다운로드
    download_url = GET /media/download/{attachment_id}
        → signed URL (TTL 5분)
    HTTP GET download_url · body = ciphertext

STEP 3 · Digest 검증
    if SHA-256(ciphertext) != inner_body.digest:
        raise DigestMismatch  // 위조 · 손상 감지

STEP 4 · 복호
    AD = message_id || content_type || original_size
    padded_plaintext = AES-256-GCM.decrypt(
        key = inner_body.media_key,
        nonce = inner_body.media_nonce,
        ciphertext = ciphertext,
        aad = AD)
    if padded_plaintext == null:
        raise DecryptFail

STEP 5 · Padding 제거
    file_bytes = unpad(padded_plaintext)
       // Remove 0x80 || 0x00 × N suffix

STEP 6 · 로컬 저장
    SQLCipher · file_bytes 저장 (평문 · Phase 1 규율)
    또는 · 앱 sandbox 파일 (encrypted at rest OS 층)
```

### 11.4 서버 · CDN 규율

- CDN 은 봉인된 ciphertext 만 저장 · 절대 media_key 못 봄
- signed upload/download URL · TTL 5분 · 유출 방어
- attachment_id 는 랜덤 UUID · 열거 방어
- 저장 기간 · TTL 30일 (또는 정책) · 만료 자동 삭제
- 서버 로그 · attachment_id · sender/recipient · 접근 시각만 · 내용 못 봄

### 11.5 Thumbnail · Preview

- Full media 다운로드 전 · 저해상도 미리보기 필요
- 옵션 A · thumbnail 을 별도 봉투에 봉인 · 봉투 안 base64 (< 10KB)
- 옵션 B · thumbnail 도 CDN 업로드 · 별도 attachment_id · full size 는 별도

**Phase 1 정책**: 이미지 < 100KB 는 · 봉투 안 base64 · 그 외 CDN. Voice message · 항상 CDN (크기 클 수 있음).

### 11.6 Voice Message

- Opus 인코딩 (44.1 kHz · mono · 32kbps)
- 파형 (waveform) preview · 100 amplitudes · 봉투 안 포함
- 재생 · streaming 아님 · 전체 다운로드 후 재생 · Phase 1

### 11.7 크기 제한

| 종류 | 최대 크기 |
|---|---|
| 이미지 | 25 MB |
| 비디오 | 100 MB |
| 오디오 · Voice | 20 MB |
| 문서 | 100 MB |

- 크기 초과 시 · UI 에서 발송 차단 · 압축 옵션 제안

### 11.8 미디어 삭제 · 만료

- 유저 삭제: 앱 로컬 · 삭제 요청 서버에 · 서버가 CDN 에 · 삭제 트리거
- 자동 만료: CDN TTL 30일 후 · 앱은 저장된 media_key 로 · 실패 시 · UX "만료됨"
- 오프라인 유저 · 배송 큐: 30일 안에 접속 못 하면 · 놓침

---

## 12. Wire Format

### 12.1 인코딩

- **Protobuf** 또는 · **JSON with base64** · 결정 필요
- Signal 은 Protobuf · 성능 · 크기 우수
- **Phase 1 결정**: Protobuf · schema 명확 · Golden vector 재활용

**Open Question**: JSON 임시 프로토타입 → Protobuf 최종 · 결정.

### 12.2 Envelope Version

```
outer_envelope 첫 바이트:
  0x01 = signal_normal_v1 (Phase 1 규격 · 이 문서)
  0x02 = signal_normal_v2 (미래)
  ...
```

- **비밀 채팅 봉투** · 다른 wire version · 서로 침범 안 함

### 12.3 Outer Envelope Schema

```protobuf
syntax = "proto3";
package binu.e2ee.v1;

message OuterEnvelope {
  uint32 version = 1;                 // 0x01 = signal_normal_v1
  string recipient_id = 2;
  uint64 timestamp = 3;
  bytes  message_id = 4;              // 16B UUID
  bytes  encrypted_sender_cert = 5;   // ECIES (§8.3)
  bytes  inner_envelope = 6;          // Bytes (§12.4)
  optional bytes delivery_token = 7;  // (§8.5)
}
```

### 12.4 Inner Envelope Schema

```protobuf
message InnerEnvelope {
  oneof kind {
    OneToOnePayload one_to_one = 1;
    GroupPayload   group = 2;
  }
}

message OneToOnePayload {
  // First message (X3DH):
  optional bytes ek_pub = 1;                    // 32B
  optional uint32 one_time_prekey_id = 2;

  // All messages:
  bytes  dh_pub = 3;                            // 32B
  uint32 previous_counter = 4;
  uint32 message_number = 5;
  bytes  ciphertext = 6;                        // includes GCM tag
}

message GroupPayload {
  string group_id = 1;
  string sender_id = 2;                          // sealed sender 는 sender_id 별개로 봉투에 포함 (recipient 는 필요)
  uint32 message_number = 3;
  bytes  ciphertext = 4;
  bytes  signature = 5;                          // 64B Ed25519
}
```

### 12.5 Prekey Bundle Schema

```protobuf
message PreKeyBundle {
  string user_id = 1;
  bytes  identity_pub = 2;               // 32B Ed25519
  bytes  signed_prekey_pub = 3;          // 32B X25519
  bytes  signed_prekey_signature = 4;    // 64B Ed25519
  optional bytes one_time_prekey_pub = 5; // 32B X25519
  optional uint32 one_time_prekey_id = 6;
  uint64 signed_prekey_timestamp = 7;
}
```

### 12.6 Media Body Schema

```protobuf
message MediaBody {
  string content_type = 1;
  uint64 original_size = 2;
  string attachment_id = 3;
  bytes  digest = 4;                     // 32B SHA-256
  bytes  media_key = 5;                  // 32B
  bytes  media_nonce = 6;                // 12B
  optional MediaThumbnail thumbnail = 7;
  optional string caption = 8;
}

message MediaThumbnail {
  bytes inline_blob = 1;                 // < 10KB · base64 in JSON
  uint32 width = 2;
  uint32 height = 3;
}
```

### 12.7 Sender Cert Schema

```protobuf
message SenderCert {
  string sender_id = 1;
  bytes  sender_identity_pub = 2;        // 32B Ed25519
  uint64 timestamp = 3;
  bytes  signature = 4;                  // 64B (over sender_id || sender_identity_pub || timestamp)
}
```

---

## 13. Server API

### 13.1 Identity · Prekey

```
POST /identity/register
  Body: { user_id, identity_pub: base64 }
  Response: 201 Created

POST /prekeys/upload
  Body: {
    signed_prekey_pub: base64,
    signed_prekey_signature: base64,
    signed_prekey_timestamp: timestamp,
    one_time_prekeys: [
      { id: int, pub: base64 },
      ...
    ]
  }
  Response: 201 Created · { one_time_prekey_count }

GET /prekeys/{user_id}
  Response: 200 OK
    { PreKeyBundle (§12.5) }
  또는 · 404 Not Found
  또는 · 429 Too Many Requests (rate limit)

POST /prekeys/replenish
  Body: { one_time_prekeys: [...] }
  Response: 201 Created

GET /prekeys/inventory
  Response: { one_time_count, signed_prekey_age_days }
```

### 13.2 Messages

```
POST /messages/send
  Body: { OuterEnvelope (§12.3) }
  Response: 200 OK
  또는 · 400 Bad Request (봉투 규격 오류)
  또는 · 403 Forbidden (delivery_token 없거나 무효)

WebSocket: /messages/subscribe
  Server → Client: 배송 이벤트
    { OuterEnvelope, delivery_receipt_id }
  Client → Server: acknowledgement
    { delivery_receipt_id }
  (수신 확인 후 · 서버 큐에서 삭제)

POST /delivery_tokens/issue
  Body: { for_user: string }
  Response: { token: string }
  (Bob 이 Alice 에게 발급)

POST /delivery_tokens/revoke
  Body: { token: string }
  Response: 200 OK
```

### 13.3 Groups (Normal Group)

```
POST /groups/create
  Body: {
    type: "normal_group",
    owner_id,
    initial_members: [user_id, ...]
  }
  Response: { group_id }

POST /groups/invite
  Body: { group_id, invitee_id }
  Response: 200 OK

POST /groups/leave
  Body: { group_id }
  Response: 200 OK

POST /groups/sender_key_dist
  Body: {
    group_id,
    envelopes: [
      { recipient_id, OuterEnvelope with sender_key_distribution inner }
    ]
  }
  Response: 200 OK

GET /groups/{group_id}/members
  Response: { members: [user_id, ...] }
```

### 13.4 Media

```
POST /media/upload_ticket
  Body: { size, content_type }
  Response: {
    attachment_id,
    upload_url: signed URL (TTL 5분)
  }

PUT {upload_url}
  Body: ciphertext (raw bytes)
  Response: 200 OK (CDN 응답)

GET /media/download/{attachment_id}
  Response: 307 Redirect
    Location: signed CDN URL (TTL 5분)

DELETE /media/{attachment_id}
  Response: 200 OK
```

### 13.5 유지 엔드포인트 (비밀 채팅용 · 지금 규율)

```
POST /wraps/upload                → 유지 · 지금 규율
GET  /wraps/{conversation}/{sender} → 유지
POST /module_status/on            → 유지
POST /module_status/off           → 유지
POST /attestation/register        → 유지
POST /groups/owner_sign           → 유지
```

**서버 규율**: `conversation.type` 필드로 dispatch. `normal` · `normal_group` → Signal API. `secret` · `secret_group` → 지금 API.

---

## 14. State Machine

### 14.1 Session 상태 전이 (1:1)

```
                ┌───────────────┐
                │   NoSession   │
                └───────┬───────┘
                        │ Alice: 첫 X3DH 발송
                        ↓
                ┌───────────────┐
                │ Initiating    │  Alice send · Bob 미응답
                └───────┬───────┘
                        │ Bob 응답 수신
                        ↓
                ┌───────────────┐
                │  Established  │  ← 주요 상태 · 대화 진행
                └───────┬───────┘
                        │ skipped max · gap · Safety 변경
                        ↓
                ┌───────────────┐
                │ Rekey Needed  │  ← UX 안내
                └───────┬───────┘
                        │ 사용자 확인 · 재수립 트리거
                        ↓
                    (NoSession · 재시작)
```

### 14.2 Message 발송 상태

```
Pending → Sending → Sent → Delivered → Read
      ↓         ↓
   Failed    Failed
```

- **Pending**: 로컬 큐 · WS 연결 대기
- **Sending**: 서버 전송 중
- **Sent**: 서버 200 OK · 큐 진입
- **Delivered**: 상대 앱 도달 · WS ack
- **Read**: 상대 화면 표시 · 옵션 (privacy 정책)

### 14.3 세션 재수립 트리거

| 트리거 | 대응 |
|---|---|
| skipped_max 초과 | UX 안내 · 재수립 승인 |
| 상대 identity 변경 (Safety Number 변화) | UX 경고 · 재수립 |
| 사용자 명시 요청 | 재수립 |
| 큰 gap (message_number 격차 > 100) | 자동 재수립 시도 |
| 세션 파일 손상 | 로그 · 재수립 |

---

## 15. Error Handling · Failure Modes

### 15.1 Fail-Closed 규율

- 서명 검증 실패 · 봉투 폐기 · 부분 처리 금지
- MAC 검증 실패 (AEAD tag) · 봉투 폐기
- 봉투 파싱 실패 · 폐기 · 로그
- Digest mismatch (미디어) · 폐기 · UX "손상됨"

### 15.2 Error 종류

```typescript
type CryptoError =
  | 'InvalidSignature'
  | 'DecryptFail'          // AEAD tag verify fail
  | 'DigestMismatch'       // 미디어 · digest 안 맞음
  | 'UnknownSender'        // 그룹 · seed 못 받음
  | 'SessionMissing'       // 아직 세션 없음
  | 'PrekeyExhausted'      // one_time_prekey 재고 소진
  | 'SkippedMaxExceeded'   // skipped keys 상한
  | 'InvalidWireFormat'    // 봉투 파싱 실패
  | 'IdentityMismatch'     // Safety Number 변경
  | 'SessionCorrupt'       // session_state 손상
  ;
```

### 15.3 재전송 · 재시도

- 네트워크 실패 · 지수 백오프 (1s · 2s · 4s · 8s · 16s · max 60s)
- 세션 실패 (SessionMissing 등) · 재수립 후 재시도
- 서버 5xx · 지수 백오프 · 최대 5회

### 15.4 UX 표시

- 발송 실패 · 메시지 옆 !⚠ 아이콘 · 탭 · 재시도
- 봉투 복호 실패 · 메시지 자리에 · "메시지를 열 수 없습니다" · 재수립 안내
- Safety Number 변경 · 배너 · 계속 확인 필요

---

## 16. Golden Vectors · CI 게이트

### 16.1 재활용 벡터 소스

- **Signal 공식**: `github.com/signalapp/libsignal-protocol-javascript/tree/master/test/vectors`
  - X3DH · Double Ratchet · Sender Keys 표준 벡터
- **Matrix Olm**: `github.com/matrix-org/olm/tree/master/tests/vectors`
- **@noble/curves 테스트 벡터**: primitive 층

### 16.2 자체 벡터 (BINU 규격 · info 문자열 등)

- Info 문자열 변경 · Prefix 규율 · 자체 벡터 생성 필요
- `docs/golden_vectors/` 저장 · JSON
- 생성 스크립트 · 재현 가능

### 16.3 CI Job

```yaml
crypto_golden_vectors:
  runs-on: ubuntu-latest
  steps:
    - name: Signal X3DH
      run: npm test -- src/crypto/normal/x3dh.golden.test.ts
    - name: Signal Double Ratchet
      run: npm test -- src/crypto/normal/double-ratchet.golden.test.ts
    - name: Signal Sender Keys
      run: npm test -- src/crypto/normal/sender-keys.golden.test.ts
    - name: BINU AEAD
      run: npm test -- src/crypto/normal/aead.golden.test.ts
    - name: BINU HKDF
      run: npm test -- src/crypto/normal/hkdf.golden.test.ts
    - name: Safety Number (Signal 5200-iter SHA-512)
      run: npm test -- src/crypto/normal/safety-number.golden.test.ts
    - name: Wire Format
      run: npm test -- src/crypto/normal/wire.golden.test.ts
    - name: Media Encryption
      run: npm test -- src/crypto/normal/media.golden.test.ts
    - name: Envelope Padding (Signal 160B multiple)
      run: npm test -- src/crypto/normal/padding.golden.test.ts
```

**규율**: 모든 벡터 · **100% 통과** · 하나라도 실패 시 · 머지 금지.

---

## 17. Security Considerations

### 17.1 위협 모델 (Phase 1)

| 위협 | 방어 | 미방어 |
|---|---|---|
| 서버 관계 그래프 은닉 | Sealed Sender (§8) | IP · 접속 timing correlation |
| 서버 MITM | Signed Prekey · Safety Number | TOFU · 최초 identity 검증 필요 |
| 메시지 내용 · 도청 | Double Ratchet AEAD | - |
| 신원 사칭 | Ed25519 identity · signed prekey | Keystore/Keychain 뚫림 시 (Phase 2) |
| 자기 폰 뺏김 | Keystore/Keychain 하드웨어 격리 · 백그라운드 잠금 | SQLCipher passphrase 뚫리면 대화 노출 (Phase 2 이중 봉인) |
| 상대 폰 뺏김 | 시그널과 동등 · 상대 SW 보안만 | 별도 방어 없음 (Phase 2 shared_seal_secret) |
| Forward Secrecy | Chain KDF forward | - |
| Post-Compromise Security | DH ratchet | 상대 응답 없으면 회복 불가 |
| 미디어 · 서버 노출 | 개별 봉인 · digest 검증 | CDN metadata (크기 · 접근 시각) |

### 17.2 자기 폰 · SQLCipher 층 뚫림 시

**Phase 1 방어 규율**:
- SQLCipher passphrase · PIN/생체 유도 · 폰 잠금 해제 필요
- 백그라운드 30초 자동 잠금 · 재진입 시 재인증
- `expo-screen-capture` · release 캡처 차단
- 앱 자동 백업 제외 (iCloud · Google Drive)

**여전히 취약**:
- SQLCipher passphrase 뚫리면 · 세션 · 히스토리 노출 → Phase 2 이중 봉인 대상

### 17.3 Identity 재발급 · Backup 정책

**Phase 1 정책**:
- **자동 백업 안 함** · 앱 재설치 시 identity 재발급 · 대화 이력 잃음
- 사용자 명시 backup 옵션 · 로컬 파일 export · 사용자 책임
- 시그널 · WhatsApp 도 유사 정책 (기기 이관 시 QR 대조 등)

**Open Question**: Multi-device (Sesame) 지원 시 · backup · sync 정책 재검토.

### 17.4 재전송 · Replay 방어

- Message_id UUID · 서버 중복 배송 방어
- Message_number 헤더 · 클라이언트 재전송 감지
- AD (associated data) · 봉투 재사용 감지 · 위조 방어

### 17.5 부적절 사용 방어

- Delivery_token · 스팸 방어 · Bob 이 회수 가능
- Rate limit · 서버 · IP · user 단위

### 17.6 Cryptographic Agility

- HKDF info 문자열 · v1 접미 · 규격 변경 시 · v2 로 · 하위 호환 유지
- Wire version 필드 · dispatch · 미래 확장 여지

### 17.7 Post-Quantum · PQXDH

- 후속 (M8+)
- 지금은 · X25519 · Ed25519 · 표준 규격 유지

---

## 18. Versioning · Compatibility

### 18.1 Wire Version

- Phase 1 · `signal_normal_v1`
- 미래 · `signal_normal_v2` · 하위 호환 규율

### 18.2 방 타입별 dispatch

- 서버 · 클라이언트 · `conversation.type` 필드 로 분기
- 봉투 첫 바이트 · version 필드 · 오류 방어

### 18.3 마이그레이션

- **Phase 1 배포 전** · 마이그레이션 규율 없음 (기존 유저 없음)
- Phase 2 배포 시 · 비밀 채팅만 · 별도 wire version 스위치

---

## 19. Terminology

| 용어 | 의미 |
|---|---|
| **Phase 1** | 일반 채팅 · 시그널 E2EE 이식 · 5-7개월 |
| **identity keypair** | Ed25519 · 유저당 하나 · 평생 |
| **prekey bundle** | 상대가 미리 서버에 올린 공개키 세트 (signed_prekey · one_time_prekey) |
| **signed prekey** | 회전 X25519 · 7일 · identity 로 서명 |
| **one-time prekey** | 1회용 X25519 · 100개 배치 |
| **X3DH** | Extended Triple Diffie-Hellman · 4개 DH · SK 도출 |
| **Double Ratchet** | root_key + chain_key + DH ratchet · 매 메시지 회전 |
| **Sender Keys** | 그룹 발신자별 KDF forward chain |
| **Sealed Sender** | 봉투 metadata 은닉 |
| **Safety Number** | 60자리 MITM 방어 대조 |
| **Deniability** | 개별 메시지 부인 가능성 |
| **Media Key** | 첨부 파일 개별 AES-256-GCM 키 |
| **Attachment ID** | CDN 저장 봉인 파일 식별자 |
| **Delivery Token** | Sealed Sender 배송 티켓 · 스팸 방어 |
| **AD (Associated Data)** | AEAD tag 에 포함되는 컨텍스트 |
| **fail-closed** | 검증 실패 시 · 부분 처리 금지 · 폐기 |

---

## 20. References

### 20.1 Signal Protocol 공식 문서

- **X3DH**: Marlinspike & Perrin, *"The X3DH Key Agreement Protocol"* (2016 · rev 2016-11-04)
  https://signal.org/docs/specifications/x3dh/
- **Double Ratchet**: Perrin & Marlinspike, *"The Double Ratchet Algorithm"* (2016)
  https://signal.org/docs/specifications/doubleratchet/
- **Sesame** (multi-device · 후속): https://signal.org/docs/specifications/sesame/
- **Sealed Sender**: https://signal.org/blog/sealed-sender/

### 20.2 Cryptographic Standards

- **RFC 7748** · Curve25519 · X25519
- **RFC 8032** · Ed25519 · EdDSA
- **RFC 5869** · HKDF
- **RFC 5116** · AEAD (AES-GCM)
- **NIST SP 800-38D** · AES-GCM

### 20.3 참고 구현

- **libsignal-protocol-javascript** · `github.com/signalapp/libsignal-protocol-javascript` (AGPLv3 · **참조만**)
- **Matrix Olm** · `github.com/matrix-org/olm` (Apache 2.0 · 참고 가능)
- **@noble/curves** · `github.com/paulmillr/noble-curves` (MIT · 사용)
- **@noble/hashes** · `github.com/paulmillr/noble-hashes` (MIT · 사용)
- **@noble/ciphers** · `github.com/paulmillr/noble-ciphers` (MIT · 사용)

### 20.4 관련 문서

- `_DESIGN_phase1_e2ee_signal_migration.md` · Phase 1 실행 설계
- `_DESIGN_pe2ee_signal_room_type_separation.md` · 전체 그림 (Phase 1 + Phase 2)
- `_ANALYSIS_signal_vs_binu_security_axes.md` · 9축 분석
- `_COMPARISON_binu_current_vs_pe2ee_signal_hybrid.md` · 비교

---

## 21. Appendix · 실장 체크리스트

### 21.1 M0-M1 · 준비 완료 조건

- [ ] Signal Protocol Whitepaper · 읽음 · 팀 공유
- [ ] Double Ratchet 논문 · 읽음
- [ ] `@noble/*` primitive 스택 결정 · 어댑터 설계
- [ ] Signal 골든 벡터 확보 · 파싱 스크립트
- [ ] AGPLv3 라이선스 회피 계획 · 문서화
- [ ] 이 문서 (`PROTOCOL_SPEC.md`) · 팀 리뷰 통과

### 21.2 M2 · 인터페이스 완료 조건

- [ ] `IdentityKeyProvider` 인터페이스 정의 · 리뷰
- [ ] `SessionStore` 인터페이스 정의 · 리뷰
- [ ] `EnvelopeCodec` 인터페이스 정의 · 리뷰
- [ ] Wire format Protobuf schema · 정의
- [ ] Golden vector 테스트 스캐폴딩 · CI 게이트 · 셋업
- [ ] AEAD · HKDF · 골든 벡터 · 통과

### 21.3 M3-M4 · X3DH + Double Ratchet 완료 조건

- [ ] Ed25519 identity · Keystore/Keychain · Android/iOS · 실기기 통과
- [ ] Prekey 등록 · 회전 · 배치 · 실기기 통과
- [ ] X3DH · Signal 골든 벡터 · 통과
- [ ] Double Ratchet · Signal 골든 벡터 · 통과
- [ ] Skipped keys · out-of-order · 실기기 통과

### 21.4 M5 · Sender Keys 완료 조건

- [ ] Per-member sender chain · 실장
- [ ] Seed 배포 · 1:1 세션 통해 · 실기기 통과
- [ ] 참가자 초대 · 탈퇴 · 재수립 · 통과
- [ ] 그룹 100명 · 실기기 통과

### 21.5 M6 · Sealed Sender + Safety Number 완료 조건

- [ ] ECIES 봉투 (encrypted_sender_cert) · 실장 · 통과
- [ ] Delivery token · 발급 · 회수 · 통과
- [ ] Safety Number · 60자리 · QR · UX 실기기 통과
- [ ] 서버 · 발신자 · 관계 그래프 못 봄 · 검증

### 21.6 M7 · 미디어 · 통합 · 배포 완료 조건

- [ ] 미디어 봉인 · CDN 업로드 · 실기기 통과
- [ ] 이미지 · 비디오 · 오디오 · 문서 · Voice · 각 종류 통과
- [ ] Thumbnail · Preview · 통과
- [ ] Digest 검증 · fail-closed · 통과
- [ ] **비밀 채팅 회귀 테스트 · 지금 규율 손상 여부 검증**
- [ ] 사양서 · 위협 모델 · 완성
- [ ] 배포 준비 · Store 등록 · CI/CD

---

_문서 끝. 다음 단계: THREAT_MODEL.md 초안 · M0 착수._
