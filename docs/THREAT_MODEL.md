# BINU E2EE Threat Model · Phase 1 · 일반 채팅

> **문서 상태**: draft v1 · 2026-07-19
> **스코프**: Phase 1 · 일반 채팅 · 일반 그룹 · 미디어 전송 (시그널 프로토콜 이식)
> **비스코프**: 비밀 채팅 · 비밀 그룹 · 모듈 · Phase 2 (별도 위협 모델 예정)
> **관련 문서**:
> - `PROTOCOL_SPEC.md` · 프로토콜 사양
> - `_DESIGN_phase1_e2ee_signal_migration.md` · 실행 설계
> **참조 위협 모델**:
> - Signal Protocol Security Analyses (Cohn-Gordon et al. 2016 · 2020)
> - Cure53 Signal 감사 리포트
> - IETF MLS 위협 모델 (RFC 9420 §7)

---

## 목차

1. [스코프 · 목표](#1-스코프--목표)
2. [전제 · 가정](#2-전제--가정)
3. [보호 자산](#3-보호-자산)
4. [위협 행위자](#4-위협-행위자)
5. [공격면](#5-공격면)
6. [위협 열거 · 완화](#6-위협-열거--완화)
   - [T-CRYPTO · 크립토](#61-t-crypto--크립토-계층)
   - [T-NET · 네트워크](#62-t-net--네트워크)
   - [T-SERVER · 서버](#63-t-server--서버)
   - [T-DEVICE · 디바이스](#64-t-device--디바이스)
   - [T-APP · 앱 계층](#65-t-app--앱-계층)
   - [T-USER · 유저 인터랙션](#66-t-user--유저-인터랙션)
   - [T-META · 메타데이터](#67-t-meta--메타데이터)
   - [T-SUPPLY · 공급망](#68-t-supply--공급망)
7. [보안 성질 · 위협 매핑](#7-보안-성질--위협-매핑)
8. [남는 리스크 · Residual Risks](#8-남는-리스크--residual-risks)
9. [Phase 2 에서 추가되는 방어](#9-phase-2-에서-추가되는-방어)
10. [Validation · Testing](#10-validation--testing)
11. [Terminology](#11-terminology)
12. [References](#12-references)

---

## 1. 스코프 · 목표

### 1.1 이 문서의 스코프

**Phase 1 일반 채팅 · 일반 그룹 · 미디어 전송** 만.

- 방 타입: `conversation.type = "normal"` 또는 `"normal_group"`
- 프로토콜: Signal (X3DH · Double Ratchet · Sender Keys · Sealed Sender · Safety Number · Deniability)
- 저장: Keystore/Keychain · SQLCipher · 앱 RAM
- 모듈 · BLE · 미사용

### 1.2 비스코프 (별도 문서)

- 비밀 채팅 (`secret` · `secret_group`) · K_S · ROOM_OPEN · 모듈 필요 · **지금 규율 그대로**
- Phase 2 · 비밀 채팅 PE2EE 재구축
- 펌웨어 · 하드웨어 층
- 앱 전반적 보안 (인증 · 결제 · 프라이버시 설정 등 · 별도 스코프)

### 1.3 위협 모델 목표

- Phase 1 대상 · **모든 실전 위협 열거**
- 각 위협에 대한 **완화 방안 명시**
- **남는 리스크 (residual)** 정직 문서화
- **Phase 2 에서 추가 방어** 계획
- 감사 · 학계 리뷰 · 이해 관계자 대응 근거

---

## 2. 전제 · 가정

### 2.1 신뢰 가정 (Trust Assumptions)

**신뢰함**:

| 신뢰 대상 | 이유 |
|---|---|
| **@noble/curves · hashes · ciphers** primitive | MIT 라이선스 · 커뮤니티 검증 · Signal 참여 개발자 · 감사 이력 |
| **iOS Secure Enclave · Android Keystore/StrongBox** | 하드웨어 격리 · OEM · OS 벤더 신뢰 |
| **React Native · Expo SDK 56** | 대중적 프레임워크 · 커뮤니티 감시 |
| **SQLCipher passphrase 파생 시 · PIN/생체 유도** | 폰 OS 층 방어 |
| **CDN (미디어)** · TLS 층 · 콘텐츠는 봉인 상태 | 봉인 이후 · 서버가 봐도 안전 |

**신뢰 안 함 (untrusted / adversarial)**:

| 대상 | 이유 |
|---|---|
| **BINU 서버** | 침해 가능성 · 국가 강제 · 내부자 위협 · 최소 신뢰 |
| **네트워크 (인터넷)** | passive · active 공격 상정 |
| **다른 유저** | Alice · Bob 대화 시 · 서버 · 다른 유저 · 다 untrusted |
| **CDN 서버 내부자** | 봉인 이후 · 못 봄 · 메타데이터만 관찰 |
| **다른 앱** (같은 폰) | 별도 sandbox · 하지만 root/jailbreak 시 공격 |
| **폰 분실 · 도난 · 압수** | 물리 접근 · 상정 |

### 2.2 시스템 전제

- 사용자는 · 자기 폰 · 잠금 화면 · Face/Touch ID · PIN · 정직 설정
- 사용자는 · 앱을 · 공식 스토어 (App Store · Play Store) 에서 받음
- Signal Protocol 규격 · 학계 · 산업 검증됨 (Cohn-Gordon 등)
- @noble primitive · 부작용 없음 (side-channel free · 참고 문헌 확인)

### 2.3 배제 (Out of Scope · 위협 모델 대상 아님)

- **국가급 하드웨어 백도어** (CPU · 칩셋 백도어) · 앱 층에서 대응 불가
- **양자 컴퓨터 공격** · Phase 1 (M8+ 후속 · PQXDH 이식 예정)
- **Rubber-hose cryptanalysis** (물리 강요) · 인간 층
- **Rowhammer · Spectre 등 하드웨어 side-channel** · 앱 층에서 부분 대응만
- **비밀 채팅 관련 위협** · 별도 위협 모델

---

## 3. 보호 자산

### 3.1 자산 우선순위

**A. 최우선**:
- **A1. 메시지 내용** (평문) · 발송자 · 수신자만 봐야 함 · 예외: 사용자가 라임이 [제보]로 직접 보낸 대화 최대 10줄은 서버 `ai_reports` 에 평문으로 저장된다(SECURITY.md §10)
- **A2. 미디어 · 첨부 파일** · 발송자 · 수신자만 봐야 함
- **A3. Identity 개인키** (identity_priv Ed25519) · 유저 신원 · 유출 시 사칭 · 사후 위조

**B. 중요**:
- **B1. 세션 상태** (root_key · chain_key · dh_priv 등) · 유출 시 · 뚫린 시점 이후 대화 노출
- **B2. Signed Prekey 개인키** · 유출 시 · X3DH 재구성 · 이전 세션 위조 가능
- **B3. One-time Prekey 개인키** · 유출 시 · 그 세션 강도 저하
- **B4. Group Sender Chain** · seed · signing_priv · 그룹 seed 유출 시 · 그룹 메시지 위조

**C. 보조**:
- **C1. 관계 그래프** (누가 누구랑 대화하는지) · 프라이버시
- **C2. 메시지 · 미디어 · 대화 timing** · 트래픽 분석 재료
- **C3. 그룹 멤버십** (누가 어느 그룹인지) · 프라이버시
- **C4. Safety Number** · MITM 방어 · 무결성 확인 도구

### 3.2 자산 · 저장 위치 매트릭스

| 자산 | 저장 위치 (Phase 1) | 하드웨어 격리 | Phase 2 강화 |
|---|---|---|---|
| A1 · 메시지 평문 | SQLCipher (message_history) | 없음 (SQLCipher passphrase) | sealed_blob 이중 봉인 |
| A2 · 미디어 파일 | 앱 sandbox · SQLCipher · CDN 봉인 | 없음 | sealed_blob 이중 봉인 |
| A3 · identity_priv | Keystore/Keychain | 있음 (StrongBox · Secure Enclave) | 모듈 이관 (선택) |
| B1 · session_state | SQLCipher (평문 구조) | 없음 | sealed_blob 봉인 |
| B2 · signed_prekey_priv | SQLCipher | 없음 | sealed_blob 봉인 |
| B3 · one_time_prekey_privs | SQLCipher | 없음 | sealed_blob 봉인 |
| B4 · group sender chain | SQLCipher | 없음 | sealed_blob 봉인 |
| C1 · 관계 그래프 | 서버 (일부) · 앱 로컬 | - | shared_seal_secret 강화 |
| C2 · timing | 서버 로그 · 접속 IP | - | 불변 |
| C3 · 그룹 멤버십 | 서버 | - | 불변 |

---

## 4. 위협 행위자

### 4.1 행위자 분류 · 능력

| 코드 | 행위자 | 능력 | 예시 |
|---|---|---|---|
| **TA-PASS** | Passive 네트워크 관찰자 | 트래픽 도청 · 변경 불가 | ISP · Wi-Fi 스니핑 |
| **TA-ACTV** | Active 네트워크 공격자 | 트래픽 변조 · 재전송 · 삽입 | 국가급 · 라우터 침해 · MITM |
| **TA-SRV-DEF** | 반쯤 신뢰 (Semi-honest) 서버 | 프로토콜 준수 · 로그 수집 · 관찰만 | 서버 내부자 · 로그 분석 |
| **TA-SRV-MAL** | 완전 악의적 서버 | 프로토콜 위반 · 봉투 조작 · 위조 pub 밀어넣기 | 국가 강제 · 서버 침해 |
| **TA-SRV-CDN** | CDN 관찰자 | 봉인된 미디어 · metadata 만 | CDN 내부자 · 로그 |
| **TA-DEV-PWR** | 폰 물리 접근 (전원 꺼진 상태) | Flash chip 읽기 · offline forensic | 검찰 · 국경 검사 |
| **TA-DEV-LIVE** | 폰 물리 접근 (전원 켠 상태) | RAM dump · 앱 조작 · live forensic | Cellebrite · 국가급 |
| **TA-DEV-USR** | 폰 사용자 자체 (자기 자신) | 앱 사용 · 스크린샷 · 백업 | 자기 결정 |
| **TA-DEV-3RD** | 폰 안 다른 앱 (root/jailbreak 상태) | 앱 sandbox 우회 · RAM 읽기 | 악성 앱 |
| **TA-USER-3RD** | 다른 유저 (Alice/Bob 대화 상대의 상대) | 그룹 내부 · 세션 안 위조 시도 | 그룹 내 악의적 참가자 |
| **TA-SUPPLY** | 공급망 공격자 | 의존성 라이브러리 · 빌드 침해 | npm 패키지 침해 · malicious PR |

### 4.2 위협 모델 대상

**Phase 1 위협 모델은 · 다음 능력을 상정**:

- ✅ Passive · Active 네트워크 공격자 · 전체 트래픽 관찰 · 변조
- ✅ Semi-honest · Malicious 서버 · 로그 · 저장 · 봉투 조작
- ✅ 폰 물리 접근 · offline · live forensic (부분)
- ✅ 폰 안 다른 앱 · root/jailbreak 시나리오 (부분 방어)
- ✅ 공급망 공격 (부분 방어)
- ❌ 국가급 하드웨어 백도어 · Rowhammer · CPU exploit (§ 2.3 배제)

---

## 5. 공격면

### 5.1 논리 공격면

1. **네트워크 층** · TLS · 봉투 · 배송 큐 · WebSocket
2. **서버 층** · API 엔드포인트 · prekey 저장소 · 배송 큐 · CDN
3. **앱 층** · React Native JS · 네이티브 모듈 · Keystore 접근
4. **저장 층** · SQLCipher · Keystore/Keychain · CDN 봉인
5. **UI 층** · 사용자 인터랙션 · Safety Number 대조 · 알림
6. **의존성 층** · @noble · Expo SDK · npm 패키지 · Protobuf 등

### 5.2 물리 공격면

1. **폰 저장소** · flash chip · offline dump
2. **폰 RAM** · live memory dump · cold boot
3. **폰 화면** · 스크린 shoulder-surfing · 캡처
4. **폰 알림 미리보기** · 잠금 화면 · 알림 body

### 5.3 인간 공격면

1. **Safety Number 대조** · 사용자가 실제로 대조하는지
2. **Safety Number 변경 경고** · 사용자가 실제로 확인하는지
3. **피싱 · 사회 공학** · identity 확인 우회

---

## 6. 위협 열거 · 완화

**형식**: 각 위협 · ID · 설명 · 완화 · 남는 리스크 · Phase 2 강화.

### 6.1 T-CRYPTO · 크립토 계층

#### T-CRYPTO-1 · Curve25519 소량 부분군 공격

**위협**: X3DH 시 · 상대 pub 이 · 소량 부분군 원소 (identity elements) 로 조작되면 · shared secret 이 예측 가능해짐.
**완화**:
- X25519 규격 · RFC 7748 · clamp 규칙 · 자체 방어
- HKDF SK 도출 시 · `0xFF × 32` prefix 추가 (PROTOCOL_SPEC § 5.2 Step 5) · Signal 규격 그대로
- `@noble/curves` · RFC 7748 준수 검증
**남는 리스크**: primitive 층 버그 발생 시 · @noble upstream 대응 · 즉시 fix
**Phase 2 강화**: 동일

#### T-CRYPTO-2 · Nonce 재사용 (AES-GCM)

**위협**: 같은 키로 · 같은 nonce · 두 번 사용 → 평문 노출 · 심각.
**완화**:
- Double Ratchet · 매 메시지 · **새 message_key** · nonce 는 `0x00×12` 고정 · **키 자체가 유일** 이라 안전
- 미디어 · 봉투당 nonce 랜덤 12B · key 도 랜덤 32B (봉투별 유일)
- Sender Keys · 그룹 각 메시지 · new message_key
- Sealed Sender ECIES · nonce 랜덤 12B
- CI 게이트 · nonce 재사용 감지 fuzz 테스트
**남는 리스크**: 실장 실수 시 · 심각 · 크로스 리뷰 · 골든 벡터 필수
**Phase 2 강화**: 동일

#### T-CRYPTO-3 · KDF 규칙 위반

**위협**: HKDF info 문자열 · salt · 재사용 · 도메인 분리 실패 · 키 충돌.
**완화**:
- Info 문자열 · `"binu-e2ee-*-v1"` 명시적 도메인 분리 (PROTOCOL_SPEC § 2.3)
- Salt · `0x00×32` 명시 · 재사용 안전 (HKDF 특성)
- 크로스 리뷰 · 새 KDF 사용 시 · info 문자열 신규 · 재사용 금지
**남는 리스크**: 미래 추가 시 · info 문자열 실수 재사용 가능
**Phase 2 강화**: 동일 (v2 접미 사용)

#### T-CRYPTO-4 · 시그니처 위조

**위협**: signed_prekey_signature · sender_signature · 위조 시 · 세션 위조.
**완화**:
- Ed25519 · 표준 서명 · @noble/curves 검증
- 서명 검증 실패 시 · fail-closed · 세션 중단
- Batch 검증 (Sender Keys 그룹) · 시간 attack 방어
**남는 리스크**: identity_priv 유출 시 · 서명 위조 가능 · 후속 세션 대응 어려움
**Phase 2 강화**: identity_priv 를 · 모듈 이관 (선택)

#### T-CRYPTO-5 · Ratchet 상태 손상 · corruption

**위협**: session_state · 저장 중 부분 손상 · 후속 메시지 복호 실패.
**완화**:
- SessionStore · 트랜잭션 · atomic write
- 손상 감지 시 · 세션 재수립 · UX 안내
- Skipped keys · 상한 · TTL · 자동 축출
**남는 리스크**: 손상 시 · 이전 대화 복원 어려움 (Signal 도 동일)
**Phase 2 강화**: sealed_blob 봉인 · 무결성 검증 강화

#### T-CRYPTO-6 · 재전송 공격 (Replay)

**위협**: 공격자가 · 봉투 · 나중에 재전송 → 서버 · 상대 · 중복 처리.
**완화**:
- Message_id UUID · 서버 · 앱 중복 배송 방어
- AD · associated data · 봉투 컨텍스트 결합 · 재전송 감지
- Double Ratchet · message_number · 순번 관리 · gap 감지
**남는 리스크**: 첫 세션 수립 시 · 재전송 공격 · X3DH 특성상 부분 취약 (Signal 도 동일)
**Phase 2 강화**: 동일

#### T-CRYPTO-7 · 다운그레이드 공격

**위협**: 공격자가 · 봉투 wire version · 이전 · 취약 버전으로 표시 · 클라이언트 · 이전 규격 사용.
**완화**:
- Wire version 필드 · 클라이언트 · 지원 minimum 만 · 이전 버전 거부
- CI · 버전별 dispatch 테스트
**남는 리스크**: v1 지원 유지 시 · v1 취약점 발견 시 대응 지연
**Phase 2 강화**: Phase 2 배포 시 · v1 폐기 정책 (배포 전이라 문제 없음)

### 6.2 T-NET · 네트워크

#### T-NET-1 · Passive 도청

**위협**: TA-PASS · 트래픽 · 봉투 내용 관찰.
**완화**:
- TLS 1.3 · 서버 · 클라이언트 (HTTPS · WSS)
- 봉투 자체 · Double Ratchet AEAD · 이중 방어
- Sealed Sender · 봉투 안 발신자 은닉
**남는 리스크**: TLS 자체 뚫림 · 봉투는 여전히 봉인 · 안전
**Phase 2 강화**: 동일

#### T-NET-2 · Active MITM · TLS 층

**위협**: TA-ACTV · TLS 인증서 위조 · 트래픽 중간 관찰 · 변조.
**완화**:
- TLS 서버 인증서 pinning (앱 안 인증서 fingerprint 하드코딩)
- 프로덕션 빌드만 · pinning 활성화
- 봉투 자체 · Double Ratchet · 이중 방어 · TLS 뚫려도 봉투 안전
**남는 리스크**: pinning 서버 인증서 회전 시 · 앱 업데이트 필요
**Phase 2 강화**: 동일

#### T-NET-3 · 봉투 변조 · 재조합

**위협**: TA-ACTV · 봉투 바이트 변조 · 클라이언트 오류 · 정보 유출.
**완화**:
- AEAD tag (AES-GCM) · 변조 감지 · fail-closed
- 서명 (X3DH · Sender Keys · encrypted_sender_cert) · 변조 감지
- Wire version 검증
**남는 리스크**: 다운그레이드 (T-CRYPTO-7) 와 결합 시 · 부분 취약
**Phase 2 강화**: 동일

### 6.3 T-SERVER · 서버

#### T-SERVER-1 · 서버 봉투 · 메시지 관찰

**위협**: TA-SRV-DEF · 서버가 · 메시지 봉투 · 발신자 · 내용 관찰.
**완화**:
- Sealed Sender · outer_envelope 에 recipient · timestamp · message_id 만 노출
- 발신자 · encrypted_sender_cert · recipient identity_pub 로 봉인 · 서버 못 봄
- 메시지 내용 · 봉투 안 봉인 · Double Ratchet · 서버 못 봄
- 봉투 즉시 삭제 (배송 완료 시) · 오프라인 큐 TTL 24-48시간
**남는 리스크**: 서버가 · IP · 접속 timing · 유저별 봉투 크기 · 시간대 · 관계 그래프 추론 가능
**Phase 2 강화**: 동일 (관계 그래프 완전 은닉 · 시그널도 못 함)

#### T-SERVER-2 · 서버 위조 · Prekey MITM

**위협**: TA-SRV-MAL · Alice 요청 시 · Bob prekey bundle 대신 · 서버가 만든 위조본 반환 → 서버가 세션 중간 관찰.
**완화**:
- Signed Prekey signature · identity_pub 로 검증 (PROTOCOL_SPEC § 4.3)
- 서버는 · identity_priv_B 없어서 · signed_prekey 서명 위조 불가
- 다만 · **identity_pub 자체가 진짜 Bob 것인지** · 첫 만남 시엔 알 수 없음 (TOFU)
- Safety Number 대조 UX · MITM 감지 · 사용자가 확인
**남는 리스크**: TOFU 시점 · Safety Number 대조 안 하면 · 서버 위조 지속 감지 어려움
**Phase 2 강화**: 동일

#### T-SERVER-3 · 서버 이전 봉투 로그 · 사후 압수

**위협**: 서버가 · 이미 배송된 봉투 · 로그 · 저장. 나중에 압수 시 · 유출.
**완화**:
- 서버 규율 · 배송 완료 즉시 삭제 · 로그 최소
- 봉투 자체 · 봉인 · 서버 · 세션 상태 없이 못 봄
- 오프라인 큐 · TTL 24-48시간 · 만료 자동 삭제
- 서버 로그 정책 · 별도 문서화 (§ 10.3 관련)
**남는 리스크**: 서버가 정직 안 하면 · 봉인은 유지되지만 · 메타 (timing · size · IP) 노출
**Phase 2 강화**: 동일

#### T-SERVER-4 · One-time Prekey 재사용 · 서버 오조작

**위협**: TA-SRV-MAL · 같은 one_time_prekey 를 · 여러 유저에게 배포 · X3DH DH4 · 재사용.
**완화**:
- 서버 원자적 pop · SELECT + DELETE 트랜잭션
- 재사용 감지 시 · 클라이언트 fail-closed
- CI · E2E 테스트 · one_time_prekey 재사용 시나리오
**남는 리스크**: 서버 침해 시 · 재사용 강제 가능 · 이 경우 · X3DH DH4 만 취약 · DH1-3 은 안전 (강도 저하 · 완전 뚫림 아님)
**Phase 2 강화**: 동일

#### T-SERVER-5 · 그룹 seed 배포 · MITM

**위협**: TA-SRV-MAL · 그룹 owner 의 sender_key_dist 봉투 · 참가자 대신 서버가 · 위조 seed 배포.
**완화**:
- Seed 배포 봉투 · 1:1 시그널 세션 안에 봉인 · 서버 못 봄 · 위조 불가
- 참가자 · Sender Keys 봉투 서명 검증 · 위조 감지
**남는 리스크**: 1:1 세션 자체 뚫린 상태 (T-SERVER-2 후) → 그룹도 뚫림
**Phase 2 강화**: 동일

#### T-SERVER-6 · Delivery token 남용 · 스팸

**위협**: TA-USER-3RD · Alice 가 Bob delivery_token 획득 후 · 스팸 발송.
**완화**:
- Bob 이 · delivery_token 회수 (`POST /delivery_tokens/revoke`)
- Rate limit · 서버 IP · user 단위
- Sealed Sender 없이는 · 발신자 노출 fallback · Bob 이 스팸 감지 · 차단
**남는 리스크**: 단기간 · 스팸 봉투 다수 발송 가능
**Phase 2 강화**: 동일

### 6.4 T-DEVICE · 디바이스

#### T-DEVICE-1 · 폰 오프라인 압수 · Flash chip dump

**위협**: TA-DEV-PWR · 폰 · 전원 꺼진 상태 · 저장소 flash 이미징.
**완화**:
- SQLCipher · passphrase 로 저장 · 폰 unlock (PIN/생체) 필수
- Keystore/Keychain · 하드웨어 격리 · Flash dump 만으론 못 뽑음
- 앱 자동 백업 제외 (`android:allowBackup="false"` · iOS `NSFileProtectionComplete`)
**남는 리스크**: SQLCipher passphrase 뚫림 시 · 세션 · 히스토리 노출 (Phase 2 대상)
**Phase 2 강화**: SQLCipher 안 sealed_blob 이중 봉인 · 모듈 없이 못 봄

#### T-DEVICE-2 · 폰 라이브 압수 · RAM dump

**위협**: TA-DEV-LIVE · 폰 · 앱 실행 중 · RAM 안 세션 상태 · plaintext 추출.
**완화**:
- Message_key · chain_key · 사용 즉시 `.fill(0)` zeroize
- 백그라운드 30초 자동 잠금 · RAM 안 세션 상태 재봉인 · plaintext 캐시 제거
- Keystore/Keychain · 하드웨어 격리 · identity_priv 안전
- Screen capture 차단 (`expo-screen-capture`)
- Task switcher 미리보기 · 앱 백그라운드 시 blur overlay
**남는 리스크**:
- 라이브 상태 · RAM 안 chain_key · sink 있음 · 국가급 exploit 시 취약
- Cold boot attack (전원 뽑고 초 단위 내 RAM dump)
**Phase 2 강화**: session_state · 봉인해서 RAM 노출 시간 최소화 (부분)

#### T-DEVICE-3 · 폰 안 다른 앱 (root/jailbreak)

**위협**: TA-DEV-3RD · root/jailbreak 상태 · 다른 앱이 · BINU 앱 sandbox 우회.
**완화**:
- Android · root 감지 (SafetyNet · Play Integrity) · 감지 시 UX 경고
- iOS · jailbreak 감지 · 감지 시 UX 경고
- Keystore/Keychain · 하드웨어 격리 · root 도 못 뽑음
- SQLCipher · passphrase 유도 · 앱 실행 중에만 unlock 상태
**남는 리스크**: 실행 중 · 다른 앱이 · JS RAM 훅킹 · 감지 어려움 · 완전 방어 아님
**Phase 2 강화**: 앱 실행 중 · 세션 상태 최소 RAM 노출 · 부분 완화

#### T-DEVICE-4 · 앱 자체 백업 · 복원

**위협**: 앱 자동 백업 · iCloud · Google Drive · Keystore/Keychain 자동 sync · 클라우드 유출.
**완화**:
- `android:allowBackup="false"` · Android auto backup 제외
- iOS · Keychain `kSecAttrSynchronizable = false` · iCloud sync 제외
- SQLCipher DB · 앱 sandbox · 자동 백업 대상 제외
- 사용자 명시 export · 로컬 파일 · 사용자 책임
**남는 리스크**: 사용자 실수 · 명시 export 후 클라우드 저장 시 · 유출
**Phase 2 강화**: 동일

#### T-DEVICE-5 · 스크린 캡처 · Shoulder-surfing

**위협**: 사용자 자신 · 다른 사람 (배우자 등) · 화면 캡처 · 촬영.
**완화**:
- `expo-screen-capture preventScreenCaptureAsync` · release 빌드 · 캡처 차단
- iOS · 스크린 캡처 감지 (완전 차단 못 함) · UX 알림
- Task switcher 미리보기 · blur overlay
- 잠금 화면 알림 미리보기 · body 는 "새 메시지" · plaintext 안 노출
**남는 리스크**: iOS 캡처 완전 차단 불가 · 카메라 촬영 방어 불가 (물리)
**Phase 2 강화**: 동일

#### T-DEVICE-6 · Clipboard · 자동 복사

**위협**: 사용자 · 메시지 복사 · 클립보드 · 다른 앱 접근 · plaintext 유출.
**완화**:
- 복사 후 60초 자동 클립보드 clear (앱 규율)
- iOS 14+ · 클립보드 접근 알림 (OS 기능) · 사용자 인지
**남는 리스크**: 60초 안 · 다른 앱 접근 가능
**Phase 2 강화**: 동일

### 6.5 T-APP · 앱 계층

#### T-APP-1 · JS 엔진 · 크립토 코드 side-channel

**위협**: JS 엔진 (Hermes · V8) · 크립토 연산 · 시간 · 캐시 · side-channel 유출.
**완화**:
- @noble primitive · 상수 시간 알고리즘 · 문서화
- 크립토 코드 · 반복 · 조건 분기 없이 · 상수 시간
- 시간 attack 감지 fuzz (부분)
**남는 리스크**: JS 엔진 특성상 · 완전 상수 시간 어려움 · 완화만
**Phase 2 강화**: 동일

#### T-APP-2 · JS 값 사본 · Zeroize 실패

**위협**: `chain_key.fill(0)` 성공해도 · JS 엔진이 · 문자열 변환 · React state · 사본 저장 · zeroize 안 됨.
**완화**:
- 크립토 값 · `Uint8Array` 로 유지 · 문자열 변환 금지
- React state · zustand · 크립토 값 저장 금지 · 인터페이스 뒤로 격리
- 코드 리뷰 · 규율 위반 감지
- Static analysis (ESLint 규칙 · 커스텀) · Uint8Array 변환 감지
**남는 리스크**: 리뷰 놓친 실수 시 · zeroize 실패 · RAM 잔여 (T-DEVICE-2 와 결합)
**Phase 2 강화**: 동일

#### T-APP-3 · 앱 리버스 · 조작

**위협**: TA-DEV-USR 또는 TA-USER-3RD · 앱 APK/IPA 리버스 · 규율 우회 · 예: Safety Number 검증 스킵.
**완화**:
- **Phase 1 정책**: 정상 앱 규율 · 조작 앱은 · 자기 대화 만 영향 (다른 유저 방어 안 됨)
- Android · Play Integrity API (부분) · 서명 검증
- iOS · TestFlight · App Store · 서명 · 조작 어려움
- **서버 · 신뢰 안 함 규율** · 앱 조작 시 · 서버 통해 다른 유저 공격 · 어렵게
**남는 리스크**: 자기 앱 조작 시 · 자기 대화만 영향 · 다른 유저 방어 유지 (프로토콜 특성상)
**Phase 2 강화**: 동일

#### T-APP-4 · 의존성 취약점

**위협**: @noble · Expo · React Native · Protobuf · npm 패키지 · 취약점 노출.
**완화**:
- 정기 감사 · `npm audit` · Dependabot · 주간 자동
- 크립토 primitive · @noble 만 · 소수 패키지 · 감사 부담 감소
- 큰 취약점 발견 시 · 긴급 배포
**남는 리스크**: Zero-day · 발견 · 발표 사이 · 취약 창
**Phase 2 강화**: 동일

#### T-APP-5 · React Native Bridge 취약점

**위협**: 네이티브 모듈 · JS ↔ 네이티브 인터페이스 · 취약점 · 앱 sandbox 우회.
**완화**:
- Expo SDK 정기 업데이트
- 커스텀 네이티브 모듈 최소 (Phase 1 은 · Keystore 접근만)
- 서명 검증 · 앱 무결성 검증
**남는 리스크**: 네이티브 취약점 · 발견 시 대응 지연
**Phase 2 강화**: 동일

### 6.6 T-USER · 유저 인터랙션

#### T-USER-1 · Safety Number 대조 안 함

**위협**: 사용자 · Safety Number 대조 UX · 무시 · TOFU 위조 감지 안 됨.
**완화**:
- 첫 세션 수립 시 · UI 상단 · Safety Number 확인 배너
- 대조 UX · 60자리 · QR · 편리
- 변경 시 · 배너 · 사용자 확인 요구
- 교육 · 사용법 문서 · 이해 관계자 커뮤니케이션
**남는 리스크**: 사용자가 무시 · 사회 공학 대상 · 방어 어려움 (Signal 도 동일)
**Phase 2 강화**: 동일

#### T-USER-2 · 알림 미리보기 · 잠금 화면

**위협**: 잠금 화면 · 메시지 body 표시 · 옆 사람 볼 수 있음.
**완화**:
- 알림 body · "새 메시지" 등 non-content · 발신자 · 제목 미노출
- 유저 설정 옵션 · 미리보기 켬/끔
**남는 리스크**: 유저가 편의성 위해 켠 상태에서 · 유출 가능
**Phase 2 강화**: 동일

#### T-USER-3 · 피싱 · 사회 공학

**위협**: 공격자 · Alice 사칭 · Bob 에게 메시지 · 신뢰 획득 · 정보 유출.
**완화**:
- Safety Number · 실제 신원 확인 도구 (사용자 교육 필요)
- 발신자 · 신원 · UX 명확 표시
**남는 리스크**: 인간 층 · 크립토로 못 막음
**Phase 2 강화**: 동일

### 6.7 T-META · 메타데이터

#### T-META-1 · 관계 그래프 유출 (서버)

**위협**: 서버가 · 봉투 배송 로그 · 누가 누구에게 메시지 보냈다 관계 그래프 축적.
**완화**:
- Sealed Sender · 봉투 안 발신자 은닉 · 서버 로그에 명시적 기록 안 됨
- 봉투 즉시 삭제 · 큐 TTL 짧게
- 서버 로그 정책 · 별도 문서 · 최소 로그
**남는 리스크**: IP · 접속 timing · 유저별 접속 패턴 · 관계 그래프 추론 여전 가능 (Signal 도 완전 은닉 못 함)
**Phase 2 강화**: 동일

#### T-META-2 · 트래픽 분석

**위협**: TA-PASS · TA-ACTV · 봉투 크기 · 발송 시간 · 상관 관계 분석 · 대화 패턴 유출.
**완화**:
- **봉투 padding · 160 바이트 배수 · Signal 규격 그대로** (PROTOCOL_SPEC § 2.4a)
- 1:1 · 그룹 봉투 모두 · plaintext 를 · 160B 배수까지 padding 후 봉인
- 미디어 봉인 · 별도 size hiding padding (§11.2 250B bucket)
**남는 리스크**: 발송 시간 · 봉투 발송 빈도 · 여전히 트래픽 분석 가능 (Signal 도 동일)
**Phase 2 강화**: 동일 · 시간 · 빈도 은닉은 · 후속 (Tor 등 · Phase 3)

#### T-META-3 · 미디어 CDN · timing · 크기

**위협**: CDN · 접근 시각 · 파일 크기 · 다운로드 IP · 메타데이터 축적.
**완화**:
- CDN · 봉인된 콘텐츠만 · 내용 못 봄
- Signed URL · TTL 5분 · 접근 제어
- Attachment_id 랜덤 UUID · 열거 방어
**남는 리스크**: CDN 로그 · 파일 크기 · 접근 timing 노출 · 트래픽 분석
**Phase 2 강화**: 동일 · CDN 정책 별도

#### T-META-4 · 그룹 멤버십 (서버)

**위협**: 서버가 · 그룹 멤버십 명시적 저장 · 압수 시 유출.
**완화**:
- 서버 · 방 owner 검증 · 참가자 초대 · 탈퇴 로직 담당
- 방 이름 · 프로필 · 서버에 미저장 (클라이언트만 · 봉투에 담아 배포)
- 멤버십 자체는 서버 저장 (배송 필수)
**남는 리스크**: 서버 압수 시 · 그룹 멤버십 노출
**Phase 2 강화**: 동일 (그룹 멤버십 완전 은닉 어려움)

### 6.8 T-SUPPLY · 공급망

#### T-SUPPLY-1 · npm 패키지 악성 코드

**위협**: 의존성 패키지 · 침해 · 악성 코드 · 앱 배포 시 유출.
**완화**:
- `package-lock.json` · 버전 pin · 신중 업데이트
- `npm audit` · Dependabot · 주간 자동
- 크립토 primitive · @noble 만 · 소수 · 감사 용이
- CI · SBOM · Software Bill of Materials 생성
**남는 리스크**: 감사 이전 시점 침해 · 발견 지연
**Phase 2 강화**: 동일

#### T-SUPPLY-2 · 빌드 인프라 침해

**위협**: CI/CD · 앱 서명 키 · 침해 시 · 악성 앱 배포.
**완화**:
- CI/CD · 서명 키 · 격리 저장 (Secret Manager)
- 앱 서명 · 프로덕션 서명 · 신중 관리
- Reproducible build · 가능하면
**남는 리스크**: 서명 키 유출 시 · 대응 어려움 · rekeying · 유저 재설치 필요
**Phase 2 강화**: 동일

#### T-SUPPLY-3 · 개발자 계정 · GitHub 침해

**위협**: 개발자 GitHub · npm · 계정 · 침해 · malicious PR/publish.
**완화**:
- MFA · 강제
- PR 리뷰 · 최소 2인
- 크립토 코드 · 크로스 리뷰 필수 (별도 규율)
- 브랜치 보호 · main · protected
**남는 리스크**: 개발자 · 사회 공학 · 여전 가능
**Phase 2 강화**: 동일

---

## 7. 보안 성질 · 위협 매핑

### 7.1 시그널 9축 · 위협 · 완화 매핑

| 축 | 대응 위협 | Phase 1 완화 | Phase 2 강화 |
|---|---|---|---|
| **Forward Secrecy** | T-CRYPTO-5 · T-DEVICE-1/2 | Double Ratchet chain KDF forward (PROTOCOL_SPEC § 6) | sealed_blob 이중 봉인 |
| **Post-Compromise Security** | T-DEVICE-2 · T-APP-3 | Double Ratchet DH ratchet | 동일 |
| **MITM 방어** | T-SERVER-2 · T-USER-1 | Signed Prekey (§ 4.3) · Safety Number 5200-iter SHA-512 (§ 9) | 동일 |
| **Group ratchet** | T-SERVER-5 · T-USER-3RD | Sender Keys · 참가자 탈퇴 시 seed 재수립 (§ 7.5) | 동일 |
| **Sealed Sender** | T-SERVER-1 · T-META-1 | encrypted_sender_cert · delivery_token (§ 8) | 동일 |
| **Ratchet 견고성** | T-CRYPTO-5 · T-NET-3 | Skipped keys · fail-closed · 재수립 (§ 6.4) | 동일 |
| **X3DH 비동기** | T-SERVER-2 · T-SERVER-4 | 4 DH · 서명 검증 · one_time_prekey · 서버 원자적 pop | 동일 |
| **Prekey signature** | T-SERVER-2 | signed_prekey_signature · identity_priv Ed25519 | 동일 |
| **Deniability** | T-USER-3 (부분) | MAC only · 개별 서명 없음 (§ 10) | 동일 |

### 7.2 자기 폰 포렌식 저항 (Phase 1 부분 방어)

| 시나리오 | Phase 1 방어 | Phase 2 방어 |
|---|---|---|
| **폰 전원 꺼짐 · flash dump** | SQLCipher · passphrase · Keystore 격리 (부분) | sealed_blob 이중 봉인 (완전) |
| **폰 전원 켜짐 · RAM dump** | 백그라운드 잠금 · zeroize (부분) | 동일 · session 최소 노출 |
| **폰 실행 중 · 앱 조작** | 하드웨어 격리 identity | 모듈 · 물리 이탈 방어 |
| **폰 실행 중 · 다른 앱 root** | Keystore 격리 (부분) | 모듈 · 물리 격리 |

**Phase 1 은 자기 폰 포렌식 저항 · SW 층만 · Phase 2 물리 층 재활성 필요**.

---

## 8. 남는 리스크 · Residual Risks

### 8.1 완화 불가 · 정직 문서화

**R1 · IP · Timing · 트래픽 상관 관계** (T-META-1 · T-META-2 · T-SERVER-1)
- 서버 · 네트워크 층에서 · 관계 그래프 · 접속 패턴 관찰 여전
- 시그널도 동일 · 완화 어려움 (Tor · 랜덤 배송 지연 등 · 후속)

**R2 · 자기 폰 포렌식 (SQLCipher 층)** (T-DEVICE-1)
- SQLCipher passphrase 뚫림 시 · 세션 · 히스토리 노출
- Phase 2 · sealed_blob 봉인 · 자기 폰 포렌식 저항 확보

**R3 · 라이브 RAM Dump** (T-DEVICE-2)
- 폰 켠 상태 · 국가급 exploit · RAM dump · chain_key 노출 창
- JS 엔진 특성상 · 완전 zeroize 불가
- Phase 2 · session 상태 최소 RAM 노출 · 부분 완화

**R4 · 사용자 · Safety Number 무시** (T-USER-1)
- 사회 공학 · 사용자 인식 없이 · TOFU 위조 지속 감지 못 함
- 교육 · UX 강화만 완화

**R5 · Post-Quantum 취약** (§ 2.3 배제 · M8+ 후속)
- X25519 · Ed25519 · 양자 컴퓨터 개발 시 · 취약
- PQXDH · Ed25519+ 후속 (Signal 도 최근 도입)

**R6 · 조작된 앱 (자기 유저)** (T-APP-3)
- 자기 앱 조작 시 · 자기 대화만 영향
- 서버 신뢰 최소화로 · 다른 유저 방어 유지

**R7 · Multi-device 미지원** (Phase 1 · 후속 · M12+)
- Signal Sesame · 다중 기기 · 지금 미지원
- device 당 1 identity · 재설치 시 새 identity

**~~R8 · 트래픽 padding 미실장~~ · Phase 1 반영 완료 (2026-07-19)**
- ~~봉투 크기 노출~~ · **160B 배수 padding 이식** · Signal 규격 그대로 (PROTOCOL_SPEC § 2.4a)
- 발송 시간 · 빈도 은닉 · 여전 미방어 · Phase 3 후속 (Tor 등)

### 8.2 남는 리스크 · 정책 결정

- 남는 리스크 · **문서화 · 유저 · 이해 관계자 정직 커뮤니케이션** 필수
- 광고 · 세일즈 · 과대 광고 금지 · "완전 안전" 은 오해
- 감사 · 학계 리뷰 · 남는 리스크 · 명시적 대응

---

## 9. Phase 2 에서 추가되는 방어

### 9.1 자기 폰 포렌식 저항 강화

- SQLCipher 안 · session_state · message_history · sealed_blob · 이중 봉인
- 모듈 없이 unseal 불가 · 자기 폰 offline forensic 완전 방어

### 9.2 상대 폰 방어 (peer_module_off gatekeeping)

- shared_seal_secret · 방-공유 봉인 층 (envelope_B)
- 상대 모듈 이탈 시 · 상대 폰에서 · A 메시지 잠금

### 9.3 서버 압수 저항 강화

- envelope_B · 서버 · 상대 모듈 없이 · 못 열음
- 관계 그래프 · shared_seal_secret 층 · 부분 강화

### 9.4 Multi-device (선택)

- Sesame 이식 · 후속 · Phase 3

### 9.5 PQXDH (선택)

- Post-Quantum · 후속 · Phase 3

---

## 10. Validation · Testing

### 10.1 자동 테스트 (CI)

- **Signal 골든 벡터**: X3DH · Double Ratchet · Sender Keys · Safety Number (5200-iter) · CI 100% 통과
- **BINU 자체 벡터**: HKDF info 문자열 · Wire format · Media encryption · Sealed Sender · 자체 벡터
- **Property-based 테스트**: 세션 상태 · 재수립 · out-of-order · fuzz
- **Nonce 재사용 감지**: 크립토 코드 · 시나리오별 재사용 감지 테스트
- **Fail-closed 테스트**: 위조 서명 · 위조 봉투 · 시나리오별 fail 확인
- **Wire version 다운그레이드 감지**: 다양한 version dispatch

### 10.2 수동 감사 (Phase 1 진행 중 · 감사 없음)

- 크로스 리뷰 · 크립토 코드 PR · 최소 2인
- 매 Phase 완료 후 · 팀 내부 리뷰 · 문서화
- 여유되면 · Trail of Bits · Cure53 · 스팟 컨설팅

### 10.3 실기기 시나리오

- 1:1 · 그룹 · 실기기 (Android · iOS)
- 재수립 · gap · out-of-order · 실전 시나리오
- Safety Number · MITM 방어 · UX 확인
- 미디어 · CDN · 다운로드 · 복호
- 다양한 네트워크 조건 (지연 · 손실 · 재접속)

### 10.4 위협 시나리오 · 시뮬레이션

- Passive 도청 · 봉투 관찰 · TLS layer 뚫린 시나리오
- Active MITM · 위조 pub · signed_prekey · 검증 실패 확인
- 서버 사기 · one_time_prekey 재사용 · fail-closed 확인
- 재전송 공격 · message_id · AD 검증
- Zeroize 실패 · RAM 잔여 감지 (memory scan)

---

## 11. Terminology

| 용어 | 의미 |
|---|---|
| **위협 (Threat)** | 자산에 대한 잠재적 · 원치 않은 영향 |
| **위협 행위자 (Threat Actor)** | 위협 실행 주체 |
| **공격면 (Attack Surface)** | 위협 · 공격 · 진입점 · 취약면 |
| **완화 (Mitigation)** | 위협 · 발생 확률 · 영향 · 감소 |
| **남는 리스크 (Residual)** | 완화 후에도 남는 위협 |
| **TOFU** | Trust On First Use · 첫 사용 시 신뢰 |
| **Semi-honest** | 프로토콜 준수하지만 · 관찰 수집 · 남용 시도 |
| **Fail-closed** | 검증 실패 시 · 부분 처리 금지 · 폐기 · 안전 |

---

## 12. References

### 12.1 위협 모델 · 프레임워크

- STRIDE (Microsoft) · Spoofing · Tampering · Repudiation · Info Disclosure · DoS · Elevation
- PASTA (Process for Attack Simulation and Threat Analysis)
- LINDDUN (프라이버시 위협)
- IETF MLS Threat Model · RFC 9420 § 7

### 12.2 Signal 감사 · 학계

- Cohn-Gordon, Cremers, Dowling, Garratt, Stebila. *"A Formal Security Analysis of the Signal Messaging Protocol"* (2016 · 2020 update)
- Cure53 · Signal 감사 리포트 (공개된 것)
- Open Whisper Systems · Signal Protocol 문서

### 12.3 관련 위협 모델

- WhatsApp Encryption Overview
- Wire Security Whitepaper
- Matrix E2EE Threat Model

### 12.4 관련 BINU 문서

- `PROTOCOL_SPEC.md`
- `_DESIGN_phase1_e2ee_signal_migration.md`
- `_DESIGN_pe2ee_signal_room_type_separation.md`
- `_ANALYSIS_signal_vs_binu_security_axes.md`

---

## 13. Appendix · 위협 우선순위 · Heatmap

### 13.1 심각도 · 발생 확률 · Heatmap

| 위협 ID | 심각도 (1-5) | 발생 확률 (1-5) | 우선순위 |
|---|---|---|---|
| T-CRYPTO-2 · Nonce 재사용 | 5 (치명) | 1 (실장 실수 시만) | 매우 높음 |
| T-SERVER-2 · 서버 MITM Prekey | 5 (치명) | 2 (국가급) | 매우 높음 |
| T-DEVICE-1 · 폰 오프라인 압수 | 4 (심각) | 3 (실전) | 높음 |
| T-DEVICE-2 · RAM dump | 4 (심각) | 2 (국가급) | 높음 |
| T-USER-1 · Safety Number 무시 | 3 (중간) | 4 (사용자 무관심) | 높음 |
| T-META-1 · 관계 그래프 (서버) | 3 (중간) | 4 (기본 노출) | 높음 |
| T-CRYPTO-1 · Curve25519 소량 부분군 | 5 (치명) | 1 (primitive 뚫림 시만) | 중간 |
| T-DEVICE-3 · root/jailbreak 다른 앱 | 3 (중간) | 2 (드묾) | 중간 |
| T-SUPPLY-1 · npm 침해 | 4 (심각) | 2 (드묾) | 중간 |
| T-META-2 · 트래픽 분석 (크기) | 1 (경미) | 2 (padding 후) | 낮음 |
| T-META-2 · 트래픽 분석 (시간·빈도) | 2 (경미) | 4 (기본 노출) | 중간 |

### 13.2 Phase 1 시점 · 우선 대응

- **매우 높음** · CI 게이트 · 골든 벡터 · 크로스 리뷰 · 필수
- **높음** · 사용자 교육 · UX 강화 · 문서화
- **중간** · 정기 감사 · 모니터링 · 대응 준비

---

_문서 끝. 다음 단계: 팀 리뷰 · Phase 1 착수 결정 · M0 시작._
