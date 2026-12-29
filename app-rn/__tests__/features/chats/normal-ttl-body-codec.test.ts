/**
 * 메시지 타이머(TTL) sentinel 코덱.
 *
 * 여기서 고정하는 것:
 *   1. 타이머가 없으면 **아무것도 붙이지 않는다** (빈 헤더 자체가 신호가 된다)
 *   2. 미디어·답장 봉투를 **감싸도 안쪽이 그대로 살아 있다** (조합 가능)
 *   3. 깨진 헤더는 예외 대신 null — 타이머 하나 못 읽었다고 대화를 잃지 않는다
 */

import { encodeMediaBodyText, isMediaBodyText } from '@/features/chats/normal-media-body-codec';
import { encodeReplyBodyText, isReplyBodyText } from '@/features/chats/normal-reply-body-codec';
import {
  decodeTtlBodyText,
  encodeTtlBodyText,
  isTtlBodyText,
  stripTtlBodyText,
} from '@/features/chats/normal-ttl-body-codec';

describe('타이머 씌우기', () => {
  it('초를 실어 감싸고 다시 벗긴다', () => {
    const wire = encodeTtlBodyText(3, '안녕');

    expect(isTtlBodyText(wire)).toBe(true);
    expect(decodeTtlBodyText(wire)).toEqual({ sec: 3, body: '안녕' });
  });

  it('0 이하는 감싸지 않는다 — 빈 헤더가 곧 신호가 되어선 안 된다', () => {
    expect(encodeTtlBodyText(0, '안녕')).toBe('안녕');
    expect(encodeTtlBodyText(-5, '안녕')).toBe('안녕');
    expect(isTtlBodyText(encodeTtlBodyText(0, '안녕'))).toBe(false);
  });

  it('소수는 내림 · 상한을 넘으면 24시간으로 자른다', () => {
    expect(decodeTtlBodyText(encodeTtlBodyText(3.9, 'x'))?.sec).toBe(3);
    expect(decodeTtlBodyText(encodeTtlBodyText(999_999, 'x'))?.sec).toBe(24 * 60 * 60);
  });

  it('본문에 구분자가 들어 있어도 첫 구분자에서만 자른다', () => {
    // 사용자가 U+001E 를 입력할 일은 거의 없지만, 들어와도 본문이 잘리면 안 된다.
    const body = 'a\x1Eb\x1Ec';
    expect(decodeTtlBodyText(encodeTtlBodyText(5, body))).toEqual({ sec: 5, body });
  });
});

describe('다른 봉투와의 조합', () => {
  it('미디어 봉투를 감싸도 안쪽이 그대로다', () => {
    const media = encodeMediaBodyText({
      contentType: 'image/jpeg',
      originalSize: 1024,
      attachmentId: 'att1',
      digest: new Uint8Array(32).fill(9),
      mediaKey: new Uint8Array(32).fill(7),
      mediaNonce: new Uint8Array(12).fill(8),
    });
    const wire = encodeTtlBodyText(10, media);

    const decoded = decodeTtlBodyText(wire);
    expect(decoded?.sec).toBe(10);
    // 껍질을 벗기면 미디어 코덱이 자기 것으로 알아본다 — 미디어 코덱은 한 줄도
    // 안 바뀐다.
    expect(isMediaBodyText(decoded?.body ?? '')).toBe(true);
  });

  it('답장 봉투를 감싸도 안쪽이 그대로다', () => {
    const reply = encodeReplyBodyText(
      { messageId: 'm1', senderId: 'alice', snippet: '원문' },
      '답장',
    );
    const wire = encodeTtlBodyText(5, reply);

    expect(decodeTtlBodyText(wire)?.sec).toBe(5);
    expect(isReplyBodyText(stripTtlBodyText(wire))).toBe(true);
  });
});

describe('망가진 입력', () => {
  it('타이머가 없으면 null · 본문은 원문 그대로', () => {
    expect(decodeTtlBodyText('그냥 텍스트')).toBeNull();
    expect(stripTtlBodyText('그냥 텍스트')).toBe('그냥 텍스트');
  });

  it('헤더가 깨져도 예외를 던지지 않는다', () => {
    for (const broken of [
      '\x1ETTL\x1E',
      '\x1ETTL\x1E{깨진 json}\x1E본문',
      '\x1ETTL\x1E{"sec":0}\x1E본문',
      '\x1ETTL\x1E{"sec":"3"}\x1E본문',
      '\x1ETTL\x1E{"sec":3}본문',
    ]) {
      expect(decodeTtlBodyText(broken)).toBeNull();
      // 못 읽으면 원문을 그대로 보여 준다 — 메시지가 통째로 사라지는 것보다 낫다.
      expect(stripTtlBodyText(broken)).toBe(broken);
    }
  });
});
