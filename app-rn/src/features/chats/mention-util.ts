/**
 * @mention helpers for group chat, ported from Kotlin `MentionUtil.kt` (#17).
 * Pure + unit-tested — no rendering. The thread component uses:
 *  - `extractMentionQuery` to decide when to show the member autocomplete popup,
 *  - `replaceMentionToken` to insert the picked nickname into the draft,
 *  - `buildMentionSegments` to render `@nickname` spans (lime; extra highlight
 *    when the mention targets the viewer).
 */

/**
 * The active mention query the user is typing, or null when there is none.
 * A query is active when the LAST `@` starts a token (at string start or after
 * whitespace) and no whitespace follows it (typing the space closes the token).
 * Right after `@` the query is '' (show the full member list).
 */
export function extractMentionQuery(draft: string): string | null {
  const at = draft.lastIndexOf('@');
  if (at < 0) return null;
  if (at > 0 && !/\s/.test(draft.charAt(at - 1))) return null;
  const after = draft.slice(at + 1);
  if (/\s/.test(after)) return null;
  return after;
}

/**
 * Replace the token the user is typing (the last `@…`) with `@{nickname} `
 * (trailing space so the next word starts clean). If there is no `@`, append
 * the mention — mirrors the Kotlin fallback.
 */
export function replaceMentionToken(draft: string, nickname: string): string {
  const at = draft.lastIndexOf('@');
  const mention = `@${nickname} `;
  if (at < 0) return `${draft}${mention}`;
  return `${draft.slice(0, at)}${mention}`;
}

export interface MentionSegment {
  text: string;
  /** `@…` mention token → render in the mention color. */
  isMention: boolean;
  /** Mention targets the viewer → add the background highlight. */
  isViewer: boolean;
}

const MENTION_RE = /@\S+/g;

/**
 * Split a message body into plain / mention segments for `<Text>` rendering.
 * A mention is `@` + a run of non-whitespace (matches the whitespace-delimited
 * token `replaceMentionToken` inserts). A mention equal to `@{viewerNickname}`
 * is flagged `isViewer` for the extra highlight.
 */
export function buildMentionSegments(
  body: string,
  viewerNickname?: string | null,
): MentionSegment[] {
  const segments: MentionSegment[] = [];
  const viewerToken = viewerNickname ? `@${viewerNickname}` : null;
  let last = 0;
  MENTION_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = MENTION_RE.exec(body)) !== null) {
    if (match.index > last) {
      segments.push({ text: body.slice(last, match.index), isMention: false, isViewer: false });
    }
    const token = match[0];
    segments.push({ text: token, isMention: true, isViewer: token === viewerToken });
    last = match.index + token.length;
  }
  if (last < body.length) {
    segments.push({ text: body.slice(last), isMention: false, isViewer: false });
  }
  if (segments.length === 0) segments.push({ text: body, isMention: false, isViewer: false });
  return segments;
}
