# `crypto/normal` · Phase 1 · 일반 채팅 시그널 E2EE

> **스코프**: `conversation.type = "normal" | "normal_group"` 만.
> **비스코프**: 비밀 채팅 · 비밀 그룹 · 모듈 · BLE · 이 폴더 절대 손대지 않음.
> **관련 문서**:
> - `docs/PROTOCOL_SPEC.md` · 프로토콜 사양 (X3DH · Double Ratchet · Sender Keys · Sealed Sender · Safety Number · Deniability · Media)
> - `docs/THREAT_MODEL.md` · 위협 모델
> - `docs/_DESIGN_phase1_e2ee_signal_migration.md` · 실행 설계

## 규율

- **모듈 · BLE · nRF52840 · 이 폴더에서 절대 참조 금지**
- 크립토 값은 반드시 `Uint8Array` · 문자열 변환 금지 (T-APP-2)
- React state · zustand 스토어에 크립토 값 저장 금지
- 사용 즉시 `.fill(0)` zeroize
- Signal 규격 그대로 · info 문자열 · `binu-e2ee-*-v1` 접두
- 골든 벡터 100% 통과 · CI 게이트 · 하나라도 실패 시 머지 금지

## 폴더 구조

```
crypto/normal/
├── primitives/          @noble 어댑터 (Ed25519 · X25519 · SHA-256/512 · HKDF · AES-GCM)
├── identity/            IdentityKeyProvider · KeystoreIdentityProvider
├── x3dh/                X3DH 4개 DH · SK 도출 · 0xFF prefix
├── ratchet/             Double Ratchet · root · chain · message key
├── sender-keys/         그룹 sender chain · seed 배포
├── sealed-sender/       ECIES · encrypted_sender_cert · delivery token
├── safety-number/       5200-iter SHA-512 · 60자리 · QR
├── padding/             Signal 160B 배수 padding
├── media/               AES-GCM · CDN · digest 검증
├── session-store/       SessionStore · SqlcipherSessionStore
└── envelope/            EnvelopeCodec · Protobuf · SignalEnvelopeCodec
```

## Phase 2 대비 · 백엔드 스왑 인터페이스

`identity/` · `session-store/` · `envelope/` 는 · **Phase 2 에서 모듈 백엔드로 스왑** 예정.
Phase 1 실장 시 · 인터페이스 이면으로 사용 · 직접 구현체 참조 금지.

## 마일스톤

| M | 내용 | 관련 폴더 |
|---|---|---|
| M0-M1 | 준비 · 스터디 · 골든 벡터 확보 | `primitives/` (일부) |
| M2 | 인터페이스 3개 · Wire · 골든 벡터 CI | 전체 스켈레톤 · `primitives/` |
| M3-M4 | X3DH + Double Ratchet | `identity/` · `x3dh/` · `ratchet/` · `padding/` · `session-store/` |
| M5 | Sender Keys | `sender-keys/` |
| M6 | Sealed Sender + Safety Number | `sealed-sender/` · `safety-number/` |
| M7 | 미디어 · 통합 · 배포 | `media/` · `envelope/` |
