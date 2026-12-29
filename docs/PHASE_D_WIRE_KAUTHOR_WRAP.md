# Phase D · Wire K_author 봉인 · 설계 사양

> **문서 상태**: draft v1 · 2026-08-05
> **스코프**: Signal ct_signal 위에 K_author 로 한 번 더 wire 봉인 · Race window 구조적 폐쇄
> **선행 문서**: `PHASE2_KAUTHOR_PROTOCOL.md` · `BINU_ARCHITECTURE.md`
> **의존**: Phase C 실기기 검증 통과 후 착수 (인프라 안정 상태)

---

## 목차

1. [동기 · 왜 필요한가](#1-동기--왜-필요한가)
2. [현재 설계 vs Phase D](#2-현재-설계-vs-phase-d)
3. [Wire 포맷 변경](#3-wire-포맷-변경)
4. [Send 경로](#4-send-경로)
5. [Recv 경로](#5-recv-경로)
6. [Pending Queue 자연 흡수](#6-pending-queue-자연-흡수)
7. [저장 층 · 변경 없음](#7-저장-층--변경-없음)
8. [마이그레이션 · 하드컷](#8-마이그레이션--하드컷)
9. [구현 단계](#9-구현-단계)
10. [테스트 · 골든 벡터](#10-테스트--골든-벡터)
11. [보안 분석](#11-보안-분석)

---

## 1. 동기 · 왜 필요한가

### 현재 설계의 Race Window

지금 `PHASE2_KAUTHOR_PROTOCOL.md §3.4` 에 정의된 recv 흐름:

```
1. Bob 폰: WS 로 ct_signal 수신
2. Bob 폰: Signal Double Ratchet 복호 → M_plaintext (앱 RAM 존재)
3. Bob 폰: K_author 캐시 lookup → 없음
4. Bob 폰: KAUTHOR_REQUEST 발송 → Alice 오프라인 → 응답 없음
5. Bob 폰: M_plaintext 를 어떻게 할지 불명확 (지금 코드에선 사실상 폐기)
```

**문제 지점** · Step 2 에서 평문이 이미 Bob RAM 에 생성됨. Alice 가 자석 뗀 상태에서 Bob 폰이 압수되면 · 그 순간 노출.

**추가 문제** · Signal Ratchet 상태는 recv 시 앞으로 감 · 되돌리기 불가 · Alice 복귀 후 재복호 불가능.

### F5-recipient 시나리오 예시

1. Alice 자석 붙임 · Bob 에게 메시지 전송 (Bob 오프라인)
2. Alice 자석 뗌 (귀가 · 취침 등)
3. Bob 자석 붙임 · 온라인 복귀
4. Bob 폰이 서버에서 큐 수신 → Signal 복호 → 평문 RAM 존재 (여기가 gap)
5. K_author 요청 → Alice 오프라인 → 실패
6. Bob 폰 압수 (RAM dump 가능한 순간)

---

## 2. 현재 설계 vs Phase D

### 절차적 방어 (현재) vs 구조적 방어 (Phase D)

| | 현재 | Phase D |
|---|---|---|
| Wire 형식 | ct_signal | **ct_double = AES-GCM(K_author, ct_signal)** |
| Bob recv 순서 | Signal decrypt 먼저 → K_author 조회 | **K_author 조회 먼저 → unwrap → Signal decrypt** |
| K_author 없을 때 | 평문 이미 생성됨 · 폐기 | **복호 시도 자체 안 함 · ct_double 보관** |
| Signal ratchet 상태 | 즉시 앞으로 감 | **K_author 있을 때만 앞으로 감** |
| Pending queue | 별도 배선 필요 (Task #95) | **자연 흡수** (ct_double 그대로 보관하면 됨) |
| 버그 저항성 | K_author 체크 실수 → 평문 노출 | **K_author 없으면 코드 흐름상 복호 불가** |

### 무엇을 지키고 무엇을 얻나

**유지**
- Signal Double Ratchet Forward Secrecy · 그대로
- Signal Post-Compromise Security · 그대로
- K_author 배급 프로토콜 · 그대로 (세션당 1회)
- 저장 층 SQLCipher · 그대로

**획득**
- F5-recipient race window · 구조적 폐쇄
- Pending queue 자연 흡수 · Task #95 별도 배선 불필요
- 버그 저항성 · K_author 체크 누락이 평문 노출로 이어지지 않음

**대가**
- Wire 포맷 변경 · 골든 벡터 재생성 · 프로토콜 문서 재작성
- Alice send 시 K_author 캐시 필요 (이미 필요한 것 · 실질 부담 X)

---

## 3. Wire 포맷 변경

### 현재 · ct_signal

```
[Signal Envelope · Double Ratchet 봉인]
  header (dhPub 32B || prevCounter 4B || msgNum 4B) || ciphertext + GCM tag
```

### Phase D · ct_double

```
[Outer · K_author 봉인]
  authorId (16B · Alice user_id hash) ||
  nonce (12B · TRNG) ||
  ct_signal_encrypted (= AES-256-GCM(K_author, ct_signal, aad=authorId||header_hash))
```

**주요 결정**

- **Outer AES-256-GCM key** · Alice K_author (32B)
- **Outer nonce** · TRNG 12B (매번 새로 · nonce 재사용 방지)
- **AAD** · authorId 16B · header_hash 32B (SHA-256 of inner Signal header) · integrity binding
- **authorId** · Bob 이 어떤 작성자의 K_author 로 unwrap 할지 결정하는 라우팅 정보 (평문)

### Envelope 버전 필드

기존 envelope 에 `version` 필드 추가 · `1` = 현재 · `2` = Phase D (ct_double)
버전 필드로 코덱 branch · 하드컷 (v1 지원 유지 안 함 · pre-production)

---

## 4. Send 경로

### Alice 1:1 send

```typescript
// 기존 (현재)
const ct_signal = ratchetSend(session, plaintext)
send(server, ct_signal)

// Phase D
const ct_signal = ratchetSend(session, plaintext)
const kAuthor = kAuthorSessionStore.getMyKAuthor(peerId)  // 자기 것 · 캐시
const ct_double = wrapWithKAuthor(kAuthor, ct_signal)
send(server, ct_double)
```

### 그룹 send

```typescript
// Sender Keys 로 그룹 봉인 후 · 자기 K_author 로 wrap
const ct_signal = groupEncrypt(senderKeyState, plaintext)
const kAuthor = kAuthorSessionStore.getMyGroupKAuthor(groupId)
const ct_double = wrapWithKAuthor(kAuthor, ct_signal)
send(server, groupId, ct_double)
```

### SKDM (Sender Key Distribution Message)

SKDM 도 K_author 봉인 · 일관성 유지. 그룹 마스터 키 배포 자체를 작성자 통제 하에 둠.

---

## 5. Recv 경로

### Bob 1:1 recv

```typescript
// 1. WSS 로 ct_double 수신
onSecretMessage(ct_double) {
  const authorId = ct_double.authorId
  const kAuthor = kAuthorSessionStore.lookup(authorId, peerId)
  
  if (!kAuthor) {
    // K_author 없음 · pending 큐에 ct_double 그대로 보관 (Signal ratchet 안 앞으로 감)
    pendingQueue.enqueue(authorId, ct_double)
    triggerKAuthorRequest(authorId)  // 재요청
    return  // 여기서 종료 · 평문 절대 안 만들어짐
  }
  
  // K_author 있음 · unwrap 후 정상 처리
  const ct_signal = unwrapWithKAuthor(kAuthor, ct_double)
  const plaintext = ratchetRecv(session, ct_signal)  // 여기서 ratchet 앞으로 감
  
  // 저장은 기존 방식 · K_author 로 재봉인해서 SQLCipher 에
  const ct_local = sealForStorage(kAuthor, plaintext)
  saveToDb(ct_local)
}
```

### K_author 도착 시 pending 큐 flush

```typescript
// K_author 배급 성공 시 (KAUTHOR_RESPONSE 처리 후)
onKAuthorReceived(authorId, kAuthor) {
  kAuthorSessionStore.cache(authorId, kAuthor)
  
  // pending 큐에서 이 작성자의 ct_double 전부 처리
  const queued = pendingQueue.drain(authorId)
  for (const ct_double of queued) {
    processInboundMessage(ct_double)  // 이제 unwrap 성공
  }
}
```

---

## 6. Pending Queue 자연 흡수

### 기존 계획 (Task #95) · 별도 배선

- Signal ciphertext 를 pending 에 보관
- K_author 도착 시 Signal decrypt + K_author seal + 저장
- Signal ratchet 상태 관리 복잡 (되돌릴 수 없음)

### Phase D · 자연 흡수

- ct_double 을 그대로 pending 에 보관 (파일 or RAM)
- K_author 도착 시 unwrap → Signal decrypt → 저장
- ratchet 상태 관리 자동 (K_author 없으면 recv 시도 자체 안 함)

**신규 파일** · `app-rn/src/features/module/option-b/ct-double-pending-store.ts`
- ct_double blob 저장 (authorId 별로 groupBy)
- flush(authorId) · 특정 작성자 K_author 도착 시 큐 배출
- TTL · 7일 (or 저장 공간 상한)
- 저장 위치 · SQLCipher 안 (K_seal 로 잠긴 채로) · 세션 재시작 시 유지

**Task #95 는 이 신규 파일 하나로 해결** · 대체됨

---

## 7. 저장 층 · 변경 없음

기존 대로:
- Bob 이 unwrap 성공 후 평문을 K_author 로 다시 봉인 (`ct_local`)
- messages.db 에 저장 · K_seal 파생 vault key 로 파일 봉인

Wire 봉인과 저장 봉인은 별도 · 독립. 각각 자기 용도.

---

## 8. 마이그레이션 · 하드컷

**결정** · Wire 포맷 v1 지원 유지 안 함 · v2 하드컷

**이유**
- 실기기 검증 통과 전 · 프로덕션 없음 · 마이그레이션 필요 없음
- 데이터 리셋 자유 (개발 데이터)
- v1/v2 병존은 복잡성만 증가 · 이득 없음

**배포 시점** · Phase D 완료 → 서버 재부팅 → APK 재빌드 → 두 폰 동시 설치 → 검증

---

## 9. 구현 단계

### Step D1 · Wire 코덱 확장 · 반나절

**파일**
- `app-rn/src/crypto/normal/envelope/signal-envelope-codec.ts` · v2 encode/decode
- `app-rn/src/crypto/normal/envelope/index.ts` · export

**작업**
- `encodeSignalEnvelopeV2(ct_signal, kAuthor, authorId)` → ct_double bytes
- `decodeSignalEnvelopeV2(ct_double, kAuthor)` → ct_signal
- Version field 처리 (v1 fallback 없이 v2 만)

**테스트** · Jest · 왕복 encode/decode · nonce 랜덤성 확인

### Step D2 · 1:1 Send 배선 · 반나절

**파일**
- `app-rn/src/features/module/option-b/use-secret-conversation.ts`

**작업**
- `sendSecretMessage` 함수에 K_author wrap 삽입
- Alice 자기 K_author lookup (없으면 mint · 이미 로직 있음)

**테스트** · 기존 Jest · wire 형식 v2 확인

### Step D3 · 1:1 Recv 배선 · 1일

**파일**
- `app-rn/src/features/chats/normal-message-ws.ts` (또는 별도 secret handler)
- `app-rn/src/features/module/option-b/ct-double-pending-store.ts` (신규)

**작업**
- 수신 handler · K_author 있으면 unwrap + Signal decrypt · 없으면 pending 큐
- pending 큐 · SQLCipher 저장 (K_seal 파생 vault key)
- KAUTHOR_RESPONSE 성공 시 pending flush hook

**테스트** · Jest · K_author 유무 두 경로 · pending flush · TTL 만료

### Step D4 · 그룹 Send 배선 · 반나절

**파일**
- `app-rn/src/features/chats/use-normal-group.ts` (sg_ 프리픽스 시)
- `app-rn/src/features/chats/normal-group-lifecycle-client.ts`

**작업**
- Sender Keys 봉인 후 · 자기 group K_author 로 wrap
- SKDM 도 wrap

### Step D5 · 그룹 Recv 배선 · 1일

**파일**
- `app-rn/src/features/chats/normal-group-ws.ts`

**작업**
- 위와 대칭 · K_author 조회 · unwrap · Sender Keys 복호

### Step D6 · 통합 테스트 · 1일

- Jest · 왕복 · pending · flush · TTL
- 골든 벡터 재생성 · `docs/PHASE2_GOLDEN_VECTORS.md` 업데이트
- typecheck · lint · jest · pytest 광역

### Step D7 · 문서 업데이트 · 반나절

- `PHASE2_KAUTHOR_PROTOCOL.md` §3.4 재작성 (recv 순서 뒤집기)
- `BINU_ARCHITECTURE.md` · Phase D 반영 (기능 A · 이중 봉인 순서 명확화)
- `PHASE2_BLE_WIRE_SPEC.md` · 변경 없음 (BLE 층은 무관)

### Step D8 · 실기기 재검증 · 반나절 (사용자)

- 4 채팅 유형 회귀
- **F5-recipient race 시나리오 신규 검증** · Alice 자석 off → Bob 온라인 → 평문 미생성 확인
- 자석 복귀 → pending flush → 자동 복원 확인

### 총 · 5-6일 개발 + 0.5일 사용자 검증

---

## 10. 테스트 · 골든 벡터

### Jest 신규

- `signal-envelope-codec.test.ts` · v2 왕복 · nonce 랜덤 · AAD binding
- `ct-double-pending-store.test.ts` · enqueue/drain · TTL · SQLCipher 저장
- `use-secret-conversation.test.ts` · v2 send · K_author 캐시 miss 시 mint
- `normal-message-ws.test.ts` · K_author 있/없 · pending 큐 · flush
- `use-normal-group.test.ts` · sg_ · v2 · SKDM wrap

### 골든 벡터 신규

- **ct_double 형식** · 알려진 K_author + ct_signal → 알려진 ct_double bytes
- **Wire round-trip** · Alice encode → Bob decode → 원본 일치
- **AAD binding** · header 변조 시 GCM auth 실패

`docs/PHASE2_GOLDEN_VECTORS.md` 에 새 섹션 추가.

---

## 11. 보안 분석

### 유지되는 방어

- **Signal Forward Secrecy** · 매 메시지 message_key 파괴
- **Signal Post-Compromise Security** · DH ratchet 시 root_key 갱신
- **K_author 배급 Forward Secrecy** · 세션당 임시 X25519 keypair
- **K_seal 저장 봉인** · SQLCipher · 모듈 없으면 못 엶

### 추가 방어

- **F5-recipient race window** · 구조적 폐쇄 · 평문 미생성
- **버그 저항성** · K_author 체크 실수해도 · 복호 함수가 실패 · 평문 노출 경로 없음

### 새로 신경 써야 할 것

- **Outer nonce 관리** · TRNG 12B · AES-GCM nonce 재사용 방지 (표준 실무 · 문제 없음)
- **AAD binding** · header 변조 감지 · GCM 자체 무결성 사용
- **authorId 위조** · 평문 라우팅 정보 · unwrap 실패 시 감지 (K_author 불일치)

### 새로운 취약점 없음

Wire 층에 봉인 한 겹 추가 · 모든 방어는 강화되거나 동일. 약화되는 지점 없음.

---

## 부록 A · 라이브러리 사용

- `@noble/ciphers/aes` · AES-256-GCM
- `@noble/hashes/sha256` · header hash for AAD
- 신규 라이브러리 도입 없음

---

## 부록 B · Task 매핑

- Task #95 · "Phase 3-2 Pending queue · locked UI · 미디어 확장" · **Phase D 로 통합 흡수**
- Task #134 · "Phase 8 Sealed Sender" · 독립 · Phase D 와 무관
- Task #155 · "single delivery dispatcher" · 독립 · 이후 리팩터

---

## 한 문장 요약

> **Signal ct_signal 위에 K_author 로 한 겹 더 봉인 · Bob 은 K_author 있어야만 unwrap 가능 · 결과 · Alice 오프라인 시 Bob 폰에 평문이 만들어질 수 없음 · Signal FS/PCS 그대로 유지 · Pending queue 자연 흡수 · 5-6일 개발 · 서버/펌웨어 무변경.**
