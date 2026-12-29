/**
 * 답장 표시 로직 (순수 함수).
 *
 * 렌더 컴포넌트가 4개라 같은 로직을 복붙하면 어긋난다 — 실제로 글자색 버그가 그렇게
 * 네 곳에 동시에 있었다. 여기서 한 번만 검증한다.
 */

import { REPLY_SNIPPET_MAX, encodeReplyBodyText } from '@/features/chats/normal-reply-body-codec';
import { encodeTtlBodyText } from '@/features/chats/normal-ttl-body-codec';
import { quoteFromMessage, resolveReplyBody } from '@/features/chats/reply-view-model';
import { encodeMediaRefPayload } from '@/features/media/media-envelope';

const QUOTE = { messageId: 'm_1', senderId: 'alice', snippet: '원본' };

/**
 * U+001E 는 코드로 만든다 — 소스에 원시 제어문자를 넣으면
 * `no-binary-source` 가드가 잡는다 (실제로 이 파일이 한 번 걸렸다).
 */
const SEP = String.fromCharCode(0x1e);

/** 미디어 본문은 prefix 로만 판별되므로 실제 MediaBody 를 만들 필요가 없다. */
const MEDIA_BODY_TEXT = `${SEP}MEDIA${SEP}{"body":"AAAA","filename":"p.jpg"}`;

/** 파일키가 인용에 실리는지 단언하려면 키가 눈에 띄어야 한다 — 32B 를 0x7a 로 채운다. */
const FILE_KEY = new Uint8Array(32).fill(0x7a);

function largeVideoBody(name: string): string {
  return encodeMediaRefPayload({
    type: 'video',
    mime: 'video/mp4',
    name,
    size: 3_000_000_000,
    mediaId: 'md_secret_1',
    fileKey: FILE_KEY,
    chunkSize: 1_048_576,
    chunkCount: 2861,
  });
}

describe('resolveReplyBody', () => {
  it('일반 텍스트는 그대로 통과하고 인용은 없다', () => {
    expect(resolveReplyBody('안녕')).toEqual({ text: '안녕', quote: null });
  });

  it('답장은 본문과 인용으로 나뉜다 (sentinel 이 화면에 새지 않는다)', () => {
    const wire = encodeReplyBodyText(QUOTE, '답장');
    const out = resolveReplyBody(wire);
    expect(out.text).toBe('답장');
    expect(out.quote).toEqual(QUOTE);
    expect(out.text).not.toContain(SEP);
  });

  it('깨진 답장 payload 는 원문을 보존한다 (본문이 사라지면 안 된다)', () => {
    const broken = `${SEP}REPLY${SEP}{not json`;
    expect(resolveReplyBody(broken)).toEqual({ text: broken, quote: null });
  });
});

describe('quoteFromMessage', () => {
  it('텍스트 메시지를 인용으로 만든다', () => {
    expect(
      quoteFromMessage({ messageId: 'm_9', senderId: 'bob', bodyText: '원본 텍스트' }),
    ).toEqual({ messageId: 'm_9', senderId: 'bob', snippet: '원본 텍스트' });
  });

  it('미디어 메시지는 sentinel JSON 대신 빈 스니펫 — 표시 계층이 "미디어" 로 대체', () => {
    const quote = quoteFromMessage({
      messageId: 'm_10',
      senderId: 'bob',
      bodyText: MEDIA_BODY_TEXT,
    });
    expect(quote.snippet).toBe('');
  });

  it('답장에 답장하면 중첩을 펼치지 않고 안쪽 본문만 인용한다', () => {
    const inner = encodeReplyBodyText(QUOTE, '첫 답장');
    const quote = quoteFromMessage({ messageId: 'm_11', senderId: 'bob', bodyText: inner });
    expect(quote.snippet).toBe('첫 답장');
    expect(quote.snippet).not.toContain(SEP);
  });

  /**
   * 대용량 동영상은 본문이 media_ref 봉투(파일키 base64 포함)다. 인용 스니펫은 상대에게
   * 그대로 전송되므로 봉투 원문이 실리면 파일키가 평문으로 새어 나간다 —
   * 2026-08-05 비밀 1:1 에서 실제로 그랬다. 라벨로 갈아끼운다.
   */
  it('대용량 동영상(media_ref)은 파일키·mediaId 없이 라벨만 인용한다', () => {
    const body = largeVideoBody('여행.mp4');
    const quote = quoteFromMessage({ messageId: 'm_13', senderId: 'bob', bodyText: body });
    expect(quote.snippet).toBe('🎬 여행.mp4');
    // 봉투의 어떤 조각도 스니펫에 남으면 안 된다.
    expect(quote.snippet).not.toContain('media_ref');
    expect(quote.snippet).not.toContain('file_key');
    expect(quote.snippet).not.toContain('md_secret_1');
    expect(quote.snippet).not.toContain('enp6'); // base64(0x7a 0x7a 0x7a) — 파일키 앞부분
    expect(quote.snippet).not.toContain('{');
  });

  it('이름 없는 media_ref 는 기본 라벨로 대체된다', () => {
    const quote = quoteFromMessage({
      messageId: 'm_14',
      senderId: 'bob',
      bodyText: largeVideoBody(''),
    });
    expect(quote.snippet).toBe('🎬 동영상');
  });

  /**
   * 발신자 로컬 행은 TTL 껍질째 저장된다(bf49cf6 — 수신측만 저장 전에 벗긴다).
   * 스와이프 답장은 그 raw 행을 그대로 넘기므로, 여기서 안 벗기면
   * `\x1ETTL\x1E{"sec":3}\x1E…` 원문이 답장 바와 상대 전송 인용에 실린다.
   */
  it('내 3초펑(TTL 껍질째 저장된) 텍스트를 인용하면 사용자 텍스트만 실린다', () => {
    const quote = quoteFromMessage({
      messageId: 'm_15',
      senderId: 'me',
      bodyText: encodeTtlBodyText(3, '펑 메시지'),
    });
    expect(quote.snippet).toBe('펑 메시지');
    expect(quote.snippet).not.toContain(SEP);
  });

  it('TTL 이 미디어를 감싼 경우에도 미디어 규칙(빈 스니펫)이 적용된다', () => {
    const quote = quoteFromMessage({
      messageId: 'm_16',
      senderId: 'me',
      bodyText: encodeTtlBodyText(3, MEDIA_BODY_TEXT),
    });
    expect(quote.snippet).toBe('');
  });

  it('TTL 이 답장을 감싼 경우에도 안쪽 본문만 인용한다', () => {
    const inner = encodeReplyBodyText(QUOTE, '펑 답장');
    const quote = quoteFromMessage({
      messageId: 'm_17',
      senderId: 'me',
      bodyText: encodeTtlBodyText(3, inner),
    });
    expect(quote.snippet).toBe('펑 답장');
    expect(quote.snippet).not.toContain(SEP);
  });

  it('긴 본문은 잘라 인용한다', () => {
    const quote = quoteFromMessage({
      messageId: 'm_12',
      senderId: 'bob',
      bodyText: 'ㄱ'.repeat(500),
    });
    expect(quote.snippet).toHaveLength(REPLY_SNIPPET_MAX);
  });
});
