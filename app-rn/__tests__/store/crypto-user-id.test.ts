/**
 * 서버 등록용 사용자 id 판정 (2026-09-16).
 *
 * 로그인 중에는 auth store 의 username 자리에 **전화번호**가 들어 있다. 그걸 서버에
 * 보내면 전화번호 키의 identity 행이 생기고, prekey 업로드는 진짜 id 로 조회해 404 를
 * 영원히 맞는다 — 상대 화면에 "상대가 아직 E2EE 키를 등록하지 않았습니다" 가 뜨는
 * 원인이었다. 자세한 경위는 `serverRegistrationUserId` 주석.
 */

import { serverRegistrationUserId } from '@/store/crypto-user-id';

describe('serverRegistrationUserId', () => {
  it('토큰이 없으면 username 이 있어도 id 를 주지 않는다 — 그 자리는 전화번호일 수 있다', () => {
    // 로그인 1단계 직후의 실제 모양: 자리표시자 = 정규화된 전화번호, 토큰 = 없음.
    expect(serverRegistrationUserId('01026639045', null)).toBeNull();
    expect(serverRegistrationUserId('01026639045', '')).toBeNull();
  });

  it('토큰이 있으면 username 은 서버가 알려 준 canonical id 다 — 그대로 쓴다', () => {
    expect(serverRegistrationUserId('u1fxp5tbgvcy9', 'tok-1')).toBe('u1fxp5tbgvcy9');
  });

  it('토큰이 있어도 username 이 비어 있으면 없다고 답한다', () => {
    expect(serverRegistrationUserId('', 'tok-1')).toBeNull();
    expect(serverRegistrationUserId('   ', 'tok-1')).toBeNull();
  });

  it('앞뒤 공백은 걷어낸다 — 서버 키와 글자 단위로 같아야 한다', () => {
    expect(serverRegistrationUserId('  alice ', 'tok-1')).toBe('alice');
  });
});
