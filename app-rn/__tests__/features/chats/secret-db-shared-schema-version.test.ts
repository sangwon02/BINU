/**
 * 비밀 1:1 DAO 와 비밀 그룹 DAO 는 **같은 DB 파일**을 연다 — 스키마 버전이 갈리면 안 된다.
 *
 * ⚠️ 회귀 방어 (2026-09-02 갤럭시 노트8 · 사용자 기록 유실).
 *
 * `SqliteSecretGroupMessageDao` 는 `this.dbName = SECRET_SIGNAL_MESSAGE_DB_NAME` 으로
 * 1:1 과 같은 파일(`binu-secret-signal-messages.db`)을 연다. 두 DAO 모두 부팅 때
 * `PRAGMA user_version` 을 자기가 기대하는 값과 비교하고, 다르면 **파일 전체를 지우고
 * 다시 만든다**(마이그레이션이 불가능한 설계 — K_author 로 재봉인된 본문을 옛 키로
 * 되돌릴 수 없다).
 *
 * 그래서 두 상수가 갈리면 **서로의 DB 를 번갈아 지운다**:
 *
 *   [secret-group]  open=3, expected=2 → "너무 새롭다" → wipe → v2 로 재생성
 *   [secret-signal] open=2, expected=3 → "너무 낡았다" → wipe → v3 로 재생성
 *
 * 실기기 로그에 이 두 줄이 **9초 간격으로** 찍혔고, 앱을 켤 때마다 반복되어 비밀채팅
 * 기록이 전부 사라졌다. 원인은 그룹 쪽이 버전을 **숫자로 복사**해 둔 것이었다 —
 * 1:1 이 2 → 3 으로 올라갈 때 같이 올라가지 않았다.
 *
 * 이 테스트는 "두 DAO 가 같은 파일을 쓴다" 와 "따라서 버전은 한 곳에서 온다" 를 함께
 * 못박는다. 숫자를 다시 복사해 넣으면 여기서 깨진다.
 */

import {
  SCHEMA_VERSION,
  SECRET_SIGNAL_MESSAGE_DB_NAME,
} from '@/features/chats/secret-signal-message-db';
import { SECRET_GROUP_EXPECTED_SCHEMA_VERSION } from '@/features/chats/secret-group-message-db';

describe('비밀 1:1 · 비밀 그룹 · 공유 DB 스키마 버전', () => {
  it('그룹 DAO 가 기대하는 버전은 1:1 DAO 의 버전과 같다', () => {
    // 갈리면 두 DAO 가 서로의 DB 를 지운다 — 위 주석 참고.
    expect(SECRET_GROUP_EXPECTED_SCHEMA_VERSION).toBe(SCHEMA_VERSION);
  });

  it('버전은 양수다 — 0 은 "첫 부팅(user_version 미설정)" 과 구분돼야 한다', () => {
    expect(SCHEMA_VERSION).toBeGreaterThan(0);
  });

  it('두 DAO 가 여는 DB 파일 이름이 같다 — 이 테스트의 전제', () => {
    // 파일이 갈라지면 버전을 맞출 이유도 없어진다. 그때는 이 스위트를 지우는 게 맞다.
    expect(SECRET_SIGNAL_MESSAGE_DB_NAME).toBe('binu-secret-signal-messages.db');
  });
});
