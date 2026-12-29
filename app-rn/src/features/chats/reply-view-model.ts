/**
 * 답장 표시용 순수 헬퍼.
 *
 * 렌더 컴포넌트가 4개(비밀 1:1·비밀 그룹·일반 1:1·일반 그룹)라 같은 로직을 복붙하면
 * 어긋난다 — 실제로 글자색 버그가 그렇게 네 곳에 동시에 존재했다. 순수 함수로 빼서
 * 한 곳에서 테스트한다.
 */

import {
  MEDIA_KIND,
  decodeMediaRefPayloadOrNull,
  mediaKindOfType,
  mediaPreviewLabel,
} from '@/features/media/media-envelope';

import { isMediaBodyText } from './normal-media-body-codec';
import { REPLY_SNIPPET_MAX, decodeReplyBodyText } from './normal-reply-body-codec';
import type { ReplyQuoteWire } from './normal-reply-body-codec';
import { stripTtlBodyText } from './normal-ttl-body-codec';

export interface ReplyAwareBody {
  /** 화면에 보여줄 본문 — 답장이면 sentinel 을 벗긴 사용자 텍스트. */
  text: string;
  /** 답장이면 인용, 아니면 null. */
  quote: ReplyQuoteWire | null;
}

/**
 * 저장된 bodyText → 표시용 본문 + 인용.
 *
 * 답장이 아니거나 payload 가 깨졌으면 원문을 그대로 돌려준다 — 답장 하나가 깨졌다고
 * 본문이 사라지면 안 된다.
 */
export function resolveReplyBody(bodyText: string): ReplyAwareBody {
  const decoded = decodeReplyBodyText(bodyText);
  if (decoded === null) return { text: bodyText, quote: null };
  return { text: decoded.text, quote: decoded.quote };
}

/**
 * 대용량 동영상 본문(`media_ref` 봉투) → 사람이 읽는 인용 라벨. 봉투가 아니면 null.
 *
 * 큰 동영상은 파일 바이트가 아니라 작은 JSON 봉투가 본문이고, 그 안에 `file_key`
 * (base64 32B 파일키)와 `media_id` 가 들어 있다(`@/features/media/media-envelope`).
 * 인용 스니펫은 **상대에게 그대로 전송되는 값**이라, 봉투 앞부분을 잘라 넣으면
 * 파일키가 평문 인용으로 새어 나간다 — 2026-08-05 비밀 1:1 에서 실제로 그랬다.
 * 그래서 여기서 라벨로 갈아끼우고, 라벨에는 봉투의 `name` 만 쓴다. file_key /
 * media_id 는 어떤 경우에도 스니펫에 넣지 않는다.
 *
 * 라벨 모양은 말풍선과 맞추려 한다 — 두 표시가 어긋나면 사용자가 다른 파일을 인용한
 * 줄 안다. 다만 **완전히 같지는 않다**: 말풍선(`LargeVideoBubble`)은 봉투의 `type` 을
 * 아예 보지 않고 media_ref 이면 무조건 `🎬 + 이름`을 그리는데, 여기는 kind 별로
 * 갈린다. 지금은 `encodeMediaRefPayload` 를 부르는 살아 있는 호출부가 대용량 동영상
 * 하나뿐(`type: 'video'` 하드코딩)이라 차이가 드러나지 않는다. 대용량 PDF·이미지
 * 경로를 추가하는 사람은 말풍선 쪽도 같이 kind 를 보게 고쳐야 두 표시가 안 갈린다.
 */
function mediaRefSnippetOrNull(bodyText: string): string | null {
  const ref = decodeMediaRefPayloadOrNull(bodyText);
  if (ref === null) return null;
  const name = ref.name.trim();
  const kind = mediaKindOfType(ref.type);
  if (kind === null) return name.length > 0 ? `📎 ${name}` : '📎 첨부';
  // 동영상은 이름이 있으면 이름을, 없으면 기존 미리보기 라벨("🎬 동영상").
  if (kind === MEDIA_KIND.video && name.length > 0) return `🎬 ${name}`;
  return mediaPreviewLabel({ kind, name });
}

/**
 * 스와이프로 잡은 메시지 → 전송할 인용.
 *
 * 미디어 메시지는 sentinel JSON 이 본문이라 그대로 스니펫에 넣으면 사용자에게
 * 쓰레기가 보인다. 빈 문자열로 두고 표시 계층이 "미디어" 로 대체한다.
 * 대용량 동영상(`media_ref`)은 빈 문자열이 아니라 라벨로 바꾼다 — 위
 * {@link mediaRefSnippetOrNull} 주석 참고(파일키 유출 방지).
 * 답장에 답장하는 경우엔 **중첩을 펼치지 않고** 안쪽 본문만 인용한다 — 인용의
 * 인용까지 실으면 봉투가 계속 커진다.
 * 타이머(TTL) 껍질은 먼저 벗긴다 — 발신자 로컬 행은 껍질째 저장되는데
 * (bf49cf6), 안 벗기면 내 3초펑 메시지에 스와이프 답장할 때 sentinel 원문이
 * 스니펫에 실려 상대에게 그대로 전송된다.
 */
export function quoteFromMessage(message: {
  messageId: string;
  senderId: string;
  bodyText: string;
}): ReplyQuoteWire {
  const raw = stripTtlBodyText(message.bodyText);
  let snippet: string;
  if (isMediaBodyText(raw)) {
    snippet = '';
  } else {
    snippet = mediaRefSnippetOrNull(raw) ?? resolveReplyBody(raw).text;
  }
  return {
    messageId: message.messageId,
    senderId: message.senderId,
    snippet: snippet.slice(0, REPLY_SNIPPET_MAX),
  };
}
