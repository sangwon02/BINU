# BINU 비밀 채팅 암호 설계

수정일: 2026-09-13. 구현을 위한 암호 설계 명세.
**방 입장 시 모듈이 상위 키를 한 번 전달하고, 폰이 메시지별 키를 파생한다.**

## 1. 공통 키 구조

**모듈은 방별·작성자별 K_author를 자기 폰에만 전달한다. 상대에게는 승인한 시간 구간의 수신자 전용 `K_epoch`를 전달하고, 수신자가 `K_msg`를 계산한다.**

| 키 | 역할 | 위치 |
|---|---|---|
| `K_author` | 각 방·작성자마다 독립 난수로 생성하는 32바이트 장기 키 | 작성자 모듈 Flash / 방을 연 작성자 폰 RAM |
| `pw_key` | 고정 방 비밀번호에서 파생한 키 | 작성자 폰 RAM |
| `account_secret` | 작성자 계정의 서버 비밀, 32바이트 | 서버 / 작성자 폰 RAM |
| `K_room` | 위 세 요소를 결합한 방 상위 키. 상대에게 전달하지 않음 | 작성자 폰 RAM |
| `K_epoch(R)` | 시간 구간·멤버십·수신자 R별 32바이트 메시지 파생 키 | 작성자 / 승인받은 수신자 RAM |
| `K_msg(R)` | 특정 메시지의 수신자 R 전용 AES-256-GCM 키. 전송 외부 봉인·로컬 본문 재봉인에 직접 사용 | 작성자 / 승인받은 수신자 RAM |

`R=작성자`이면 자기 발신 이력용 별도 가지다. 예를 들어 Bob이 Alice에게 보낼 때
`K_msg(Alice)`와 Bob 자기 보관용 `K_msg(Bob)`은 서로 다른 키다.
**Signal 내부 키는 이 표의 키와 별개이며, 각 폰의 Signal 세션에서 관리한다.**

### 1.1 최초 설정과 방 입장

**모듈 전체가 공유하는 단일 `K_author`는 없다.** `(scope, room_id, author_id)`마다
`K_author`를 안전한 난수로 독립 생성한다. 다른 방의 키·모듈 신원 키·계정 secret·방 ID에서
새 방의 `K_author`를 파생하지 않는다. 한 방의 키를 알아도 다른 방의 키를 계산할 수 없게 한다.

1. 새 방·작성자 조합의 최초 설정 시 모듈이 `K_author` 32바이트를 안전한 난수로 생성해 저장한다.
2. 폰은 방·작성자별 비밀번호를 최초 설정한다. **비밀번호 변경은 지원하지 않는다.**
3. 방 입장 시 모듈이 부착 상태와 인증된 자기 폰을 확인하고 `K_author`를 암호화된 BLE로 한 번 반환한다.
4. 폰이 비밀번호·서버 비밀을 결합해 `K_room`을 만든다. 이후 해당 방의 발신·과거 열람·키 발급은 폰에서 계산한다.

```text
모듈 내부:
  최초 설정에서만:
    K_author[(scope, room_id, author_id)] = CSPRNG(32)
    키와 조회 해시·손상 확인값을 해당 방·작성자의 NVS 레코드에 저장

  재입장 시에는 해당 레코드에서 기존 K_author를 읽음
  모듈 → 자기 폰: K_author (BLE 세션 키로 암호화해 전달)

작성자 폰:
  ctx = SHA256(E("BINU/CONTEXT/v4-room", scope, room_id, author_id))
  pw_salt = SHA256(E("BINU/PW-SALT/v4-room", ctx, password_salt))
  pw_key = Argon2id(password, pw_salt, m=64 MiB, t=3, p=1, len=32)
  account_secret = 인증된 자기 계정 API에서 secret_version에 해당하는 비밀 조회
  K_room = Extract(pw_key, K_author || account_secret)
```

`Extract(salt, IKM)` / `Expand(PRK, info, 길이)`는 HKDF-SHA256이다.
펌웨어의 `CSPRNG`는 `sys_csrand_get()`을 사용하며, 실패하면 임시 키를 파기하고 저장·반환하지 않는다.
`password_salt`는 최초 설정 시 안전한 난수 16바이트로 만들고 KDF 설정과 함께 폰에 보관한다.
비밀번호는 UTF-8로 입력하며 암묵적인 공백 제거·정규화를 하지 않는다. 원문은 파생 후 파기한다.

비밀번호 확인용으로 `K_check = Expand(K_room, E("BINU/CHECK-KEY/v4-room", ctx), 32)`를 사용한다.
최초 비밀번호 재입력 확인 후 UTF-8 문자열 `BINU/PASSWORD-OK/v4-room`을 새 nonce로 AES-GCM 봉인해 폰에 저장하고,
재입장 시 이 레코드의 인증 성공 전에는 발신·키 발급을 허용하지 않는다.
확인 레코드의 AAD는 `E("BINU/CHECK/v4-room", ctx, secret_version)`이며 임시 `K_check`는 파기한다.
기존 방에서 확인 실패·레코드 유실을 새 비밀번호 설정으로 처리하지 않는다.

**방을 새로 설정할 때만 독립 키를 생성한다. 재입장에서는 저장된 키를 유지하므로 같은 설정에서 같은 `K_author`와 `K_room`이 나온다.**
모듈에는 방·작성자별 키·조회 해시를 보관하고, 소유자와 부착 상태를 확인해 키를 반환한다.
폰은 `K_room`을 만든 뒤 임시 `K_author`, `pw_key`, `account_secret` 버퍼를 파기한다.
**새 방은 항상 새 방 ID를 사용하고 삭제한 방 ID는 재사용하지 않는다. 같은 방·작성자의 키는 교체하지 않는다.**
방 ID는 작성자가 달라져도 같은 방을 재생성하는 데 재사용하지 않는다. 앱·서버가 이 규칙과 삭제 대기 요청의 순서를 관리한다.
모듈은 삭제 이력을 저장하지 않으므로 삭제된 ID의 재생성을 자체적으로 차단하지는 않는다.
기존 방의 GET 실패를 MINT로 대체하지 않는다. `secret_version`도 고정하며, 유실된 키나 서버 비밀을 새 값으로 덮어쓰지 않는다.

계정 비밀은 `GET /me/account-secret/{secret_version}`으로 조회한다. 서버는 로그인한 자기 계정의
값만 반환하고 응답을 캐시하지 않도록 한다. 현재 버전은 `1`이다. 새 계정은 가입과 함께,
기존 계정은 최초 마이그레이션에서만 독립 난수 32바이트를 생성한다.
로그인·로그인 비밀번호 변경·방 재입장·조회 실패 때는 다시 생성하지 않는다.
모바일은 응답의 계정·버전을 확인하고 `K_room` 계산 후 임시 바이트 버퍼를 지운다.

### 1.2 시간 구간 키·메시지 키와 암호화 입력

작성자는 논리 메시지마다 `message_id`를 생성하고, 수신자별 전송 사본마다 `delivery_id`를 생성한다.
둘 다 안전한 난수 16바이트다.

`K_room`은 방 입장 시 한 번 준비하고, 그 아래에서 **5분(300,000ms) 단위**로 키를 나눈다.

```text
epoch_id = floor(sent_at_ms / 300000)

K_epoch(R) = Expand(K_room,
  E("BINU/EPOCH/v1", ctx, R, secret_version, membership_epoch, epoch_id), 32)

K_msg(R) = Expand(K_epoch(R),
  E("BINU/MESSAGE/v1-epoch", ctx, R, secret_version,
    membership_epoch, epoch_id, message_id), 32)
```

`sent_at_ms`는 작성자가 최초 발신 시 확정한 UTC Unix 밀리초다. 최초 outbox 확정 시 시각과
`epoch_id`를 함께 저장하며, 서버 수신 시각으로 교체하지 않는다. 재전송·재발행·과거 열람에는
최초 시각·epoch를 유지한다. 마지막 발신 epoch도 outbox와 함께 영속 보관한다.
기기 시계가 뒤로 움직여 이미 닫은 구간으로 돌아가면 신규 발신을
중단하고 시각을 재확인한다. 시간 구간은 키의 범위이며, 키의 유효기간이나 부착 증명이 아니다.

같은 방·작성자·수신자·멤버십·epoch에는 같은 키를 재사용한다. 그룹 멤버십이 바뀌면
같은 5분 안이라도 다른 `K_epoch`가 나온다. 수신자별 가지를 분리하므로 Alice의 키로
Carol용 메시지 키를 만들 수 없다. 개인 `membership_epoch`는 0이다.

**키 승인 단위는 개별 메시지가 아니라 해당 수신자의 epoch 전체다.** 같은 epoch에 이후
추가되는 해당 수신자용 메시지도 파생 범위에 포함된다. 구간 중 개별 메시지만 암호학적으로
회수하는 기능은 제공하지 않는다. 새 멤버에게는 가입 전 멤버십의 epoch 키를 발급하지 않는다.

**전송·저장용 하위 키를 추가로 파생하지 않고 `K_msg(R)`를 직접 사용한다.**
작성자가 R에게 보내는 전송본과 R이 보관하는 로컬 본문은 같은 `K_msg(R)`를 사용하고,
작성자 자기 보관본은 별도 `K_msg(작성자)`를 사용한다.

각 신규 AES-GCM 암호화는 암호학적으로 안전한 난수 생성기(CSPRNG)로 **새 12바이트(96비트) nonce**를 생성한다.
수신자가 본문을 로컬 재봉인할 때도 새 nonce를 생성하며, 받은 전송 nonce를 재사용하지 않는다.
같은 `K_msg(R)`를 사용하는 전송·저장·재발행 전체에 nonce 비재사용 원칙을 적용한다.
무작위 생성은 충돌 가능성을 매우 작게 만들지만 0으로 보장하지는 않는다. 확인 가능한 중복은 재생성한다.
nonce는 공개 값이며 암호문과 함께 전송·저장한다. 확정된 전송본의 재시도는 재암호화 없이 같은 바이트를 그대로 보낸다.
재발행은 새 `delivery_id`와 새 nonce로 암호화한다. `delivery_id`는 키 파생 입력이 아니므로
이를 바꾸어도 `K_msg(R)`는 같고, AAD가 달라도 같은 키·nonce 조합을 재사용하면 안 된다.

```text
profile = "binu-chat-epoch-v1"
header = (profile, scope, transport_kind, room_id, author_id, recipient_id,
          secret_version, membership_epoch, epoch_id, sent_at_ms, message_id, delivery_id)

AAD_wire = E("BINU/WIRE/v1-epoch", header의 각 필드를 위 순서대로)
전송본 = E("BINU/FRAME/v1-epoch", header의 각 필드를 위 순서대로) || nonce12 || ciphertext_and_tag

AAD_local(R) = E("BINU/LOCAL/v1-epoch", profile, scope, room_id, author_id, R,
                 secret_version, membership_epoch, epoch_id, sent_at_ms, message_id)
저장본 = 위 로컬 메타데이터 + nonce12 + ciphertext_and_tag
```

`AAD_wire`와 `AAD_local`은 전송·저장 문맥을 인증하는 공개 데이터이며 별도 암호화 키가 아니다.

`E`는 순서가 고정된 바이너리 인코딩이다. 문자열은 UTF-8 앞에 u16 바이트 길이를 붙이고,
고정 길이 바이트열은 그대로 넣는다. 정수는 big-endian이다. `scope`·`transport_kind`는 u8,
`secret_version`은 u32, `membership_epoch`·`epoch_id`·`sent_at_ms`는 u64다. u64는 JS number로 변환하지 않는다.
`scope`: 1=1:1, 2=그룹. `transport_kind`: 1=1:1 본문, 2=그룹 최초 본문, 3=그룹 재발행 본문.
방·계정 ID는 불변 문자열을 사용한다. 개인 `membership_epoch`는 0이다.
수신 시 profile과 `epoch_id = floor(sent_at_ms / 300000)`의 일치를 검증하고, 미지원 profile은 거부한다.
이 profile은 앱 메시지 포맷이다. 모듈의 방별 K_author 반환 명령 프로필 `0x03`은 유지한다.
기존 메시지를 새 파생식으로 복호화하지 않으며, 앱 전환 시 기존 포맷 처리를 별도로 유지해야 한다.

## 2. 1:1 암호화·복호화

**예시: Bob이 Alice에게 “안녕”을 보낸다.**

### 2.1 최초 Signal 연결

Bob과 Alice는 검증된 상대 신원을 바탕으로 X3DH + Double Ratchet 본문 세션을 만든다.
Signal 메시지 키를 그대로 전달하지 않고 각 폰의 세션 상태와 수신 헤더로 계산한다.
`K_epoch` 전달에는 **본문과 분리된 Signal 제어 세션**을 사용한다. 일반 채팅 세션과도 분리한다.

첫 본문 세션에는 전용 prekey 저장소를 사용한다. 공개키만 서버에 올리고, 개인키는 본문 Signal 상태와
같은 SQLCipher DB에 보관한다. 일회용 prekey가 어떤 서명된 prekey와 짝인지 함께 저장해 키 교체 전의
첫 메시지도 올바른 키로 연다. 일회용 키가 없으면 첫 전송을 보류하며 다른 저장소의 키로 대체하지 않는다.
일회용 개인키 사용 처리·Signal 상태·메시지 저장은 하나의 트랜잭션으로 완료한다.
서버는 같은 `delivery_id`·요청자·대상 신원·방에 대한 재요청에 같은 공개키 묶음을 반환하며,
이미 배포한 일회용 키를 업로드 재시도로 다시 배포하지 않는다.

### 2.2 Bob의 발신과 자기 보관

```text
① Bob이 방 입장 시 받은 상위 키로 K_room을 준비
② message_id·sent_at_ms·epoch_id와 Alice 전송용 delivery_id 확정
③ K_room → K_epoch(Alice) → K_msg(Alice) 파생
④ 본문과 메시지 문맥을 Signal Double Ratchet으로 암호화
⑤ 그 Signal 암호문을 K_msg(Alice) + 새 전송 nonce + AAD_wire로 AES-GCM 봉인
⑥ 서버를 통해 Alice에게 전송본만 전달. K_epoch는 동봉하지 않음

Bob 자기 보관:
  같은 메시지에서 R=Bob으로 K_epoch(Bob) → K_msg(Bob) 파생
  본문을 K_msg(Bob) + 새 저장 nonce + AAD_local(Bob)으로 봉인해 SQLCipher DB에 저장
```

암호화된 본문에는 원래 `room_id, author_id, recipient_id, secret_version, membership_epoch, epoch_id, sent_at_ms, message_id`와
본문을 넣어 외부 헤더와 대조한다. 내부 바이트는 `E("BINU/BODY/v1-epoch", 위 문맥 필드들) || 본문 바이트`다.
Bob 자기 보관본에서도 원본문의 수신자 Alice는 유지하고,
로컬 AAD의 보관 대상만 Bob으로 구분한다.
실제로는 전송 전에 Signal 상태·자기 저장본·수신 권한 원장·전송 outbox를 같은 트랜잭션에 확정한다.

### 2.3 Alice의 최초 열람과 로컬 저장

```text
① Alice는 받은 전송본을 암호문 상태로 저장
② 실제 열람할 때 유효한 K_epoch(Alice)가 없으면 별도 Signal 제어 채널로 해당 epoch 키 요청
③ Bob은 부착·방 잠금 해제·Alice 신원·원수신 권한과 요청한 epoch 범위를 확인
④ Bob → Alice: K_epoch(Alice) + epoch 문맥 + 요청/열람 식별자 + 유효기간을 Signal로 암호화해 전달
⑤ Alice는 응답의 신원·요청·문맥·유효기간을 검증하고 K_epoch를 RAM에 보관
⑥ Alice가 K_msg(Alice)를 계산하고 전송본의 nonce + AAD_wire로 외부 AES-GCM 봉인 해제
⑦ Alice의 Signal 수신 상태로 안쪽 암호문 복호화 → 본문 문맥 검증 → “안녕”
⑧ 본문을 같은 K_msg(Alice) + 새 저장 nonce + AAD_local(Alice)로 재봉인해 SQLCipher DB에 저장
```

Signal 상태·최초 prekey 소비·재봉인 row·중복 기록·inbox 완료를 같은 트랜잭션에 확정한 뒤 ACK한다.
정상 저장 경로에는 평문 본문을 영속화하지 않는다. Signal과 K_msg는 서로 다른 키 계층이다.

### 2.4 과거 열람

```text
Alice:
  저장된 membership_epoch·epoch_id를 확인
  → 유효한 K_epoch(Alice)가 있으면 로컬에서 K_msg(Alice) 계산
  → 없으면 Bob에게 해당 epoch 키 요청 후 계산
  → K_msg(Alice) + 저장된 nonce + AAD_local(Alice)로 로컬 복호화 → 본문

Bob:
  K_room에서 요청한 K_epoch(Alice)를 한 번 계산해 응답
  같은 epoch의 메시지별 K_msg 계산은 Alice가 수행
  자기 이력은 K_epoch(Bob) → K_msg(Bob)을 계산해 저장된 nonce + AAD_local(Bob)으로 복호화
  과거 메시지마다 추가 BLE 요청 없음
```

로컬 재열람에는 Signal 복호화를 반복하지 않는다. 아직 최초 복호화를 못 한 전송본은 Signal이 필요하다.
과거 Signal 키가 없어 최초 전송본을 열 수 없으면, Bob이 자기 저장본을 열어 같은 `message_id`와
새 `delivery_id`로 재발행한다. 필요한 경우 본문 Signal 세션을 새로 확립한다.
재발행도 원수신 권한 확인 후 진행하고, 작성자 보관본이 없으면 복구를 보장하지 않는다.

## 3. 그룹 암호화·복호화

**예시: Bob이 Alice·Carol이 있는 그룹에 “안녕”을 보낸다.**
멤버마다 자기 모듈 루트·상위 키·비밀번호를 사용한다.

### 3.1 최초 Signal 연결

작성자별 Sender Keys 체인을 준비한다. 체인 키와 서명 공개키는 검증된 멤버에게 안전한 1:1 관리 채널로
배포하고, 서명 개인키는 작성자만 가진다. 이 Signal 내부 상태는 BLE의 `K_author`와 별개다.
시간 구간 `K_epoch(R)`는 작성자–수신자별 별도 Signal 제어 채널로만 전달한다.

### 3.2 Bob의 발신과 자기 보관

```text
① Bob이 그룹 입장 시 받은 상위 키로 K_room을 준비
② 최신 서명 멤버십 확인, message_id·sent_at_ms·epoch_id 확정
③ 본문을 Sender Keys로 한 번 암호화·서명 → 공통 내부 암호문

④ Alice용:
   delivery_id_A 생성
   K_room → K_epoch(Alice) → K_msg(Alice) 파생
   공통 내부 암호문 → Alice 대상 Sealed Sender
                   → K_msg(Alice) + 새 nonce + Alice용 AAD_wire로 AES-GCM 봉인

⑤ Carol용:
   delivery_id_C 생성
   K_room → K_epoch(Carol) → K_msg(Carol) 파생
   공통 내부 암호문 → Carol 대상 Sealed Sender
                   → K_msg(Carol) + 새 nonce + Carol용 AAD_wire로 AES-GCM 봉인

⑥ Bob 자기 보관:
   R=Bob으로 K_epoch(Bob) → K_msg(Bob) 파생
   본문을 K_msg(Bob) + 새 저장 nonce + AAD_local(Bob)으로 봉인

⑦ Sender Keys 상태·자기 저장본·원수신자 원장·수신자별 outbox를 원자적 확정
⑧ 각 수신자에게 암호문만 전송. 온라인이어도 K_epoch 선배포 없음
```

공통 그룹 본문은 방·작성자·서버 비밀 버전·메시지 ID·원멤버십 epoch·epoch_id·sent_at_ms와 본문을 포함한다.
공통 본문에 단일 수신자를 넣지 않고, 수신자별 외부 AAD·Sealed Sender 대상·키 요청 신원으로 구분한다.

### 3.3 Alice의 최초 열람과 과거 열람

```text
① 전송본을 암호문 상태로 저장
② 실제 열람 시 유효한 K_epoch(Alice)가 없으면 Bob에게 해당 epoch 키 요청
③ Bob이 원멤버십·epoch의 수신 권한과 현재 멤버 권한·부착·방 잠금 해제를 확인
④ 별도 Signal 제어 채널로 승인된 K_epoch(Alice)와 grant를 수신·검증
⑤ Alice가 K_msg(Alice)를 계산해 전송 nonce + Alice용 AAD_wire로 외부 봉인 해제
⑥ Sealed Sender 해제 → 실제 작성자가 Bob인지 확인
⑦ Bob의 Sender Keys 체인으로 서명 검증·복호화 → 내부/외부 문맥 확인 → 본문
⑧ 같은 K_msg(Alice) + 새 저장 nonce + AAD_local(Alice)로 본문 재봉인
⑨ 체인 상태·재봉인 row·중복 기록·inbox 완료 원자적 확정 → ACK

과거 열람:
  저장된 원멤버십·epoch_id의 유효한 K_epoch(Alice) 사용, 없으면 Bob에게 요청
  → Alice가 K_msg(Alice) 계산 → 저장된 nonce + AAD_local(Alice)로 로컬 복호화
  Bob은 epoch 키만 계산·배급하며 추가 BLE 요청 없음
```

순서가 뒤바뀐 최초 메시지는 한도 내 skipped key로 처리한다. 한도를 넘으면 작성자가 해당 수신자에게만
별도 group-repair Double Ratchet으로 재발행한다. `DR → Sealed Sender → K_msg(R)로 AES-GCM 봉인` 순서이며,
같은 `message_id`·새 `delivery_id`·새 nonce·`transport_kind=3`을 사용한다. 다른 멤버의 Sender Keys 체인은 전진시키지 않는다.

초대·추방 시 새 Sender Keys 체인을 허용된 멤버에게만 배포한다. 신규 멤버에게 가입 전 키를 주지 않고,
추방·탈퇴 멤버에게 grant·갱신·재발행을 중단한다. 권한은 owner가 서명한 멤버십과 원수신자 원장으로 확인한다.
멤버십 최신성은 정상 서버를 신뢰한다. 서버 조회 실패로 15초 멤버십 캐시가 만료되면 신규 발신·키 서빙을 중단한다.

## 4. 부착·키 수명·저장 원칙

- 방 삭제 시 해당 방·작성자의 모듈 `K_author` 레코드를 삭제하고 폰의 RAM 키·평문과 키 제공을 즉시 정리한다.
  모듈이 분리되어 있으면 삭제 대상 모듈·계정·방·작성자를 영속적인 삭제 대기 작업으로 보관한다.
  재연결 시 삭제를 재시도하며, 대기 중에는 방의 키 조회·생성·제공을 금지하고 모듈 삭제 확인 전에는 키 삭제 완료로 처리하지 않는다.
  1:1 펌웨어 명령은 `DESTROY_ROOM_AUTHOR(0x45)`이며 앱 호출 연결은 후속 구현 대상이다.
- **방 입장당 상위 키 발급 1회.** 이후 해당 방의 메시지별 키 계산에는 BLE 왕복이 없다.
  부착 감지용 인증된 BLE liveness는 계속 필요하며, 서버 비밀 조회와 폰 간 키 요청도 별개다.
- `K_author`·`K_room`은 작성자 본인 폰 RAM에만 둔다. 모듈 분리·연결/liveness 만료·방 닫기·백그라운드 잠금·로그아웃 시
  신규 발신·서빙을 중단하고 방 키·epoch 키·메시지 키·평문을 파기한다. 늦게 완료된 작업이 상태를 복원하지 않게 한다.
- 상대에게 받은 `K_epoch(R)`는 유효한 grant 동안만 RAM에서 재사용한다. 캐시 키는
  `(profile, ctx, R, secret_version, membership_epoch, epoch_id)` 전체다. DB·파일 영구 저장은 금지한다.
  계산한 `K_msg`는 현재 복호화·재봉인이 끝나면 파기하고, 다시 필요하면 유효한 epoch 키에서 계산한다.
- grant는 위 epoch 문맥·신원·새 요청 ID·양측 열람/부착 세션 식별자에 결합한다.
  초기 TTL 15초·갱신 5초·응답 제한 5초를 유지한다. 만료는 요청 발신 monotonic 시각 기준이다.
  갱신은 작성자별로 활성 grant ID를 묶어 처리하고, 작성자는 권한·부착 확인 후 유효기간만
  Signal로 인증해 응답한다. 유효한 키를 이미 보유한 수신자에게 K_epoch를 재계산·재전송하지 않는다.
  만료·분리·권한 회수 후에는 키를 파기하고 새 승인으로 재요청한다. 5분 구간 길이와 grant TTL은 별개다.
- 상대 작성자의 분리/revoke/만료는 그 작성자의 키·평문을 잠근다. 다른 작성자 및 자기 발신분은 독립적이다.
  내 모듈 분리·앱 잠금은 내 폰의 비밀 열람 RAM 전체를 파기한다. 분리 감지 지연 때문에 원격 잠금은 즉시 보장이 아니다.
- 서버에는 암호문을 보관할 수 있지만, grant는 암호화된 형태라도 영구 큐·로그에 남기지 않는다.
  제어 채널의 미소비 키 등 grant를 복구할 수 있는 상태도 파기 대상으로 관리한다.
- 작성자 본인의 `K_room`은 해당 방·작성자 이력 전체를, 수신자의 `K_epoch(R)`는
  해당 수신자·멤버십·시간 구간만 파생할 수 있다. 시간 경과·TTL은 키를 암호학적으로 만료시키지 않는다.
  이미 epoch 키·메시지 키·평문을 복사한 상대에게서 회수할 수는 없다.
- 로컬 저장본은 해당 보관 대상의 `K_msg(R)`로 보호된다. Signal 내부 키 삭제의 과거 보호가 로컬 이력에 그대로 적용된다고 주장하지 않는다.
  첨부파일 키·미리보기·렌더 평문에도 해당 메시지의 열람 수명과 파기를 적용한다.

## 5. 작성자 폰의 부하와 구현 범위

- 같은 수신자가 유효한 grant 동안 같은 epoch의 메시지 N개를 열 때, 키 배급을 위한 HKDF 계산·키 전송은
  메시지 N개분에서 epoch 1개분으로 줄어든다. 동시 동일 epoch 요청은 합쳐 처리하고,
  작성자도 잠금 해제 중 동일 문맥의 K_epoch를 제한된 RAM 캐시에 재사용한다.
- grant 갱신에는 키 계산·키 재전송이 없다. 권한 확인과 Signal 제어 응답 비용은 남는다.
- 본문 발신 시 작성자의 메시지별 K_msg 파생·Signal·AES-GCM 암호화는 여전히 필요하다.
  같은 epoch 키를 재사용하므로 epoch 파생만 구간당 한 번 추가된다. 메시지가 구간마다 하나뿐이거나
  여러 과거 구간에 흩어져 있으면 총부하 감소는 보장되지 않는다. 비교 대상은 메시지별 **키 배급 부하**다.
- K_room을 시간마다 다시 만들지 않으므로 시간 구간 변경에 Argon2id·서버 비밀 조회·BLE 왕복은 없다.
  앱의 키 파생·epoch 메타데이터·제어 채널·RAM 수명 관리 변경이 필요하며, 모듈은 기존 K_author 반환을 유지한다.
