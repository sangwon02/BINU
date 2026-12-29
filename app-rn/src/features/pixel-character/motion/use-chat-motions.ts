import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';

import { analyzableText } from '@/features/assistant/report/analyzable-text';
import { isCommentBodyText } from '@/features/chats/message-comment';
import { isMineNormal } from '@/features/chats/normal-chat-model';
import { useMasticonReduceMotion } from '@/features/chats/veil-masticon';

import { peerRecipeOf, useAvatarSync } from '../peer-recipes';
import { loadCharacterRecipe } from '../pixel-storage';

import { chibiLookFromRecipe, defaultRecipeFor } from './chibi-look';
import {
  InteractionDirector,
  matchInteraction,
  sceneRoles,
  type InteractionEvent,
  type InteractionGuards,
  type InteractionRow,
} from './interaction-rules';
import {
  EMPTY_ROOM,
  loadSeenUntil,
  saveSeenUntil,
  useMotionStore,
  type PlayedMark,
} from './motion-store';

// 다시 들어온 방에서도 소비한 id는 유지하고 첫 목록은 새 기준점으로 삼는다.
const directors = new Map<string, InteractionDirector>();
const LIVE_SKEW_MS = 5_000;
const replayHandlers = new Map<string, (messageId: string) => void>();
export const motionRoomKey = (selfId: string, roomId: string) =>
  `${selfId.toLowerCase()}\n${roomId}`;
export const motionTextDigest = (text: string) => bytesToHex(sha256(utf8ToBytes(text)));

export function replayChatMotion(roomId: string, messageId: string): void {
  replayHandlers.get(roomId)?.(messageId);
}

/** 모션이 읽는 메시지 모양 — 일반 1:1(`NormalMessage`)과 일반 단톡(`NormalGroupMessage`) 둘 다 맞는다. */
export interface MotionMessage {
  messageId: string;
  senderId: string;
  timestamp: number;
  bodyText: string | null;
  status: string;
  lockedByAuthorId?: string;
  sealedBroken?: true;
  sealedKind?: string;
}

interface ChatMotionInput {
  roomId: string;
  selfId: string;
  peerId: string;
  messages: readonly MotionMessage[];
  editedIds: ReadonlySet<string>;
  viewing: boolean;
  searching: boolean;
  tapToReveal: boolean;
  limeBusy: boolean;
  otherMascotBusy?: () => boolean;
}

function isCommentRow(row: MotionMessage): boolean {
  return row.sealedKind === 'comment' || isCommentBodyText(row.bodyText);
}

function motionRow(row: MotionMessage, editedIds: ReadonlySet<string>): InteractionRow {
  // 보호 표시보다 지금 말풍선을 읽을 수 있는지를 기준으로 삼는다.
  const hidden =
    row.lockedByAuthorId !== undefined || row.sealedBroken === true || editedIds.has(row.messageId);
  let text: string | null | undefined;
  return {
    messageId: row.messageId,
    senderId: row.senderId,
    timestamp: row.timestamp,
    // 도착 후보와 호출 세 행 등 실제로 판정할 본문만 분석한다.
    get text() {
      if (text === undefined)
        text = hidden || isCommentRow(row) ? null : analyzableText(row.bodyText);
      return text;
    },
    hidden,
    failed: row.status === 'failed',
  };
}

export function useChatMotions(input: ChatMotionInput) {
  const { roomId } = input;
  const reduced = useMasticonReduceMotion();
  const [screenReader, setScreenReader] = useState(true);
  // 스크린리더 여부를 알기 전에는 들어올 때 고르지 않는다 — 모르는 채 고르면 재생 없이 소비된다.
  const [a11yKnown, setA11yKnown] = useState(false);
  useEffect(() => {
    let active = true;
    void AccessibilityInfo.isScreenReaderEnabled()
      .then((on) => {
        if (active) setScreenReader(on);
      })
      .catch(() => undefined)
      .finally(() => {
        if (active) setA11yKnown(true);
      });
    const sub = AccessibilityInfo.addEventListener('screenReaderChanged', setScreenReader);
    return () => {
      active = false;
      sub.remove();
    };
  }, []);
  const enabled = useMotionStore((s) => s.enabled);
  const playing = useMotionStore((s) => (s.rooms[roomId] ?? EMPTY_ROOM).playing !== null);
  const director = useMemo(() => {
    const d = directors.get(roomId) ?? new InteractionDirector();
    directors.set(roomId, d);
    d.resetBaseline();
    return d;
  }, [roomId]);
  useLayoutEffect(() => {
    useMotionStore.getState().setNearBottom(roomId, true);
  }, [roomId]);
  const latest = useRef({ input, reduced, screenReader });
  useLayoutEffect(() => {
    latest.current = { input, reduced, screenReader };
  });
  // 상대 아바타 (2026-11-11) — 방 상대와 이 방에서 글을 쓴 사람들의 조합을 받아 둔다(단톡은 여럿).
  const avatarPeers = useMemo(() => {
    const ids = new Set<string>();
    if (input.peerId) ids.add(input.peerId);
    for (const m of input.messages) {
      if (ids.size >= 100) break;
      if (m.senderId) ids.add(m.senderId);
    }
    return [...ids];
  }, [input.peerId, input.messages]);
  useAvatarSync(input.selfId, avatarPeers, input.viewing);

  const guards = useCallback((): InteractionGuards => {
    const { input: i, screenReader: reader } = latest.current;
    const s = useMotionStore.getState();
    const room = s.rooms[i.roomId] ?? EMPTY_ROOM;
    return {
      enabled: s.enabled && !reader && i.selfId.trim() !== '' && i.peerId.trim() !== '',
      viewing: i.viewing,
      searching: i.searching,
      tapToReveal: i.tapToReveal,
      limeBusy: i.limeBusy || (i.otherMascotBusy?.() ?? false),
      nearBottom: room.nearBottom,
      selfId: i.selfId,
    };
  }, []);

  const activeEvent = useRef<InteractionEvent | null>(null);
  const play = useCallback((event: InteractionEvent) => {
    const { input: i, reduced: still } = latest.current;
    try {
      const me = chibiLookFromRecipe(loadCharacterRecipe(i.selfId) ?? defaultRecipeFor(i.selfId));
      // 상대는 서버에서 받아 둔 조합을 먼저 쓰고, 없으면 아이디로 만든 기본 아바타다(2026-11-11). 단톡
      // (2026-11-10)은 남이 보낸 글이면 그 사람, 내가 보낸 글이면 방이 고른 상대(`peerId` · 최근에 말한
      // 멤버)다. 1:1 은 둘이 같다.
      const authorIsMe = isMineNormal(event.senderId, i.selfId);
      const peerId = authorIsMe ? i.peerId : event.senderId;
      const peer = chibiLookFromRecipe(peerRecipeOf(peerId) ?? defaultRecipeFor(peerId));
      const roles = sceneRoles(event.kind, authorIsMe, me, peer);
      const marks: Record<string, PlayedMark> = {};
      for (const id of event.ids) {
        const row = i.messages.find((m) => m.messageId === id);
        if (!row) continue;
        const text = motionRow(row, i.editedIds).text;
        if (text !== null) marks[id] = { kind: event.kind, digest: motionTextDigest(text) };
      }
      const store = useMotionStore.getState();
      const started = store.play(
        i.roomId,
        {
          ...roles,
          reduced: still,
          reserveSpace: (store.rooms[i.roomId] ?? EMPTY_ROOM).nearBottom,
        },
        marks,
      );
      if (started) activeEvent.current = event;
    } catch {
      // 장식이 실패해도 전송과 대화는 계속된다.
    }
  }, []);

  // 이번 방문에서 들어올 때 고르기를 마쳤나 — 화면을 떠나면 다시 false(돌아오면 그 사이 온 글을 고른다).
  const entered = useRef(false);
  // 빈 방으로 방문을 시작했으면 그 시각(아니면 null) — 빈 방은 첫 글이 올 때 들어오기를 마치므로, 그때 목록에
  // 있는 글 중 방문 뒤에 온 것은 옛 기록이 아니라 새 글로 재생한다(빈 방의 첫 글이 재생되지 않던 문제, 2026-11-13).
  const visitStart = useRef<number | null | undefined>(undefined);
  useEffect(() => {
    entered.current = false;
    visitStart.current = undefined;
  }, [roomId]);
  useEffect(() => {
    const g = guards();
    // 부모 삭제로 드러난 기존 댓글은 새 도착으로 취급하지 않는다.
    const rows = input.messages
      .filter((row) => !isCommentRow(row))
      .map((row) => motionRow(row, input.editedIds));
    // 방을 안 보는 동안은 보지 않는다 — 그 사이 온 글은 돌아올 때 `enter` 가 고른다(2026-11-12).
    if (!input.viewing) {
      entered.current = false;
      visitStart.current = undefined;
      return;
    }
    if (visitStart.current === undefined)
      visitStart.current = rows.length === 0 ? Date.now() : null;
    const newestTs = rows.reduce(
      (max, row) => (Number.isFinite(row.timestamp) && row.timestamp > max ? row.timestamp : max),
      -Infinity,
    );
    if (!entered.current) {
      if (rows.length === 0 || !a11yKnown) return;
      entered.current = true;
      // 방을 본 뒤에 온 글(시계 차이 5초 허용)은 들어올 때의 기록에서 빼고 아래 observe 로 새 글처럼 재생한다.
      const start = visitStart.current;
      const history =
        start == null ? rows : rows.filter((row) => !(row.timestamp >= start - LIVE_SKEW_MS));
      const { event, extra } = director.enter(history, g, loadSeenUntil(input.roomId));
      const live = history.length < rows.length ? director.observe(rows, g, Date.now()) : null;
      if (Number.isFinite(newestTs)) saveSeenUntil(input.roomId, newestTs);
      // 맨 마지막이 아닌 인터랙션은 재생하지 않고, 눌러서 볼 수 있게만 표시한다.
      const marks: Record<string, PlayedMark> = {};
      for (const e of live && event ? [...extra, event] : extra) {
        const row = rows.find((r) => r.messageId === e.messageId);
        if (row?.text) marks[e.messageId] = { kind: e.kind, digest: motionTextDigest(row.text) };
      }
      if (Object.keys(marks).length > 0) useMotionStore.getState().mark(input.roomId, marks);
      const next = live ?? event;
      if (next) play(next);
      return;
    }
    const event = director.observe(rows, g, Date.now());
    if (Number.isFinite(newestTs)) saveSeenUntil(input.roomId, newestTs);
    if (event) play(event);
  }, [
    input.messages,
    input.editedIds,
    input.viewing,
    input.searching,
    input.tapToReveal,
    input.limeBusy,
    input.roomId,
    enabled,
    screenReader,
    a11yKnown,
    director,
    guards,
    play,
  ]);

  useEffect(() => {
    const replay = (messageId: string) => {
      const { input: i } = latest.current;
      const mark = useMotionStore.getState().rooms[i.roomId]?.marks[messageId];
      const raw = i.messages.find((m) => m.messageId === messageId);
      if (!mark || !raw) return;
      const row = motionRow(raw, i.editedIds);
      if (
        row.hidden ||
        row.failed ||
        row.text === null ||
        motionTextDigest(row.text) !== mark.digest
      )
        return;
      const match = matchInteraction(row.text);
      if (!match || match.kind !== mark.kind) return;
      const event: InteractionEvent = {
        kind: mark.kind,
        messageId,
        senderId: row.senderId,
        ids: [messageId],
        match,
      };
      if (director.replay(guards())) play(event);
    };
    replayHandlers.set(roomId, replay);
    return () => {
      if (replayHandlers.get(roomId) === replay) replayHandlers.delete(roomId);
      useMotionStore.getState().finish(roomId);
    };
  }, [roomId, director, guards, play]);

  useEffect(() => {
    if (!input.viewing || input.searching || input.tapToReveal || input.limeBusy || screenReader) {
      useMotionStore.getState().finish(roomId);
    }
  }, [input.viewing, input.searching, input.tapToReveal, input.limeBusy, screenReader, roomId]);

  useEffect(() => {
    const active = activeEvent.current;
    if (!active || !playing) return;
    const invalid = active.ids.some((id) => {
      const raw = input.messages.find((m) => m.messageId === id);
      if (!raw) return true;
      const row = motionRow(raw, input.editedIds);
      const mark = useMotionStore.getState().rooms[roomId]?.marks[id];
      return (
        row.hidden ||
        row.failed ||
        row.text === null ||
        !mark ||
        motionTextDigest(row.text) !== mark.digest
      );
    });
    if (invalid) useMotionStore.getState().finish(roomId);
  }, [input.messages, input.editedIds, playing, roomId]);

  useEffect(() => {
    const active = useMotionStore.getState().rooms[roomId]?.playing;
    if (reduced && active && !active.reduced) useMotionStore.getState().finish(roomId);
  }, [reduced, roomId]);

  const onScroll = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      useMotionStore.getState().setNearBottom(roomId, e.nativeEvent.contentOffset.y <= 60);
    },
    [roomId],
  );
  const matchesNewest = useMemo(() => {
    const rows = input.messages.slice(0, 3).map((row) => motionRow(row, input.editedIds));
    const newest = rows[0];
    return (
      enabled &&
      !input.tapToReveal &&
      newest !== undefined &&
      !newest.hidden &&
      !newest.failed &&
      matchInteraction(newest.text) !== null
    );
  }, [input.messages, input.editedIds, input.tapToReveal, enabled]);
  return { playing, onScroll, matchesNewest };
}
