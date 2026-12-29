/**
 * 방 안 메시지 검색 — 순수 로직.
 *
 * ## 왜 로컬 검색인가
 *
 * 서버는 본문을 못 본다(E2EE). 검색할 수 있는 곳은 복호가 끝난 로컬 SQLite 뿐이고,
 * 스레드는 이미 그 전량을 메모리에 들고 있다(대화 훅에 페이지네이션이 없다). 그래서
 * 별도 인덱스 없이 화면이 들고 있는 배열 위에서 바로 찾는다.
 *
 * 예전 `chat-search-model` 은 **대화 목록의 미리보기 한 줄**만 훑었다("RN has no
 * global per-message index"). 그건 "어느 방에서 말했더라" 는 찾아 주지만 "그 방
 * 어디쯤에서" 는 못 찾는다. 이 모듈이 후자를 맡는다.
 *
 * ## 무엇을 검색 대상으로 보는가
 *
 * 화면에 **보이는 글자**만이다. 저장된 `bodyText` 에는 타이머(TTL) 껍질과 답장
 * sentinel 이 붙어 있을 수 있어 그대로 뒤지면 사용자가 친 적 없는 문자열이 걸린다.
 * 미디어 본문은 JSON sentinel 이라 통째로 제외한다 — 안 그러면 `file_key` 같은
 * 내부 값이 검색어에 걸려 존재가 드러난다.
 */

import { isMediaBodyText } from './normal-media-body-codec';
import { resolveReplyBody } from './reply-view-model';
import { stripTtlBodyText } from './normal-ttl-body-codec';

/** 검색이 훑는 최소 메시지 모양. 스레드의 `NormalMessage` 가 이걸 만족한다. */
export interface SearchableMessage {
  messageId: string;
  /** 그룹 행은 미디어 전용 메시지에서 null 이 온다. */
  bodyText: string | null;
  /** 비밀 채팅에서 K_author 부재로 복호가 안 된 행. 있으면 본문이 없다. */
  lockedByAuthorId?: string;
  /** 일반 1:1 모듈 보호 — 보호된 작성자의 글(열렸어도 찾지 않는다 · 2026-11-01). */
  protectedAuthor?: true;
}

export interface SearchMatch {
  messageId: string;
  /** 원본 배열에서의 위치. 호출부가 이 값으로 스크롤한다. */
  index: number;
}

/**
 * 저장 본문 → 검색 대상 문자열. 대상이 아니면 빈 문자열.
 *
 * 잠긴 행은 본문이 없다 — 있는 척하면 "검색은 되는데 열면 자물쇠" 가 된다.
 */
export function searchableText(message: SearchableMessage): string {
  if (message.lockedByAuthorId !== undefined) return '';
  if (message.protectedAuthor === true) return '';
  if (message.bodyText === null) return '';
  const raw = stripTtlBodyText(message.bodyText);
  if (isMediaBodyText(raw)) return '';
  return resolveReplyBody(raw).text;
}

/**
 * 질의에 맞는 메시지들 — **오래된 순**. 대소문자를 가리지 않는다.
 *
 * 배열 순서는 호출부가 준 그대로 유지한다(정렬하지 않는다). 스레드는 inverted
 * FlatList 라 최신이 앞인데, 여기서 임의로 뒤집으면 index 가 화면과 어긋난다 —
 * 호출부가 자기 배열 축을 그대로 넘기고 그대로 돌려받는 게 유일하게 안전하다.
 */
export function findMatches(messages: SearchableMessage[], query: string): SearchMatch[] {
  const q = query.trim().toLowerCase();
  if (q.length === 0) return [];
  const out: SearchMatch[] = [];
  for (let i = 0; i < messages.length; i++) {
    const text = searchableText(messages[i]!);
    if (text.length > 0 && text.toLowerCase().includes(q)) {
      out.push({ messageId: messages[i]!.messageId, index: i });
    }
  }
  return out;
}

/**
 * 커서 이동 — 목록 밖으로 나가지 않게 감싼다(wrap).
 *
 * 끝에서 멈추면 "다음이 없는데 왜 안 가지" 로 읽히고, 특히 결과가 하나면 버튼이
 * 죽은 것처럼 보인다. 한 바퀴 도는 쪽이 검색 UI 의 보편적 기대다.
 */
export function stepCursor(cursor: number, total: number, delta: number): number {
  if (total <= 0) return 0;
  return (((cursor + delta) % total) + total) % total;
}
