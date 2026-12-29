/**
 * Normal/Secret 채팅 답장(reply) sentinel 코덱.
 *
 * ## WHY 봉투(proto)를 안 건드리는가
 *
 * 답장 대상은 **누가 누구 말에 답했는지** 라는 메타데이터라 서버가 보면 안 된다.
 * Signal 봉투에 필드를 추가하면 `ciphertext` 바깥이라 평문 노출이고, proto 스키마·
 * 코덱·골든 벡터·서버까지 전부 흔들린다.
 *
 * 대신 이미 미디어가 쓰고 있는 규약을 그대로 따른다 — **평문 안에** sentinel +
 * JSON 을 실으면 기존 파이프라인이 그대로 암호화해 주므로 E2E 가 공짜로 따라오고,
 * DAO 스키마도 `bodyText` 하나로 유지된다.
 *
 * 형식:
 *   text  : "<user 텍스트 그대로>"
 *   media : `\x1EMEDIA\x1E`  || JSON   (normal-media-body-codec.ts)
 *   reply : `\x1EREPLY\x1E`  || JSON   (이 파일)
 *
 * ⚠️ Sentinel 은 U+001E 를 쓴다 — U+0000 은 SQLite TEXT 저장 시 문자열 종료로
 * 인식돼 bodyText 가 통째로 truncate 된다 (미디어 코덱 주석의 2026-07-21 실기기
 * 검증 결과를 그대로 따른다).
 *
 * 인용 스냅샷을 **함께 실어 보내는** 이유: 수신자가 원본 메시지를 갖고 있지 않을 수
 * 있다(재설치·방 나갔다 재입장·아직 복호 못 한 메시지). 원본 id 만 보내면 인용이
 * 빈칸으로 뜬다. 스냅샷은 어차피 상대가 이미 받은 내용이라 새로 새는 정보는 없다.
 */

const REPLY_SENTINEL = '\x1EREPLY\x1E';

/** 인용 미리보기에서 잘라 보낼 최대 길이 — 봉투를 불필요하게 키우지 않는다. */
export const REPLY_SNIPPET_MAX = 120;

export interface ReplyQuoteWire {
  /** 원본 메시지 id. 탭하면 스크롤 이동 등에 쓸 수 있다. */
  messageId: string;
  /** 원본 작성자 userId. */
  senderId: string;
  /** 원본 본문 스냅샷 (잘림 가능). 미디어면 빈 문자열일 수 있다. */
  snippet: string;
}

interface ReplySentinelJson {
  quote: ReplyQuoteWire;
  /** 사용자가 실제로 입력한 답장 본문. */
  text: string;
}

/** 인용 + 본문 → sentinel 프리픽스 UTF-8 문자열. */
export function encodeReplyBodyText(quote: ReplyQuoteWire, text: string): string {
  const json: ReplySentinelJson = {
    quote: {
      messageId: quote.messageId,
      senderId: quote.senderId,
      snippet: quote.snippet.slice(0, REPLY_SNIPPET_MAX),
    },
    text,
  };
  return REPLY_SENTINEL + JSON.stringify(json);
}

/** 답장 봉투인지 판정 (O(1) prefix 비교). */
export function isReplyBodyText(text: string): boolean {
  return text.startsWith(REPLY_SENTINEL);
}

export interface DecodedReplyBodyText {
  quote: ReplyQuoteWire;
  text: string;
}

/**
 * sentinel 문자열 → 인용 + 본문.
 *
 * 깨진 payload 에 throw 하지 않고 `null` 을 돌려준다 — 답장 하나가 깨졌다고 방 전체
 * 렌더가 죽으면 안 된다. 호출부는 null 이면 원문 그대로(평문 취급) 보여주면 된다.
 */
export function decodeReplyBodyText(text: string): DecodedReplyBodyText | null {
  if (!isReplyBodyText(text)) return null;
  try {
    const parsed = JSON.parse(text.slice(REPLY_SENTINEL.length)) as ReplySentinelJson;
    if (typeof parsed !== 'object' || parsed === null) return null;
    const { quote, text: body } = parsed;
    if (typeof body !== 'string') return null;
    if (
      typeof quote !== 'object' ||
      quote === null ||
      typeof quote.messageId !== 'string' ||
      typeof quote.senderId !== 'string' ||
      typeof quote.snippet !== 'string'
    ) {
      return null;
    }
    return { quote, text: body };
  } catch {
    return null;
  }
}
