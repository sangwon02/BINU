# 그룹 epoch 앱 구현 상태

> 지금 코드에서 비밀 단체방 id 는 `sg_e_` 다. 아래의 `sg_` 는 `sg_e_` 로 읽는다. `sg_` 는 먼저 배포한 앱의 방을 여는 호환 코드에만 쓴다.
> 단체방에는 outbox 가 없다. 실패하면 같은 메시지 id 로 다시 봉인해 보낸다.

2026-09-22. 기준 설계: `design_security.md`.

`sg_` 비밀 그룹의 텍스트·미디어 송수신을 그룹 epoch 키 구조에 연결했다.
기존 그룹 Sender Keys와 Sealed Sender는 내부 암호화로 유지하고, 그 바깥을
수신자별 `K_epoch -> K_msg`로 봉인한다.

## 현재 연결된 흐름

1. 비밀 그룹에 들어가면 모듈의 방·작성자별 `K_author`, 변경할 수 없는 방 비밀번호,
   계정 secret을 결합해 이 작성자의 `K_room`을 연다.
2. 본문은 Sender Keys로 한 번 암호화하고 서명한다. 각 수신자에게 보낼 때 Sealed Sender를
   적용한 뒤, 그 수신자의 `K_epoch`에서 만든 `K_msg`로 AES-256-GCM 봉인한다.
3. `K_epoch`는 본문에 넣지 않는다. 수신 앱이 별도 Signal 제어 채널로 작성자에게 요청하며,
   작성자는 현재 멤버인지와 최초 수신 대상이었는지 확인한 뒤 해당 수신자용 키만 준다.
4. 수신 앱은 `K_msg` 외부 봉인, Sealed Sender, Sender Keys 순서로 검증·복호화한다.
   받은 전송 nonce와 다른 새 nonce로 본문을 다시 봉인해 SQLCipher DB에 저장한다.
5. 과거 열람은 저장된 헤더의 멤버십·시간 구간을 사용한다. 유효한 epoch grant가 없으면
   작성자에게 다시 요청하며, BLE 모듈에는 메시지마다 접근하지 않는다.
6. 그룹 퇴장·방 삭제 시 이 기기의 방별 `K_author` 삭제 절차를 실행하고, 화면을 닫거나
   모듈 연결이 끊기면 메모리의 방 키·epoch grant·평문 화면 캐시를 정리한다.

새 메시지 경로에서는 그룹 공용 GKEK와 상대 작성자의 `K_author`를 배포하지 않는다.
기존 포맷 데이터와 테스트를 위한 레거시 처리 코드는 별도 호환 경로로 남아 있다.

## 전송 실패와 저장

- Sender Keys 상태를 먼저 전진시킨 뒤 수신자별 완성 암호문을 영속 outbox에 저장하고 전송한다.
  실패한 수신자에게는 새로 암호화하지 않고 저장된 동일 암호문을 다시 보낸다.
- 최초 수신에서는 외부 암호문을 열고 검증한 뒤 `K_msg` 로컬 암호문을 저장해야 ACK한다.
  방이 잠겨 있으면 암호문을 제한된 RAM 대기열에 두고 ACK하지 않아 서버 재전송이 가능하다.
- 그룹 메시지는 수정할 수 없게 했다. 이미 확정한 메시지를 같은 `message_id`로 다른 본문으로
  다시 암호화해 Sender Keys와 epoch 원장을 어긋나게 하지 않는다.

## 주요 코드

| 역할 | 파일 |
| --- | --- |
| 그룹 epoch 키 승인·봉인·outbox | `app-rn/src/features/chats/epoch/group-epoch-chat.ts` |
| 방 비밀번호와 잠금 화면 | `app-rn/src/features/chats/epoch/group-epoch-gate.tsx` |
| 송신 Sender Keys·수신자별 fan-out | `app-rn/src/features/chats/use-normal-group.ts` |
| 수신 외부 봉인·Sealed Sender·Sender Keys | `app-rn/src/features/chats/normal-group-ws.ts` |
| 수신 구독·잠금 중 재시도 | `app-rn/src/features/chats/normal-group-subscription.ts`, `epoch/group-epoch-pending.ts` |
| 로컬 `K_msg` 재봉인 DB | `app-rn/src/features/chats/secret-group-message-db.ts` |
| 공통 epoch 파생·프레임 | `app-rn/src/crypto/secret-epoch/keys.ts`, `frames.ts` |

## 남은 검증과 제한

### 2026-09-26 Sender Keys 멤버십 교체 보완

- `g_`/`sg_` 공통으로 초대·탈퇴·서명 상태 변경 신호와 발신 직전, SKDM 재요청에서
  최신 owner 서명 멤버십을 확인한다. 신호의 대상이나 UI 캐시로 키 배포를 허용하지 않는다.
- 서명 멤버십과 서버 실제 참가자 목록이 일치하지 않거나 조회·검증에 실패하면 발신과
  SKDM 배포를 보류한다. owner가 오프라인이거나 초대 링크 가입/탈퇴가 아직 서명 목록에
  반영되지 않은 방은 owner의 멤버십 정리가 필요하다. 이 변경이 그 정리까지 자동화하지는 않는다.
- 멤버십 epoch 변경 시 독립 난수 체인·새 서명키를 만들고 현재 멤버에게만 배포한다.
  epoch가 상태 편집에도 증가하므로 이름 변경 등에서도 보수적으로 체인을 교체한다.
  기존 로컬 체인에 멤버십 journal이 없으면 최초 검증 때 한 번 교체한다.
- 체인과 멤버십·배포 대기 수신자를 같은 SenderChainState 레코드에 저장한다.
  일부 배포가 실패하면 본문 발신을 막고, 재시작 후에도 같은 체인으로 남은 배포를 재시도한다.
- 그룹별 lock으로 발신·체인 교체·SKDM 설치·수신 상태 저장을 직렬화한다.
  `K_author`, `K_room`, `K_epoch`, `K_msg` 파생과 BLE/wire 형식은 변경하지 않는다.
- 새 체인의 본문이 SKDM보다 먼저 도착해 기존 키로 서명 검증에 실패하면 ACK하지 않고
  제한된 암호문 대기열에 보관한다. 인증된 SKDM 설치 후 다시 검증하며 평문으로 우회하지 않는다.
- 아래 메시지 저장소 간 원자성 및 skipped-key/재발행 제한은 여전히 남는다.
  교체 전 체인의 지연 본문 복구, 구 SKDM의 지연 재설치 방지에 필요한 세대 구분은
  별도 후속 작업이다. 교체 전후 SKDM·본문의 역순 도착 및 구버전 앱 혼재는 실기기 검증도 필요하다.

### 기존 후속 작업

- 실제 휴대폰 여러 대와 실물 BLE 모듈에서 초대·추방·동시 송신·분리·재입장·미디어를 검증해야 한다.
- Sender Keys 상태, 비밀 그룹 메시지 DB, epoch 권한/outbox는 기존에 분리된 저장소를 사용한다.
  현재 순서는 키 재사용과 재암호화 재시도를 막지만, 세 저장소를 하나의 SQL 트랜잭션으로
  확정하지는 못한다. 프로세스 강제 종료 지점별 복구 시험과 통합 journal이 추가로 필요하다.
- Sender Keys skipped-key 한도를 넘은 과거 메시지를 전용 Double Ratchet으로 재발행하는
  `transport_kind=3` 복구 경로는 아직 연결하지 않았다.
- epoch grant는 최대 15초의 RAM lease다. 작성자 모듈이 분리되면 새 grant는 발급되지 않지만,
  이미 받은 grant는 연결 종료 감지 또는 만료까지 잠시 사용할 수 있다.

## 검증

2026-09-26 Sender Keys 보완 후 전체 **413개 suite, 5,044개 테스트 통과(1개 skip)**.
TypeScript 검사 통과, 변경 TS 파일 ESLint 오류 0개(경고는 남아 있음).
초대·탈퇴·중복 알림·서명/멤버십 검증 실패·일부 배포 실패 후 재시도·재시작 시 journal 복구·
발신 직전 최신 수신자 사용·키 교체 직후 SKDM보다 먼저 도착한 본문 보류를 검증했다.
실기기 E2E와 APK 빌드·설치는 이번 작업에서 수행하지 않았다.

이전 2026-09-22 검증 기록:

그룹 epoch 파생·수신자 분리·멤버십 변경·전송/저장 nonce 분리·권한 거부·동일 암호문
재시도 테스트를 추가했다. 앱 전체 411개 suite의 5,028개 테스트가 통과했고 1개는 skip이다.
TypeScript 검사와 변경 파일 포맷·lint 오류 검사를 통과했다. 앱 내 서버 전체 테스트도 통과했다.
실기기 E2E 검증과 독립 배포 서버 반영은 아직 하지 않았다.
