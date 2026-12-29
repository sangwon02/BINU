# Phase 2 · NVS 스키마 · nRF52840 · Flash · 레이아웃

> 2026-09-12: 현행 1:1 방별 상위 키 생성·조회·삭제 경로(`0x43/0x44/0x45`, NVS `0x7000~0x70ff`)는
> [ROOM_AUTHOR_PROTOCOL.md](../firmware_optb/ROOM_AUTHOR_PROTOCOL.md)가 정본이다. 기존 명령/namespace와 분리하며 앱 연결은 후속 작업이다.


**대상**: nRF52840 · Zephyr NCS · Firmware · 개발자.
**정본**: `팀원버전/docs/BINU_FINAL_ARCHITECTURE.md` § 5 · § 6.
**Wire · 계약**: `docs/PHASE2_BLE_WIRE_SPEC.md`.

## 개요

nRF52840 · **1 MB · Flash** · 중 · Zephyr · NVS (Non-Volatile Storage) · 파티션 · 활용. NVS · 는 · key-value · 스토어 · flash · wear leveling · Zephyr · 라이브러리 · `zephyr/fs/nvs.h`.

## 저장 · 대상 · 요약 (정본 § 5)

```
영구:
  identity_priv (Ed25519, 32B)
  K_seal (AES-256, 32B)
  TOFU 페어링 지문 (16B)

방별 (정적 · write-once):
  K_self_R per room (32B)
  K_recv per (room, peer) (32B)

방별 상태 (동적 flag):
  lock_state per (room, peer) (1B)
```

## Zephyr NVS · 개념

- **파티션**: `storage_partition` · devicetree · overlay · 정의.
- **Sector**: 4KB · NAND · flash · erase unit · 여러 · 개 · 그룹.
- **Key ID**: u16 · 값 · 슬롯 · 식별자.
- **Wear leveling**: NVS · 라이브러리 · 자동 · sector · 로테이션 · 앱 · 개입 · 없음.

## Key ID · 네임스페이스

```c
#define BINU_NVS_KEY_IDENTITY_PRIV        0x0001  // 32B Ed25519 priv
#define BINU_NVS_KEY_K_SEAL               0x0002  // 32B AES-256
#define BINU_NVS_KEY_PAIRING_FINGERPRINT  0x0003  // 16B TOFU

// 방별 · roomId → 슬롯 ID 매핑 · 관리 인덱스
#define BINU_NVS_KEY_ROOM_INDEX           0x0010  // roomId · slot_id · 매핑 테이블

// 현장 고장 기록 · 404B 한 항목 · 비밀 아님 · 초기화(0x73) 대상 아님 (firmware_optb/src/fault_log.c)
#define BINU_OB_NVS_KEY_FAULT_LOG         0x0020

// 방별 · 실 데이터 슬롯 · 0x0100 ~ 0x0FFF (~3840 slots)
#define BINU_NVS_KEY_ROOM_SELF_BASE       0x0100  // K_self_R · base
#define BINU_NVS_KEY_ROOM_PEER_BASE       0x1000  // K_recv · base
#define BINU_NVS_KEY_ROOM_LOCK_BASE       0x2000  // lock_state · base
```

**Room · Index · 구조**:

```
struct room_index_entry {
    char room_id[64];      // UTF-8 · null-padded
    uint16_t slot_id;       // 이 방의 · 슬롯 · 오프셋 (0 ~ MAX_ROOMS-1)
    uint8_t peer_count;
    uint8_t reserved;
};

#define BINU_MAX_ROOMS   256
```

방 · R · 의 · 슬롯 · id · 를 · 얻으면:
- `K_self_R` · = · `read(BINU_NVS_KEY_ROOM_SELF_BASE + slot_id)`
- `K_recv[peer_i]` · = · `read(BINU_NVS_KEY_ROOM_PEER_BASE + (slot_id * MAX_PEERS_PER_ROOM) + i)`
- `lock_state[peer_i]` · = · `read(BINU_NVS_KEY_ROOM_LOCK_BASE + (slot_id * MAX_PEERS_PER_ROOM) + i)`

**MAX_PEERS_PER_ROOM · 결정**: 1:1 · 방 · = · 1 · 그룹 · = · 다수. 정본 · § 5 · "방 100 개 · 기준 · 총 · ~10KB". 그룹 · 방 · 상한 · 팀 · 결정 · **일단 · 16 · peer / 방 · 상한** (16 * 32B = 512B / 방).

## 실제 · Flash · 사용량 · 어림

**256 방 × (32B · self + 16 peer × (32B + 1B)) ≈ 256 × (32 + 528) ≈ 143 KB**.

nRF52840 · 1 MB · 여유 · 충분. NVS · 파티션 · **192 KB · 할당** · 권장 (wear leveling · 마진 · 포함).

## Wear Leveling · 설계

- NVS · 라이브러리 · 자동 · sector · 로테이션 · 앱 · 개입 · 없음.
- **write · 빈도**:
  - `identity_priv` · `K_seal` · 최초 · 부팅 · 1 회 · 마모 · 무관.
  - `K_self_R` · `K_recv` · 방 · 개설 · 시 · 1 회 · 마모 · 무관.
  - **`lock_state` · 매 · presence · 이벤트 · flip** · 초당 · 여러 · 회 · 가능성 · 있음.

**`lock_state` · 마모 · 대응**:
- 정본 · § 6 · Note: "lock_state · flag · 만 · write (수 · byte) · NVS · 마모 · atomicity · 부담 · 미미".
- **최악** · 초당 · 1 · flip · 24 · 시간 · = · 86400 · writes/day.
- Zephyr · NVS · flash · 셀 · 10000 · write · 사이클 · 어림 (실제 · 훨씬 · 여유).
- 방 · 100 · 개 · × · 16 · peer · = · 1600 · flag · 슬롯 · sector · 나눠서 · 로테이션 · 충분.

**Alternative** · lock_state · 를 · **RAM · 만 · 저장** · flash · 미기록 · 모듈 · 리셋 · 시 · default · unlocked · 로 · 초기화. 정본 · § 6 · 은 · NVS · 저장 · 명시 · 하지만 · flash · 마모 · 우려 · 크면 · 이 · 옵션 · 팀 · 논의.

## 초기 · 부팅 · 시퀀스

1. Flash · 첫 · boot · `identity_priv` · slot · 미존재.
2. `nrf_cc310_TRNG` · 32B · 생성 · `identity_priv` · 저장.
3. `K_seal` · TRNG · 32B · 생성 · 저장.
4. `pairing_fingerprint` · TRNG · 16B · 생성 · 저장.
5. `room_index` · 빈 · 배열 · 저장.
6. Ready · advertising · Mutual Auth · 대기.

## Room 개설 · 시퀀스 (`mintRoomKeys`)

1. `room_index` · 조회 · 존재 · 여부 · 확인 · 존재 · → · `status=0x04` · duplicate.
2. Free · slot · 검색 · 없으면 · `status=0x05` · NVS · full.
3. `K_self_R` · TRNG · 32B · 저장.
4. 각 · peer · `K_recv` · TRNG · 32B · 저장.
5. `lock_state` · default · unlocked · 저장.
6. `room_index` · 갱신 · (roomId · → · slot_id).
7. 응답 · 반환.

**Atomicity**: NVS · 는 · 단일 · write · atomic · 하지만 · 다중 · slot · 갱신 · 은 · 아님. **부분 · 실패 · 대응**:
- Step 4 · 실패 · 시 · Step 3 · 되돌리기 · 어려움 · 대신 · **roll-forward** · 방식 · `room_index` · 갱신 · 을 · **마지막에** · 수행 · 실패 시 · orphan · slot · 은 · 다음 · 부팅 · 시 · GC.

## Room 파괴 · 시퀀스 (`destroyRoom`)

1. `room_index` · 조회 · slot_id · 획득.
2. `K_self_R` · slot · **zeroize · 32B 0x00** · write · flash · 오래된 · 값 · overwrite.
3. 각 · peer · `K_recv` · slot · zeroize.
4. `lock_state` · slot · zeroize.
5. `room_index` · 에서 · 항목 · 삭제.
6. NVS · defrag · 자동 · sector · reclaim.

## Flash · GC · 부팅 · 시

부팅 · 시 · `room_index` · 순회 · orphan · slot · 삭제 · (인덱스 · 에 · 없는 · slot). NVS · 여유 · 유지.

## Tamper · Detection

nRF52840 · 하드웨어 · `APPROTECT_LOCK` · Phase 3 · 대상. Phase 2 · MVP · 는 · 소프트 · 감지 · 만:
- `SEGGER_RTT` · 활성 · flag · 부팅 · 시 · 체크 · debug 접근 · 있으면 · `Ping · status=0x02 · tamper_detected` · 앱 · 잠금 · UI.

## 미결정 · 논의 · 지점

1. **MAX_PEERS_PER_ROOM · 상한** · 16 · 32 · 100?
2. **lock_state · flash · vs · RAM** · 마모 · 실측 · 후 · 결정.
3. **NVS · 파티션 · 크기** · devicetree · overlay · 최종 · 확정.
4. **Wear leveling · 커스텀 vs · Zephyr · 기본** · 기본 · 충분 · 예상.
5. **부팅 · GC · 정책** · 시작 · 시간 · 오래 · 걸리면 · Lazy · GC.

## 참고 · Zephyr · 문서

- Zephyr NVS: https://docs.zephyrproject.org/latest/services/storage/nvs/nvs.html
- nRF Connect SDK · flash · security: https://docs.nordicsemi.com/bundle/ncs-latest/page/nrf/security/nvs_security.html
- APPROTECT: https://docs.nordicsemi.com/bundle/ps_nrf52840/page/mpu.html
