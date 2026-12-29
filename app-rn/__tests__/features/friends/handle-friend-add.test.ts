/**
 * 고유번호(@핸들)로 친구추가 — 입력 정규화와 엔드포인트 공개 여부.
 *
 * 서버는 username PK 와 handle 을 **둘 다** 문자열 동등으로 매칭한다. 사람은 프로필에
 * `@user_ab12cd` 로 적힌 걸 그대로 복사해 오는데, 그러면 `@` 때문에 못 찾는다.
 */

import { endpoints, publicPaths } from '@/api/endpoints';
import {
  addFriendErrorToKorean,
  normalizeFriendHandleInput,
} from '@/features/friends/friends-model';

describe('normalizeFriendHandleInput', () => {
  it('맨 앞 @ 를 벗긴다', () => {
    expect(normalizeFriendHandleInput('@user_ab12cd')).toBe('user_ab12cd');
  });

  it('@ 가 없으면 그대로 둔다 — 아이디로 넣어도 계속 동작해야 한다', () => {
    expect(normalizeFriendHandleInput('tester1')).toBe('tester1');
  });

  it('앞뒤 공백을 지운다 — 복사해 오면 자주 딸려 온다', () => {
    expect(normalizeFriendHandleInput('  @user_ab12cd  ')).toBe('user_ab12cd');
    expect(normalizeFriendHandleInput(' tester1 ')).toBe('tester1');
  });

  it('중간의 @ 는 안 건드린다 — 조용히 고치면 뭘 잘못 넣었는지 알 수 없다', () => {
    expect(normalizeFriendHandleInput('user@name')).toBe('user@name');
  });

  it('@ 하나만 넣으면 빈 문자열 — 제출 버튼이 막힌다', () => {
    expect(normalizeFriendHandleInput('@')).toBe('');
  });
});

describe('handle check 엔드포인트', () => {
  it('public 이 아니다 — 로그인 없이 핸들 공간을 훑을 수 없어야 한다', () => {
    // ⚠️ 이 단언이 이 기능의 가장 값싼 방어선이다. public 으로 새면 응답에 소유자
    // 정보가 없더라도 "그 핸들이 존재하는가" 를 무제한으로 물을 수 있다.
    expect(publicPaths).not.toContain(endpoints.handleCheck);
  });

  it('가입 화면이 쓰는 두 조회는 반대로 public 이어야 한다 — 로그인 전에 부른다', () => {
    expect(publicPaths).toContain(endpoints.handleSuggest);
    expect(publicPaths).toContain(endpoints.usernameCheck);
  });
});

describe('친구추가 실패 문구', () => {
  it('못 찾으면 고유번호 기준으로 안내한다', () => {
    expect(addFriendErrorToKorean('API 404: Target user not found')).toBe(
      '해당 고유번호의 사용자를 찾을 수 없습니다.',
    );
  });

  it('내가 차단한 사람이면(409 blocked) 차단 해제를 안내한다 (2026-10-27)', () => {
    expect(addFriendErrorToKorean('API 409: blocked')).toBe(
      '차단한 사용자예요. 설정에서 차단을 해제한 뒤 추가해 주세요.',
    );
  });
});
