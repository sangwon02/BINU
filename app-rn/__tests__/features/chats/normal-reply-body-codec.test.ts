/**
 * 답장 sentinel 코덱.
 *
 * 답장 메타데이터는 **평문 안에** 실려 기존 파이프라인이 그대로 암호화한다 —
 * 봉투(proto)에 넣으면 ciphertext 바깥이라 "누가 누구 말에 답했는지" 가 서버에
 * 노출된다. 그래서 미디어와 같은 sentinel 규약을 따른다.
 */

import { decodeMediaBodyText, isMediaBodyText } from '@/features/chats/normal-media-body-codec';
import {
  REPLY_SNIPPET_MAX,
  decodeReplyBodyText,
  encodeReplyBodyText,
  isReplyBodyText,
} from '@/features/chats/normal-reply-body-codec';

const QUOTE = { messageId: 'm_1', senderId: 'alice', snippet: '원본 메시지' };

describe('normal-reply-body-codec', () => {
  it('인용 + 본문을 왕복한다', () => {
    const wire = encodeReplyBodyText(QUOTE, '답장이야');
    expect(isReplyBodyText(wire)).toBe(true);
    expect(decodeReplyBodyText(wire)).toEqual({ quote: QUOTE, text: '답장이야' });
  });

  it('긴 인용은 잘라 보낸다 (봉투를 불필요하게 키우지 않는다)', () => {
    const long = 'ㄱ'.repeat(500);
    const decoded = decodeReplyBodyText(encodeReplyBodyText({ ...QUOTE, snippet: long }, 'hi'));
    expect(decoded?.quote.snippet).toHaveLength(REPLY_SNIPPET_MAX);
  });

  it('순수 텍스트는 답장으로 오인하지 않는다', () => {
    expect(isReplyBodyText('그냥 텍스트')).toBe(false);
    expect(decodeReplyBodyText('그냥 텍스트')).toBeNull();
  });

  it('미디어 봉투와 서로 오인하지 않는다 (sentinel 이 다르다)', () => {
    const reply = encodeReplyBodyText(QUOTE, 'hi');
    expect(isMediaBodyText(reply)).toBe(false);
    expect(() => decodeMediaBodyText(reply)).toThrow();
  });

  it('본문에 sentinel 문자가 들어가도 깨지지 않는다', () => {
    const nasty = `\x1EMEDIA\x1E{"body":"fake"}`;
    const decoded = decodeReplyBodyText(encodeReplyBodyText(QUOTE, nasty));
    expect(decoded?.text).toBe(nasty);
  });

  it('깨진 payload 는 throw 하지 않고 null — 답장 하나가 방 전체 렌더를 죽이면 안 된다', () => {
    expect(decodeReplyBodyText('\x1EREPLY\x1E{not json')).toBeNull();
    expect(decodeReplyBodyText('\x1EREPLY\x1E{"text":"no quote"}')).toBeNull();
    expect(decodeReplyBodyText('\x1EREPLY\x1E{"quote":{"messageId":1},"text":"x"}')).toBeNull();
  });

  it('개행·유니코드 본문을 보존한다', () => {
    const text = '여러\n줄\t그리고 이모지 🙂';
    expect(decodeReplyBodyText(encodeReplyBodyText(QUOTE, text))?.text).toBe(text);
  });
});
