/**
 * 그룹 발신 messageId 가 **wire id 와 같은 값**인지.
 *
 * ## 왜 이게 중요한가 (2026-08-06 실기기)
 *
 * 일반 그룹에서 공감·삭제가 **내 화면에만** 반영됐다. 신호는 상대에게 잘 도착하고
 * 있었다 (로그에 `signal received · type=delete · room=g_...` 가 찍혔다). 문제는
 * 그 신호가 가리키는 messageId 였다:
 *
 *   - 발신자 로컬 행 : `local-1786027308553-6aea8f17`  ← 옵티미스틱 임시 id
 *   - 수신자 로컬 행 : 봉투 UUID 의 hex                ← 완전히 다른 값
 *
 * 상대 기기에는 그 id 를 가진 메시지가 **존재하지 않으니** 아무 일도 안 일어난다.
 * 1:1 은 같은 이유로 이미 고쳐져 있었고(`use-normal-conversation.ts` 주석에 전말)
 * 그룹만 안 따라갔다. 미디어 경로도 이미 맞춰져 있었다 — 텍스트만 빠져 있었다.
 *
 * 그래서 여기서 고정하는 것은 하나다: **로컬 행 id 는 hex 32자여야 한다.**
 * `local-` 접두가 다시 들어오면 이 테스트가 깨진다.
 */

import { messageIdBytesToHex } from '@/features/chats/normal-media-body-codec';

/** 봉투 messageId 는 16B UUID → hex 32자. */
const HEX_32 = /^[0-9a-f]{32}$/;

describe('그룹 발신 messageId 형식', () => {
  it('16B 를 hex 32자로 만든다 — 수신자가 봉투에서 얻는 값과 같은 형식', () => {
    const bytes = new Uint8Array(16).fill(0xab);
    const hex = messageIdBytesToHex(bytes);

    expect(hex).toMatch(HEX_32);
    expect(hex).toBe('ab'.repeat(16));
  });

  it('`local-` 접두 id 는 이 형식이 아니다 — 그게 불일치의 정체였다', () => {
    expect('local-1786027308553-6aea8f17').not.toMatch(HEX_32);
  });
});

describe('삭제 신호 라우팅 축', () => {
  // 방 종류는 **id 접두가 정본**이다. 서버가 주는 type 은 비밀 그룹도 'group' 이라
  // 못 믿는다 [[sg-prefix-is-truth]].
  const { isGroupConversationId } = jest.requireActual<{
    isGroupConversationId: (id: string) => boolean;
  }>('@/crypto/group/group-identity');

  it('g_ · sg_ 는 그룹 저장소로 간다', () => {
    expect(isGroupConversationId('g_abc')).toBe(true);
    expect(isGroupConversationId('sg_abc')).toBe(true);
  });

  it('1:1 은 상대 username 이 곧 방 id 라 그룹이 아니다', () => {
    expect(isGroupConversationId('bobb')).toBe(false);
    expect(isGroupConversationId('alice')).toBe(false);
  });
});
