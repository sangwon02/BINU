# Envelope Schema · Phase 1 (2026-08-02)

**목적**: BINU · 정상/비밀 · 채팅 · 봉투 (Envelope) 계약 · Phase 8 · Sealed Sender · 무손실 · 확장 · 자리 · 확보.

**적용 범위**: 정상 1:1 · 정상 그룹 · 비밀 1:1. **비밀 그룹** 은 · Phase 2-E · 이관 (아래 로드맵 참조).

---

## 1. Envelope · 상위 · 개념

- **body 는 · 이미 · 봉인된 상태로 · 받는다** — `buildEnvelope` · 내부에서 · 봉인 · 안 함. 상위 · codec/sealer (SignalEnvelopeCodec · SealedSender · SenderKey) 가 · 만든 · 결과를 · `markSealed(...)` · 캐스트 · 후 · pass.
- **outer 는 · 봉투 · 라우팅 · 메타** — recipient · conversationId · deliveryToken · senderHint · kind · 서버는 · body 를 · 절대 · decode 하지 · 않음.
- **Sealed Sender (Phase 8) · 자리** — `senderHint` · 는 · UI/디버그 · 힌트 만 · 서버 · 인증 · 판단 · 절대 · 사용 안 함. Phase 8 이후 · 항상 · `null` · 통일.

---

## 2. Envelope · 필드 · 표

| 필드 | 타입 | 의미 | Phase 8 이후 |
|---|---|---|---|
| `recipient` | string | 수신자 · user_id (1:1) · 또는 · fan-out · 대상 · memberId (그룹) | 유지 |
| `body` (SealedBody) | Uint8Array (branded) | **이미 봉인된** · OuterEnvelope wire bytes | 유지 |
| `kind` | 'text' \| 'signal' \| 'author-key' \| 'media-ref' | 서버 · opaque 라우팅 · hint · 봉투 · decode 안 함 | 유지 (라우팅 · 최적화) |
| `conversationId` | string \| undefined | roomId opaque relay · 비밀은 · "r_xxxxxxxx" · 정상은 · undefined | 유지 |
| `deliveryToken` | Uint8Array \| undefined | Bob · Alice 에게 · 발급한 · 32B · opaque | 유지 |
| `senderHint` | string \| null | **UI/디버그 힌트만** · 서버 · 인증 · 절대 사용 안 함 | **NULL 통일** |

---

## 3. WS · frame · 필드 · 표

`normal-message-socket.ts` · `NormalDeliveryFrame` · `normal-message-ws.ts` · `wsMessageDeliveryEventSchema`.

| 필드 | 타입 | 의미 | 소비 계층 |
|---|---|---|---|
| `delivery_receipt_id` | string | 서버 · 발급 · UUID · ack 시 · 재사용 | 소켓 layer · ack |
| `envelope_base64` | string | OuterEnvelope wire · base64 | codec · decode |
| `conversation_id` | string \| null \| undefined | roomId · relay · null = 정상 · 값 있음 = 비밀 | 라우팅 · normal/secret store 분기 |
| `sender_hint` | string \| null \| undefined | UI 힌트 · 인증 판단 금지 | 미분류 (Phase 8 · 삭제 예정) |
| `kind` | string \| undefined | opaque · 라우팅 hint | 미분류 (Phase 2 · 라우팅 최적화 · 예정) |

---

## 4. 6개 · 필터 · 파일 · 흐름 · 표

Envelope · 필드 · 확장 시 · 아래 · 6개 · 계층 · 함께 · 점검 (참고: `MEMORY.md · project_ws_wrapper_filter_trap`).

| # | 계층 | 파일 | 역할 |
|---|---|---|---|
| 1 | **서버 · DB 모델** | `server/binu_server/db/normal_e2ee.py` · `MessageQueue` | 필드 · 저장 |
| 2 | **서버 · 요청 스키마** | `server/binu_server/schemas/normal_e2ee.py` · `MessageSendReq` | 필드 · 요청 · 검증 |
| 3 | **서버 · 라우터** | `server/binu_server/api/routers/normal_e2ee/messages.py` · `send_message` · `_drain_pending` · `_push_to_recipient` | 필드 · pass-through · WS · push · drain |
| 4 | **앱 · REST client** | `app-rn/src/features/chats/normal-message-api.ts` · `sendMessage` · `OutboundEnvelope` | request body · 구성 · 서버로 전송 |
| 5 | **앱 · WS · frame · 계약** | `app-rn/src/api/ws/normal-message-socket.ts` · `NormalDeliveryFrame` · `handleMessage` | wire → NormalDeliveryFrame · 정제 |
| 6 | **앱 · WS · 소비층** | `app-rn/src/features/chats/normal-message-ws.ts` · `wsMessageDeliveryEventSchema` · `DecodedNormalMessage` | zod 검증 · store 라우팅 |

---

## 5. 저장소 · 이원화 · 레거시 vs 신규

| 저장소 | 위치 | 용도 | 상태 |
|---|---|---|---|
| **레거시** · `outbound_messages` | 서버 · secret chat · 전용 | 비밀 채팅 · 이전 · path · (Signal 이전 · legacy) | Phase 2 · 이후 · 정리 예정 |
| **신규** · `normal_message_queue` (`MessageQueue`) | 서버 · normal_e2ee · Signal 계층 | 정상 · 비밀 (Slice 9 이후) · Signal Sealed Sender · queue | 정상+비밀 · 사용 중 |

**정상 vs 비밀 · 판별**: `conversation_id` 존재 · 여부.
- `null` / 미존재 → 정상 · `NormalSignalMessageStore` · 라우팅
- `"r_xxxxxxxx"` → 비밀 · `SecretSignalMessageStore` · 라우팅

---

## 6. Sealed Sender (Phase 8) · 확장 · 자리

**Phase 8 · 도입 시 · 변경**:
1. `EnvelopeInput.sender` · 필드 · **완전 · 제거** · `buildEnvelope` · 시그니처에서 · 삭제.
2. `Envelope.senderHint` · **항상 · null** · 클라이언트가 · 값을 · 넣더라도 · 서버가 · null 로 강제.
3. 서버 · `MessageQueue.sender_hint` · 및 · `MessageSendReq.sender_hint` · **NULL · 강제 · check constraint** · 추가 · 검토.
4. WS · `NormalDeliveryFrame.sender_hint` · 항상 · null · zod · schema · `z.null()` · 로 · 강화.
5. 발신자 · 신원 · 판단은 · **봉투 안 · Sealed Sender · Cert** · 만이 · 진짜 진실 · 원천.

**지금 · 계약**:
- 클라이언트 · sendMessage · `senderHint` · 미지정 · 시 · 서버로 · `null` · pass.
- 서버는 · 저장 · 하되 · **인증 · 라우팅 · 접근 제어 · 어느 · 경로 에도 · 사용 하지 · 않음** (주석 · 강제).

---

## 7. Phase 2-E · 비밀 그룹 · 전환 · 로드맵

**현재**: 비밀 그룹 · Legacy Sender Key · path · 사용 · (`SenderKeyDist` · `secretGroup*` · 테이블).
**목표**: 정상 그룹과 · 동일 · Signal Sender Keys wire · + · K_author · 이중 봉인 · 저장 · 로 · 통일.

| Sub-phase | 작업 | 파일 · 계층 |
|---|---|---|
| **2-E-a** | 서버 · `normal_message_queue` · 로 · 비밀 그룹 · 라우팅 · `conversation_id = "g_..."` · 통과 | 서버 · 라우터 · queue |
| **2-E-b** | 앱 · 비밀 그룹 · SenderKey 봉인 · Signal Codec 재사용 · K_author · secondary · 봉인 | app-rn · secret-group · codec |
| **2-E-c** | 저장소 · SecretSignalMessageStore · 비밀 그룹 · row · schema · 통일 | app-rn · store |
| **2-E-d** | 레거시 · SecretGroupSenderKey · path · deprecation · 마이그레이션 완료 후 · 삭제 | server · db · 정리 |

**타임라인**: Phase 2 · 3.5-4주 · 내 · Sub-phase 2-E 로 · 소화.

---

## 8. 개발 · 규율

1. **body 는 · 이미 · 봉인 · 상태** · `buildEnvelope` · 내부 · 봉인 · 절대 · 금지. `SealedBody` · 브랜딩 · 실수 방어.
2. **senderHint · 서버 · 인증 · 사용 · 금지** · 모든 · 계층 · 주석 · 강조.
3. **필드 · 확장 시 · 6개 · 계층 · 동시 · 점검** · 위 · 4장 · 표 · 참고.
4. **Phase 8 · 도입 시 · sender · 완전 · undefined · 통일** · `sender` · optional 을 · **제거** · 이후 · 봉투 스키마 · 재검토.
5. **conversation_id · 패턴 · 검증** · `^[rg]_[0-9a-f]{8,62}$` · 서버 · pydantic · 강제 · cross-store · 인젝션 · 방어.

---

## Appendix A · 이번 · Phase 1 · 실제 · 변경 · 파일

- 서버:
  - `server/binu_server/db/normal_e2ee.py` · `MessageQueue` · `sender_hint` · `message_kind` · 필드 · 추가.
  - `server/binu_server/schemas/normal_e2ee.py` · `MessageSendReq` · 동일 · 두 · 필드 · optional 추가.
  - `server/binu_server/api/routers/normal_e2ee/messages.py` · `send_message` · `_drain_pending` · pass-through.
- 앱:
  - `app-rn/src/crypto/envelope/build.ts` · 신설 · `buildEnvelope` · `SealedBody` · `markSealed`.
  - `app-rn/src/crypto/envelope/index.ts` · 신설 · barrel export.
  - `app-rn/src/features/chats/normal-message-api.ts` · `OutboundEnvelope` · `senderHint` · `kind` · 추가 · `sendMessage` · body · pass-through.
  - `app-rn/src/api/ws/normal-message-socket.ts` · `NormalDeliveryFrame` · `sender_hint` · `kind` · 추가 · handleMessage · 추출.
  - `app-rn/src/features/chats/normal-message-ws.ts` · `wsMessageDeliveryEventSchema` · optional · 두 · 필드 · 추가.

Phase 2 이후 · 상위 · 훅 (use-normal-conversation · use-normal-group · use-secret-conversation) · `buildEnvelope` · 실제 · 호출 지점 · 정리.
