/**
 * 말풍선 글 속 링크 찾기 — 누르면 브라우저로 여는 바로가기(일반 채팅).
 *
 * - `http://` · `https://` 로 시작하거나 `www.` 로 시작하는 주소만 링크로 본다. `javascript:` ·
 *   `file:` · `intent:` 같은 다른 스킴은 링크로 만들지 않는다 — 누르는 순간 앱 밖에서 무엇이
 *   실행될지 모르는 주소다.
 * - 주소는 ASCII 까지만 — "https://a.com이에요" 처럼 한글이 바로 붙어도 주소가 한글을 먹지 않는다.
 * - 끝에 붙은 문장부호(. , ! ? : ; ' ")와 짝이 안 맞는 닫는 괄호는 주소에서 뺀다.
 */

export interface TextLink {
  start: number;
  end: number;
  /** 열 때 쓰는 주소 — `www.` 로 시작하면 `https://` 를 붙인다. */
  url: string;
}

const LINK = /(?:https?:\/\/|www\.)[!-~]+/gi;
const TRAILING = /[.,!?:;'"]+$/;

function trimTrailing(raw: string): string {
  let s = raw.replace(TRAILING, '');
  // 닫는 괄호가 여는 괄호보다 많으면 끝의 닫는 괄호는 문장의 것이다 — "(https://a.com)".
  for (const [open, close] of [
    ['(', ')'],
    ['[', ']'],
    ['{', '}'],
  ] as const) {
    while (s.endsWith(close) && s.split(close).length > s.split(open).length) {
      s = s.slice(0, -1).replace(TRAILING, '');
    }
  }
  return s;
}

export function findLinks(text: string): TextLink[] {
  const out: TextLink[] = [];
  for (const m of text.matchAll(LINK)) {
    const raw = trimTrailing(m[0]);
    // 호스트에 점과 글자 끝(.com · .kr …)이 있어야 주소다 — "www." · "https://" 만 있으면 아니다.
    const host = raw.replace(/^https?:\/\//i, '').split(/[/?#]/)[0] ?? '';
    if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}(?::\d+)?$/i.test(host)) continue;
    const start = m.index ?? 0;
    out.push({
      start,
      end: start + raw.length,
      url: /^www\./i.test(raw) ? `https://${raw}` : raw,
    });
  }
  return out;
}
