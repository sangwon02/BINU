import { router } from 'expo-router';
import type { Href } from 'expo-router';

import type { FriendSummary } from '@/api/schemas/friends';
import { findFriendById } from '@/features/friends/friends-model';
import { useLanguageStore } from '@/features/i18n/language-store';
import { allowNavigate, hrefKey } from '@/lib/navigate-once';

import { chatRoomKeyOf } from './entry-routes';
import { NEW_CONVERSATION_MODE, type NewConversationMode } from './new-conversation';

/**
 * 대화 생성 퍼널의 라우팅 — 2026-08 목업(`채팅 생성`).
 *
 * 퍼널은 세 걸음이다.
 *   목록 → **Start Conversation** 시트 → **Select Contacts** → (2명 이상이면) 이름
 *
 * 시트는 목록 위에 뜨는 `transparentModal` 이라 퍼널을 지나는 동안 스택에 **남는다**.
 * 그래서 각 걸음은 `push` 로 쌓고, "Previous" 는 `back` 으로 한 걸음만 되돌린다 —
 * 뒤로 갔을 때 고른 상대가 그대로 남아 있어야 하기 때문이다.
 */

/** 시트의 한 줄 → 상대 고르기. */
export function selectContactsRoute(mode: NewConversationMode): Href {
  return `/friend-picker/${mode}` as Href;
}

/**
 * 상대를 2명 이상 골랐을 때의 마지막 걸음 — 방 이름.
 *
 * 목업에는 이 화면이 없지만 서버 계약상 단톡방은 title 이 **필수**라, 기존
 * `new-group` 화면을 이름 단계로 재사용한다(`members` 가 있으면 목록 대신 이름만
 * 묻는다). 멤버는 username 목록이다 — `POST /conversations/group` 이 그것을 받는다.
 *
 * `title` 을 주면 이름 칸이 그 값으로 채워진 채 열린다(고쳐 쓸 수 있다). 안 주면 예전처럼 빈칸이다.
 */
export function groupNameRoute(
  memberUsernames: readonly string[],
  secret: boolean,
  title?: string,
): Href {
  const members = encodeURIComponent(memberUsernames.join(','));
  const secretParam = secret ? '&secret=1' : '';
  const titleValue = title?.trim() ?? '';
  const titleParam = titleValue === '' ? '' : `&title=${encodeURIComponent(titleValue)}`;
  return `/new-group?members=${members}${secretParam}${titleParam}` as Href;
}

/** 단톡방 이름 길이 제한 — 이름 칸과 미리 채우는 이름이 같은 값을 본다. */
export const GROUP_TITLE_MAX = 30;

/** 이어 붙인 이름 사이의 구분. 잘린 끝에 남으면 지운다. */
const TITLE_SEPARATOR = ', ';

function isHighSurrogate(codeUnit: number): boolean {
  return codeUnit >= 0xd800 && codeUnit <= 0xdbff;
}

/**
 * 이름을 {@link GROUP_TITLE_MAX} 안으로 줄인다. 길이는 이름 칸과 같이 `length` 로 잰다.
 *
 * ⚠️ 그냥 `slice` 하면 안 된다. 이모지가 반으로 잘리면 깨진 글자가 남고, 그 값은
 * `encodeURIComponent` 에서 URIError 를 던져 화면이 죽는다. 그래서 짝이 잘리는 자리면 한 칸 앞에서
 * 끊는다. 잘린 끝에 남은 쉼표 · 공백도 지운다.
 */
export function clampGroupTitle(title: string): string {
  const text = title.trim();
  if (text.length <= GROUP_TITLE_MAX) return text;
  const end = isHighSurrogate(text.charCodeAt(GROUP_TITLE_MAX - 1))
    ? GROUP_TITLE_MAX - 1
    : GROUP_TITLE_MAX;
  return text.slice(0, end).replace(/[,\s]+$/u, '');
}

/** 멤버 표시 이름으로 지은 방 이름 — 1:1 방의 `친구 추가` 가 이름 칸에 채워 둔다. */
export function prefilledGroupTitle(names: readonly string[]): string {
  return clampGroupTitle(names.join(TITLE_SEPARATOR));
}

/**
 * 1:1 방의 `친구 추가` → 더할 친구 고르기.
 *
 * `peer` 는 그 방이 아는 상대 id 다(일반 1:1 은 방 id, 비밀 1:1 은 `peer` 파라미터). 친구 목록의
 * username 으로 바꾸는 일은 도착 화면이 {@link directGroupPeople} 로 한다.
 */
export function groupAddFriendsRoute(peer: string, secret: boolean): Href {
  const secretParam = secret ? '&secret=1' : '';
  return `/add-group-friends?peer=${encodeURIComponent(peer)}${secretParam}` as Href;
}

export interface DirectGroupPeople {
  /** 1:1 상대의 목록 줄. 함께할 수 없는 사람이면 null. */
  peer: FriendSummary | null;
  /** 더 고를 수 있는 사람 — 함께할 수 있는 사람 중 상대와 나를 뺀 사람. */
  candidates: FriendSummary[];
}

/**
 * 1:1 방에서 단체방을 만들 때 함께할 수 있는 사람.
 *
 * 기본은 서로 추가한 친구에서만 고른다. `allowOneWay` 면(서버가 `group_invite_public` 을 알리는 일반
 * 1:1 · 2026-11-05) `people` 전부 — 내가 추가한 공개 계정까지다. 나를 추가하기만 한 사람 · 승인 대기는
 * `people` 에 없다. `new-group` 은 같은 기준의 목록에 있는 사람만 보내고, 없는 이름은 조용히 빠진다.
 * 서버도 같은 기준 밖의 사람이 있으면 403 이다. 그래서 상대가 목록에 없으면 아무도 고를 수 없게 빈
 * 후보를 돌려준다.
 *
 * 비교는 소문자로 하지만 넘기는 값은 목록 줄의 `username` 그대로다 — `new-group` 도 서버도 정확히
 * 같은 글자로 찾는다.
 */
export function directGroupPeople(
  people: readonly FriendSummary[],
  mutualUsernames: ReadonlySet<string>,
  peerId: string,
  myUsername: string,
  allowOneWay: boolean = false,
): DirectGroupPeople {
  const eligible = allowOneWay
    ? people
    : people.filter((f) => mutualUsernames.has(f.username.toLowerCase()));
  const peer = findFriendById(eligible, peerId);
  if (peer === null) return { peer: null, candidates: [] };
  const excluded = new Set([peer.username.toLowerCase(), myUsername.toLowerCase()]);
  return { peer, candidates: eligible.filter((f) => !excluded.has(f.username.toLowerCase())) };
}

/** `members` 쿼리 → username 배열. 빈 값·미지정은 빈 배열(= 기존 단독 진입). */
export function parseMembersParam(raw: string | undefined): string[] {
  if (raw === undefined || raw.trim() === '') return [];
  return raw
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name !== '');
}

/** 비밀 퍼널인가. `mode` 는 시트가 고른 대화 종류다. */
export function isSecretMode(mode: NewConversationMode): boolean {
  return mode === NEW_CONVERSATION_MODE.secret;
}

/**
 * 만들어진 방으로 들어간다 — 퍼널을 통째로 걷어낸 뒤에.
 *
 * ⚠️ 그냥 `replace` 를 쓰면 안 된다. 퍼널 화면들이 스택에 남아 있어서, 방에서 뒤로
 * 가면 'Start Conversation' 시트가 목록을 **다시 덮는다** — 방금 방을 만든 사람에게
 * 만들기 시트를 다시 들이미는 꼴이다. 퍼널을 먼저 닫고 방을 얹는다.
 */
export function enterCreatedConversation(href: Href): void {
  // 만들기 버튼 연타로 두 번 불리면 두 번째 `dismissAll` 이 방금 연 방을 걷어내 목록으로
  // 떨어졌다(두 번째 push 는 전역 가드가 삼킨다). 같은 방이면 두 번째를 통째로 버린다 —
  // `openChatRoom` 과 같은 키라 바로 뒤의 다른 입구와도 접힌다 (2026-10-21).
  if (!allowNavigate(`chat-open:${chatRoomKeyOf(href) ?? hrefKey(href)}`)) return;
  if (router.canDismiss()) router.dismissAll();
  router.push(href);
}

/** 비밀 대화 안내 — 목업 문구 그대로(영어 카피 규칙은 친구 탭 리디자인과 같다). */
export const SECRET_NOTICE_ITEMS = [
  'Messages are not stored on our servers.',
  "Previous messages can't be restored if you change devices or reinstall the app.",
  "New members can't see earlier messages.",
  'This chat is designed for added privacy.',
] as const;

const SECRET_NOTICE_ITEMS_KO = [
  '메시지는 서버에 저장되지 않아요.',
  '기기를 바꾸거나 앱을 다시 설치하면 이전 메시지를 복구할 수 없어요.',
  '새로 들어온 멤버는 이전 메시지를 볼 수 없어요.',
  '이 대화는 더 강한 보안을 위해 설계됐어요.',
] as const;

/** 표시 언어에 맞춘 비밀 대화 안내 — 화면은 이것을 쓴다. */
export function secretNoticeItems(): readonly string[] {
  return useLanguageStore.getState().language === 'ko'
    ? SECRET_NOTICE_ITEMS_KO
    : SECRET_NOTICE_ITEMS;
}
