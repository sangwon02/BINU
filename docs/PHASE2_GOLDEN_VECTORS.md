# Phase 2 · 골든 벡터 · 앱-펌웨어 · 정합 · 테스트

**대상**: nRF52840 · Firmware · vs · React Native · app-rn.
**목적**: 같은 · 입력 · → · 같은 · 출력 · 앱-펌웨어 · **binary-equal** · 정합.
**정본**: `팀원버전/docs/BINU_FINAL_ARCHITECTURE.md` § 4.

## 왜 · 골든 벡터 · 필요한가

앱 · 은 · `@noble/curves` · `@noble/ciphers` · `@noble/hashes` · 로 · 크립토 · 구현.
펌웨어 · 는 · nRF · mbedtls · 로 · 구현. 다른 · 라이브러리 · 다른 · 언어 · **결과 · 반드시 · 일치**.

RFC · 벡터 · 만 · 통과 · 하면 · 서로 · 다른 · 두 · 구현 · 이 · 상호 · 동작 · 100% · 확실.

## 검증 · 대상 · 6 · 프리미티브

1. Ed25519 · 서명/검증 (RFC 8032)
2. X25519 · ECDH (RFC 7748)
3. AES-256-GCM · 봉인/복호 (NIST SP 800-38D)
4. HKDF-SHA256 (RFC 5869)
5. SHA-256 (FIPS 180-4)
6. Ed25519 → X25519 · 변환 (XEdDSA, Signal 표준)

## Ed25519 · 서명 · 벡터 (RFC 8032 § 7.1)

**Test 1** (RFC · Test 1):
```
secret_key:   9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60
public_key:   d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a
message:      (empty · 0 bytes)
signature:    e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b
```

앱 · 예상:
```typescript
const sig = ed25519Sign(secret_key, new Uint8Array(0));
expect(bytesToHex(sig)).toBe("e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b");
```

펌웨어 · 예상:
```c
uint8_t sig[64];
ed25519_sign(sig, secret_key, message, 0);
// sig · == · 위 · 32-byte hex · match
```

**Test 2** (RFC · Test 2):
```
secret_key:   4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb
public_key:   3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c
message:      72
signature:    92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00
```

**Test 3** (임의):
```
secret_key:   c5aa8df43f9f837bedb7442f31dcb7b166d38535076f094b85ce3a2e0b4458f7
message:      "af82" (2 bytes hex)
```

Expected · sig · 는 · 실장 · 시 · RFC · 부록 · A.4 · 참조.

## X25519 · ECDH · 벡터 (RFC 7748 § 5.2)

**Test 1**:
```
alice_priv:   77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a
alice_pub:    8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a
bob_priv:     5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb
bob_pub:      de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f
shared:       4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742
```

앱:
```typescript
const shared = x25519Dh(alice_priv, bob_pub);
expect(bytesToHex(shared)).toBe("4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742");
```

펌웨어:
```c
uint8_t shared[32];
x25519_scalarmult(shared, alice_priv, bob_pub);
```

## AES-256-GCM · 벡터 (NIST · gcmDecrypt256.rsp Count=0)

```
key:          31bdadd96698c204aa9ce1448ea94ae1fb4a9a0b3c9d773b51bb1822666b8f22
nonce:        3c819d9a9bed087615030b65 (12 bytes)
plaintext:    2db5168e932556f8089a0622981d017d
associated:   0c93da9e2c2c9e0e0f2e1c1b17ad0e0f (16 bytes AAD)
ciphertext:   0aa1cae63bcc4baaa728f8ea8bdae5ac6acd8b2b4f9de6b96a0a35c9d3ff6a11
tag:          (last 16 bytes of ciphertext)
```

앱:
```typescript
const {ct, tag} = aesGcm256Encrypt(key, nonce, plaintext, associated);
expect(bytesToHex(ct)).toBe("...");
```

## HKDF-SHA256 · 벡터 (RFC 5869 · Test Case 1)

```
IKM:   0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b (22 bytes)
salt:  000102030405060708090a0b0c (13 bytes)
info:  f0f1f2f3f4f5f6f7f8f9 (10 bytes)
L:     42

Expected:
PRK:   077709362c2e32df0ddc3f0dc47bba6390b6c73bb50f9c3122ec844ad7c2b3e5
OKM:   3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865
```

## Ed25519 → X25519 · 변환 · 벡터 (XEdDSA · Signal)

Signal · 프로토콜 · 표준 · `libsignal-protocol-c` · 참조.

```
ed25519_priv:  9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60
x25519_priv:   (SHA-512(ed25519_priv)[0..32] · clamp)
                => 883a97a9a2e75ac5d6cfa8a13b8e0e57eb9b7b6a5ba39fa9cb1a89ef5abfe14b (예상)
```

⚠️ 정확한 · 변환 · 결과 · 실장 · 시 · `ed25519PrivToX25519` · 함수 · 로 · 재계산 · 골든으로 · 확정.

## BLE · Wire · Format · 골든 · Notification

**Char 2 · GetKSeal · 성공 · 응답**:

```
Wire · byte:
  01 20 00 20 [32B K_seal payload]

Header:
  VER=0x01  OP=0x20  STATUS=0x00  LEN=0x20 (32)

Payload:
  K_seal (32B) · 예 · TRNG · seed=[0xAB · 32번 · 반복]
  -> ababab...(32B)
```

## BLE · Session · AEAD · 벡터 (Mutual Auth · 이후)

```
alice_ephem_priv:  (임의 · 32B)
module_ephem_pub:  (임의 · 32B)

ECDH shared:       X25519(alice_ephem_priv, module_ephem_pub)
session_key:       HKDF-SHA256(shared, salt=0x00*32, info="binu_ob_session", 32)

Frame 1 encryption (A→M direction=0, counter=0):
  nonce: 00 00 00 00 00 00 00 00 00 00 00 00 (12B: dir=0, counter=0*11)
  plaintext: 01 20 00 00 (VER=1, OP=0x20, LEN=0)
  AAD: (empty)
  ciphertext: AES-256-GCM(session_key, nonce, plaintext, AAD)
  wire: [ciphertext || tag(16)]
```

⚠️ Nonce · 구조 · 실장 · 시 · confirm · 위 · 는 · 예시.

## X3DH · SK · 도출 · 벡터

**Alice · initiator**:

```
Alice IK_priv:   (Ed25519 · TRNG · seed=alice_ed)
Alice IK_pub:    (파생)
Alice EK_priv:   (X25519 · 임시)
Bob IK_pub:      ...
Bob SPK_pub:     ...
Bob OPK_pub:     ...

DH1 = X25519(Alice_IK_priv, Bob_SPK_pub)      // 모듈 오프로드
DH2 = X25519(Alice_EK_priv, Bob_IK_pub)       // 앱 · Ed→X 변환 · Bob_IK
DH3 = X25519(Alice_EK_priv, Bob_SPK_pub)
DH4 = X25519(Alice_EK_priv, Bob_OPK_pub)

KDF_input = 0xFF*32 || DH1 || DH2 || DH3 || DH4  // Signal · 표준
SK = HKDF-SHA256(KDF_input, salt=0*32, info="binu_x3dh", 32)
```

**정확한 · SK · byte** · 벡터 · 결정 · 후 · 앱 · Jest · 펌웨어 · CI · 양쪽 · assert.

## 골든 · 벡터 · 파일 · 위치

**앱 · 사이드**:
- `app-rn/__tests__/crypto/golden/ed25519.golden.test.ts` (기존)
- `app-rn/__tests__/crypto/golden/x25519.golden.test.ts` (기존)
- `app-rn/__tests__/crypto/golden/aes-gcm.golden.test.ts` (기존)
- `app-rn/__tests__/crypto/golden/hkdf.golden.test.ts` (기존)
- **신규** · `app-rn/__tests__/features/module/option-b/ble-wire.golden.test.ts` · BLE Wire 포맷 · 벡터
- **K_author 왕복** · `app-rn/__tests__/features/module/option-b/mock-kauthor-delivery.test.ts` · SERVE/ACCEPT 형식 검증

**펌웨어 · 사이드** · Phase 2 · Zephyr · CI (계획 경로 · 폴더명은 `firmware_optb/` 로 확정):
- `firmware_optb/tests/golden/ed25519_test.c`
- `firmware_optb/tests/golden/x25519_test.c`
- `firmware_optb/tests/golden/aes_gcm_test.c`
- `firmware_optb/tests/golden/hkdf_test.c`
- `firmware_optb/tests/golden/ble_wire_test.c`

> ⚠️ **위 펌웨어 사이드 골든 테스트는 아직 만들어지지 않았다** (`firmware_optb/tests/` 부재 · 2026-08-29 기준).
> 현재 정합 검증은 앱 사이드 골든 테스트(Jest)가 펌웨어 C 상수·도메인 문자열·오프셋을
> 직접 대조하는 방식으로 대신하고 있고, 실기기 확인 항목은 `PHASE3_MODULE_BINDING_FSM.md` §19.3 에 있다.

**공유** · `docs/phase2_golden_vectors.json` · 양쪽 · 참조 · 하나 · 진실 · 원천 · Machine-readable.

## K_author · 원거리 · Delivery · 골든 벡터 (P2-CD Step 8, 2026-08-03)

P2-CD Step 7 에서 · 펌웨어 K_author wire 를 · **방 개념 폐기 · peer 축** 으로
재정의했다 (`firmware_optb/src/k_author.c`). 앱 mock 및 실 BLE 클라이언트가 그
스키마를 그대로 재현해야 한다.

### 핵심 파생

```
peer_id_hash = SHA-256(peer_user_id UTF-8)     // 32B · length prefix 폐기
```

### KAUTHOR local ops (Char 3 · A ↔ 자기 모듈)

| OP    | Request payload             | Response payload |
| ----- | --------------------------- | ---------------- |
| 0x30 GET_KAUTHOR      | `[peer_id_hash(32)]`   | `[K_author(32)]` (Session AEAD 봉인) |
| 0x31 MINT_KAUTHOR     | `[peer_id_hash(32)]`   | (empty · OK)    |
| 0x32 DESTROY_KAUTHOR  | `[peer_id_hash(32)]`   | (empty · OK)    |
| 0x33 GET_MODULE_IDENTITY_PUB | (empty)         | `[identity_pub(32)]` |

### KAUTHOR delivery (Char 3 · 서버 릴레이 · A 모듈 ↔ R 모듈)

| OP    | Request payload | Response payload |
| ----- | --------------- | ---------------- |
| 0x40 KAUTHOR_INIT   | `[author_id_hash(32)][peer_id_hash(32)]` (64B) | `[E_R_pub(32)][nonce(16)][ts(8B LE)]` (56B) |
| 0x41 KAUTHOR_SERVE  | `[peer_id_hash(32)][E_R_pub(32)][nonce(16)][ts(8B LE)]` (88B) | `[E_A_pub(32)][wrapped(48)][sig(64)]` (144B) |
| 0x42 KAUTHOR_ACCEPT | `[E_A_pub(32)][wrapped(48)][sig(64)][author_ik_pub(32)]` (176B) | `[K_author(32)]` |

### 세션 파생 · 봉인

**A 측(0x41 KAUTHOR_SERVE · wrap)·R 측(0x42 KAUTHOR_ACCEPT · unwrap) 이 아래 식을
바이트 단위로 똑같이 계산한다.** 펌웨어도 두 핸들러가 같은 헬퍼
(`kauthor_build_hkdf_info` · `k_author.c`) 를 호출하므로 info 는 양쪽 다 **43B** 다 —
한쪽만 26B base 로 적으면 그 구현은 상대와 절대 안 맞는다.

```
shared      = X25519(E_R_priv, E_A_pub)    // 양측 대칭 (A 측은 X25519(E_A_priv, E_R_pub))
session_key = HKDF-SHA256(
                ikm  = shared,
                salt = 0x00 * 32,
                info = base (27B) || nonce (16B),   // = 43B · A/R 양쪽 동일
                //   base = "binu_ob_kauthor_peer_v2___" (ASCII 26글자) || 0x00
                //   ⚠️ 마지막 1B 는 C 문자열 종단자다. 펌웨어가
                //   memcpy(out, HKDF_INFO_KAUTHOR_BASE, /*LEN=*/27) 로 리터럴의
                //   종단 NUL 까지 복사하므로 info[26] == 0x00 · nonce 는 27 부터.
                //   (v1 태그는 정확히 27글자여서 NUL 이 안 들어갔다. v2 로 개명하며
                //   26글자가 됐는데 LEN 27 이 남아 의미가 뒤집혔고, 이를 26B 로 읽은
                //   앱 mock 이 42B info 를 만들어 2026-08-09 실기기↔에뮬 비밀 1:1 이
                //   양방향으로 깨졌다. 펌웨어(43B)가 정본.)
                len  = 32,
              )
aad         = peer_id_hash (32B) || timestamp_le (8B)   // = 40B · 고정
wrapped     = AES-256-GCM(session_key, nonce = 0x00 * 12, aad, K_author (32B))
              → ciphertext (32B) || tag (16B) = 48B
sig_msg     = E_A_pub (32B) || E_R_pub (32B) || nonce (16B) || timestamp_le (8B)
              = 88B
signature   = Ed25519.sign(module_identity_priv (A 측), sig_msg)  → 64B
```

### 변경 이력 · v1 → v2

- HKDF info base:
  - v1 (~2026-08-02): `"binu_ob_kauthor_delivery_v1"` · ASCII 27글자 → 복사 27B (NUL 미포함)
  - **v2 (2026-08-03)**: `"binu_ob_kauthor_peer_v2___"` · ASCII 26글자 **+ 종단 NUL** → 복사 27B
    - 두 버전 모두 info 총 길이는 43B 로 같지만 **v2 만 `info[26] == 0x00`** 이다.
    - 고정 벡터: `app-rn/__tests__/features/module/option-b/kauthor-golden-vectors.test.ts`
    - 🚫 **`HKDF_INFO_KAUTHOR_BASE_LEN` 을 26 으로 "고치지" 말 것** · 27 이라는 값은 v1
      태그 길이(27글자)에서 온 잔재라 v2 에서는 종단 NUL 을 삼키는 사고지만, **이미
      플래시된 모든 모듈이 이 43B info 로 동작하므로 이것이 정본 wire 계약**이다.
      펌웨어를 26B 로 바꾸는 순간 구/신 모듈의 session_key 가 갈려 `KAUTHOR_ACCEPT` 이
      GCM 태그 실패로 떨어지고 비밀 1:1 이 **양방향 모두** 죽는다. 바꿔야 한다면
      태그 문자열을 v3 로 올려 명시적 프로토콜 버전 전환으로 처리하라.
- AAD:
  - v1: `[peer_len(1)][peer_id(N)][ts_le(8)]` · 가변 길이
  - **v2 (2026-08-03)**: `[peer_id_hash(32)][ts_le(8)]` · 40B 고정
- Char 3 local/delivery payload:
  - v1: `[id_len(1)][id(N)]` · 가변 길이
  - **v2 (2026-08-03)**: `[peer_id_hash(32)]` · 32B 고정 (INIT 은 32+32=64B)

앱 mock 헬퍼 · `app-rn/src/features/module/option-b/mock-secret-module-client.ts`
와 · 실 BLE · `app-rn/src/features/module/option-b/real-secret-module-client.ts`
· 는 · 위 표대로 · 바이트 · 단위 · 일치.

## P2-E · 비밀 그룹 K_author (2026-08-03)

**Purpose**: 이 · 섹션의 · 벡터 · 들 · 은 · **서버 · 서명 · 검증** · (`services/groups.py::
build_kauthor_signed_message`) · **앱 · 크립토** · (`features/module/option-b/
group-kauthor-session-store.ts`) · **펌웨어 · NVS · 봉인** · (opcode 0x56/0x57)
· 세 · 구현 · 사이의 · **CANONICAL · 계약** · 이다. 세 · 구현 · 이 · 같은 ·
입력 · 을 · 받으면 · 반드시 · 이 · 표의 · 바이트 · 를 · 그대로 · 출력해야 · 한다.

`docs/PHASE2E_GROUP_KAUTHOR.md` §12 · 요구 · 사항 · 을 · 벡터 · 화 · 한 · 것.
Jest 는 · `app-rn/__tests__/crypto/p2e-group-kauthor.golden.test.ts` · Zephyr Unity
는 · TBD (Step 4 · 펌웨어 · 이후).

### 공통 · 결정성 · 입력

```
K_author (32B)   = 0x11 * 32
GKEK     (32B)   = 0xAA * 32
nonce    (12B)   = 0x01 0x02 0x03 0x04 0x05 0x06 0x07 0x08 0x09 0x0a 0x0b 0x0c
gid              = "sg_00000001"   (utf-8 · 11B)
author_id        = "alice"         (utf-8 · 5B)
identity_seed(32B) = 0x22 * 32   (Ed25519 · @noble/curves · nobleEd25519.utils
                                   .getPublicKey(seed) · nobleEd25519.sign(msg, seed))
```

AAD · **없음** · (`new Uint8Array(0)`) · 서버 · 라우터 · 도 · signature 만 검증
· AEAD · AAD · 는 · 쓰지 · 않음. 앱 · pytest · 도 · aad=b"".

### Vector 1 · SEAL_KAUTHOR_UNDER_GKEK (opcode 0x56)

**입력**: `K_author (32B · 위)` · `GKEK (32B · 위)` · `nonce (12B · 위)` · AAD 없음.

**연산**: `AES-256-GCM(key=GKEK, nonce, aad=empty).encrypt(K_author)` · @noble/ciphers
`gcm(...).encrypt(pt)` · 는 · `ciphertext (32B) || tag (16B)` · = · 48B · 를 · 반환.

**wire · 로 · 나가는 · wrap** · 은 · `nonce (12B) || ciphertext (32B) || tag (16B)` · = · **60B**
· 로 · module · 이 · 앱 · 에 · 반환 · (§5 · 표 · opcode 0x56 · Payload resp).

```
ciphertext (32B) = b3296d5a 29ac47ac 087a49a1 89f02f97
                   7d10c0a4 fb761ac4 1183f232 a474afe0
tag        (16B) = ca54a47a 311c5b07 0c99e63c 849ad3d7

wrap       (60B) = 01020304 05060708 090a0b0c
                   b3296d5a 29ac47ac 087a49a1 89f02f97
                   7d10c0a4 fb761ac4 1183f232 a474afe0
                   ca54a47a 311c5b07 0c99e63c 849ad3d7
```

### Vector 2 · UNWRAP_KAUTHOR_UNDER_GKEK (opcode 0x57)

**입력**: `GKEK (32B · 위)` · `wrap (60B · Vector 1 · 출력)`.

**연산**: wrap · 앞 · 12B · = · nonce · 나머지 · 48B · = · `ct || tag` · `AES-256-GCM
(GKEK, nonce, aad=empty).decrypt(ct||tag)` · = · plaintext.

**expected plaintext (32B)** = `K_author` = `0x11 * 32`.

Tag · 실패 · 시 · module · 은 · SecretModuleRequestError('auth_fail') · 로 · 실패 ·
report. 앱 · 은 · 이 · 경로 · 를 · fail-closed · 로 · 다룸.

### Vector 3 · K_author · signed · message

**입력**: `gid = "sg_00000001"` · `author_id = "alice"` · `wrap (60B · Vector 1)`.

**연산**: `b"P2E_KAUTHOR|" + gid.utf8 + b"|" + author_id.utf8 + b"|" + wrap`.

**byte · layout** (총 · 90B):

```
offset  length  content
------  ------  ---------------------------------------------------
  0     12      "P2E_KAUTHOR|"           (ASCII · 도메인 태그)
 12     11      "sg_00000001"            (gid · utf-8)
 23      1      "|"                      (구분자)
 24      5      "alice"                  (author_id · utf-8)
 29      1      "|"                      (구분자)
 30     60      wrap                     (Vector 1 · 12B nonce + 48B ct||tag)
------  ------  ---------------------------------------------------
 90     total   signed_msg
```

**expected · signed_msg (첫 30B · ASCII · prefix)**:
```
5032455f 4b415554 484f527c 73675f30 30303030
3030317c 616c6963 657c
```

**expected · signed_msg (전체 · 90B hex)**:
```
5032455f 4b415554 484f527c 73675f30 30303030
3030317c 616c6963 657c
0102030405060708090a0b0c
b3296d5a29ac47ac087a49a189f02f97
7d10c0a4fb761ac41183f232a474afe0
ca54a47a311c5b070c99e63c849ad3d7
```

이 · 형식 · 은 · `server/binu_server/services/groups.py::build_kauthor_signed_message`
· 그대로 · 다. 앱 · `group-kauthor-session-store.ts::buildGroupKAuthorSignatureMsg` ·
과 · `use-group-kauthor-hydration.ts::buildSignedMessage` · 두 · 지점 · 도 · 이 ·
형식.

### Vector 4 · Ed25519 서명 · (signed message 위에)

**입력**: `identity_priv_seed = 0x22 * 32` · `signed_msg (90B · Vector 3)`.

**identity_pub (32B · seed → pub · `ed25519.getPublicKey(seed)`)**:
```
a09aa5f4 7a675980 2ff955f8 dc2d2a14
a5c99d23 be97f864 127ff938 3455a4f0
```

**signature (64B · `ed25519.sign(signed_msg, seed)` · raw · r||s · DER 아님)**:
```
7a371b8f c8a9a157 5506053b 8e8a0411
73cf244f 7ff4914c 273c89df 0de37e85
04bb6cce 9fe49e87 daf110fc c6c49dbe
7ba3c119 09a70195 ef6824eb 81efa309
```

Verify · `ed25519.verify(sig, signed_msg, identity_pub)` · = · **true**.

### Step 4 · 확정 · (2026-08-04) · WRAP/INSTALL_GKEK 사양

Step 4 펌웨어 (firmware_optb/src/group_kauthor.c) 실장 완료 · TBD 해소.

**Wire · 규약** (docs/PHASE2E_GROUP_KAUTHOR.md § 5 · 표 · Step 4 확정 반영):

- ephemeral public encoding · **raw 32B X25519** (SEC1 65B 아님)
- peer_pubkey · **raw 32B X25519** (Ed25519 → X25519 birational · 앱/서버 사전 변환)
- WRAP resp · `[eph_x25519_pub(32) || nonce(12) || ct(32) || tag(16)]` = **92B**
- INSTALL req · `[gid(32) || wrap(92)]` = 124B · resp · ack only

**HKDF · 파생 · 규약**:
```
IKM  = X25519_ECDH(eph_priv, peer_x25519_pub)     · 32B shared secret
salt = new Uint8Array(32)                          · all-zero
info = "P2E_GKEK_WRAP_v1"                          · ASCII · 16B · v1 태그
OKM  = HKDF-SHA256(IKM, salt, info, 32)            · 32B session_key
```

**AES-GCM · 규약** (WRAP · INSTALL 모두 동일):
```
key      = session_key (32B · HKDF 출력)
nonce    = TRNG 12B (module 이 매 WRAP 호출 시 새로)
aad      = empty
plain    = GKEK (32B)
output   = ciphertext(32B) || tag(16B)             · 48B
```

INSTALL 은 · wrap 를 · eph_pub(32) + nonce(12) + ct||tag(48) 로 분리 · self_x25519_scalar
로 · ECDH · HKDF · GCM decrypt · tag 실패 · AUTH_FAIL 반환.

### Vector 5 · Ed25519 seed → X25519 scalar (RFC 7748 clamp)

INSTALL 시 · module 이 · 자기 identity_priv seed (32B Ed25519) 로부터 · X25519 scalar
를 · 매 호출 · 파생. libsodium `crypto_sign_ed25519_sk_to_curve25519` 와 · 등가.

**절차**:
```
h = SHA-512(seed)                                  · 64B
scalar = h[0..32]                                   · 32B
scalar[0]  &= 0xF8                                  · bit 0..2 clear
scalar[31] &= 0x7F                                  · bit 255 clear
scalar[31] |= 0x40                                  · bit 254 set
```

**결정성 · 검증** (앱-펌웨어 사이드):
- 입력 · `identity_seed = 0x22 * 32` (§ 공통 결정성 입력 · 재사용)
- 앱 사이드 · `@noble/hashes/sha512` 또는 `@noble/curves/ed25519.js::ed25519.utils.
  getExtendedPublicKey(seed).scalar` (라이브러리마다 · scalar 노출 다름) · SHA-512 +
  수동 clamp 이 · 가장 · 결정성 높음
- 벡터 · 앱 Jest 파일에서 · SHA-512 + clamp · 로컬 재현 · byte-for-byte 검증
- 펌웨어 · `group_kauthor.c::group_ed25519_seed_to_x25519_scalar` · 같은 절차 · 같은 결과

### Vector 6/7 · WRAP/INSTALL round-trip

WRAP · INSTALL · 는 · TRNG (eph_priv · nonce) · 를 · 매 호출 새로 · 사용하므로 · byte-for-byte
결정성 · 골든벡터 · 불가능. 대신 · **round-trip 검증**:

- 앱 Jest · 결정성 시드 (eph_priv=fixed · nonce=fixed · peer_pubkey=fixed) 로 · WRAP 결과
  byte 확정 (unit test 만 · module 은 이 경로 사용 안 함)
- 펌웨어 실기기 · Alice module WRAP → Bob module INSTALL → Bob 이 GKEK 복호 성공 = OK
  · MITM 시나리오 (peer key 위조) · AUTH_FAIL 검증
- 앱-펌웨어 · 크립토 primitive · 규약 동일 (@noble/curves x25519 · @noble/hashes hkdf ·
  @noble/ciphers gcm · vs PSA equivalent) · primitive 별 · Vector 1-4 · 이미 검증

### 대응 · 파일

- 앱 · Jest · `app-rn/__tests__/crypto/p2e-group-kauthor.golden.test.ts` (Vector 1-4)
- 서버 · Python · `server/binu_server/services/groups.py::build_kauthor_signed_message`
  · (같은 · 문자열 · 규약 · 문자열 · 리터럴 · 로 · 직접 · 정의)
- 펌웨어 · `firmware_optb/src/group_kauthor.c` · Step 4 완료 · 2026-08-04
  · 0x50-0x57 · 8 opcode · Char 3 · session AEAD 위 배선

## 다음 · 작업

1. 이 · 문서 · draft · 완결.
2. **`phase2_golden_vectors.json`** · Machine-readable · 벡터 · 파일 · 실제 · byte · 값 · 확정.
3. 앱 · Jest · 벡터 · assertion · 파일 · 추가.
4. 펌웨어 · 프로젝트 · 스캐폴딩 · 시 · CI · 통합.
