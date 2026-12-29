import { type MutableRefObject, useCallback, useEffect, useMemo, useRef } from 'react';

import { useGroupMembers } from '@/api/hooks/useGroups';
import { usePostSignal } from '@/api/hooks/useMessages';
import type { WsSignalEvent } from '@/api/ws/events';
import { chatSocket } from '@/api/ws/socket-client';

import { unreadReadersFor, useReadReceiptStore } from './read-receipt-store';
import {
  cursorReplayed,
  cursorRequested,
  cursorTargetRoom,
  markReadCursorRoomOpen,
  READ_CURSOR_SIGNAL,
  readCursorRetryDelay,
  readCursorSignalVars,
} from './read-cursor-signal';
import { noteReadCursorDelivery } from './read-cursor-undelivered';
import { isEpochRoomId } from './epoch/epoch-room-id';
import { isSecretDirectRoomId } from './secret-direct-room-id';

/** 읽음 커서 시그널 타입 — 신호 모양은 `read-cursor-signal.ts` 에 모았다. */
export { READ_CURSOR_SIGNAL };

/**
 * 커서 전진을 이만큼 모았다가 한 번에 보낸다 (2026-10-27).
 *
 * 쌓인 메시지를 푸는 동안에는 한 통 열릴 때마다 커서가 올라가 `POST /signals` 가 메시지 수만큼
 * 나갔다. 마지막 전진 뒤 잠깐 조용해지면 가장 큰 값 하나만 보낸다.
 */
export const READ_CURSOR_COALESCE_MS = 150;
/** 전진이 끊이지 않아도 이보다 오래 미루지는 않는다 — 상대 화면의 "1" 이 그만큼 늦게 사라진다. */
export const READ_CURSOR_COALESCE_MAX_MS = 1_000;

function clearTimer(ref: MutableRefObject<ReturnType<typeof setTimeout> | null>): void {
  if (ref.current !== null) clearTimeout(ref.current);
  ref.current = null;
}

export interface ReadReceiptsInput {
  conversationId: string;
  /** 내 username — 내 커서는 보내되 내 안읽음 수 계산에서는 제외한다. */
  currentUser: string;
  /** 이 방에서 내가 본 가장 최근 메시지 시각(epoch ms). 0 이면 아직 없음. */
  latestSeenTs: number;
  /**
   * 방이 화면에 보이고 앱이 앞에 있는가. 아니면 커서를 이미 알린 값에 세워 둔다 — 앱을 내렸거나 다른
   * 화면을 띄운 사이 온 글을 읽었다고 알리지 않는다.
   */
  viewing?: boolean;
  /** 발신자를 제외한 방 인원. 1:1 은 1, 단톡은 멤버수-1. */
  expectedReaders: number;
  /**
   * 상대가 보낸 메시지들(내 것 제외). "답장했으면 그 앞은 읽었다" 추정에 쓴다.
   */
  peerMessages: { senderId: string; timestamp: number }[];
  /**
   * 방 정책 "읽음 알림". false 면 **내 커서를 보내지 않는다** — 상대는 내가 읽었는지
   * 알 수 없다. 받는 것은 막지 않는다: 상대가 자기 방 설정으로 보낸 커서를 내가
   * 무시할 이유가 없고, 무시하면 내 화면의 안읽은 숫자가 영영 안 내려간다.
   */
  sendReadReceipts?: boolean;
  /**
   * 시그널 라우팅 축 · P2-CD 이후 · 1:1 (정상/비밀) 서버 방 없음.
   * `'peer'` · 1:1 · POST /signals · body · peer_user_id (= conversationId).
   * `'room'` · 그룹 (정상/비밀 그룹) · body · room_id (= conversationId).
   * 미지정 시 · 기존 · 방 축 · 사용 (호환) — 그룹 스레드는 · 지정 안 해도 · 동작.
   */
  signalAxis?: 'peer' | 'room';
  /**
   * 라우팅 슬롯에 실을 값 — 미지정이면 `conversationId`.
   *
   * 비밀 1:1 방장별 방 분리 이후 저장 축(방 id `sd_…`)과 라우팅 축(상대 username)이
   * 갈렸다. 서버는 `sd_` 방을 모르므로 방 id 를 peer 슬롯에 실으면 라우팅이 통째로
   * 실패한다.
   *
   * peer 축이라 같은 상대의 두 방이 커서 신호를 공유하던 문제(A 방에서 읽은 커서가
   * B 방 화면의 안읽음 숫자도 내림)는 방 id 를 payload 로 실어 받는 쪽이 거르는 것으로
   * 막는다 (2026-10-20 · 아래 발신/수신 참고). 서버는 여전히 `sd_` 방을 모른다.
   */
  signalTargetId?: string;
}

/**
 * 카카오식 "안읽은 인원 수" — 읽음 커서를 주고받고, 메시지별 남은 인원을 계산한다.
 *
 * ## 보내는 쪽
 *
 * 방을 보고 있는 동안 가장 최근 메시지 시각이 올라가면 커서를 쏜다. 매 렌더마다
 * 쏘면 방을 열어 둔 것만으로 신호가 계속 나가므로, 직전에 보낸 값보다 클 때만 보낸다.
 * 방에 들어와 처음 보내는 한 번은 바로, 이후 전진은 `READ_CURSOR_COALESCE_MS` 동안 모아서
 * 보낸다. 망 오류 · 서버 일시 오류면 1 · 3 · 10초 뒤 다시 보낸다(`READ_CURSOR_RETRY_DELAYS_MS`).
 *
 * ## 받는 쪽
 *
 * 이 방으로 오는 커서만 반영한다(room-scoping). 서버 무저장 relay 라 읽음 상태의
 * 유일한 출처가 이 신호다.
 *
 * ## 방 밖에서 온 커서
 *
 * 이 훅은 열린 방만 맡는다. 방이 열려 있지 않을 때 온 커서는 앱 전역 처리
 * (`app-read-cursor-handler`)가 기록하고 상대의 `req` 에도 답한다 (2026-10-27). 그래서 이 훅은
 * 마운트되는 동안 "이 방은 열려 있다" 고 알려 둔다(`markReadCursorRoomOpen`) — 둘이 같은
 * 프레임을 두 번 처리하지 않게.
 *
 * 서버가 /ws 접속 때 다시 준 1:1 커서(`cursorReplayed`)는 반대로 열린 방 것이라도 이 훅이 받지
 * 않는다 — 앱 전역 처리가 엄격한 방 판정으로 기록하고, 이 훅은 저장소에서 읽어 다시 그린다.
 */
export function useReadReceipts({
  conversationId,
  currentUser,
  latestSeenTs: latestShownTs,
  viewing = true,
  expectedReaders,
  peerMessages,
  sendReadReceipts = true,
  signalAxis = 'room',
  signalTargetId,
}: ReadReceiptsInput): (message: { timestamp: number; senderId: string }) => number {
  const postSignal = usePostSignal();
  const cursors = useReadReceiptStore((s) => s.cursors[conversationId]);
  const latestSeenTs = viewing ? latestShownTs : (cursors?.[currentUser.toLowerCase()] ?? 0);
  // 단톡의 지금 멤버와 들어온 시각. 이름 표시가 이미 받아 두는 명부라 요청이 늘지 않는다.
  const roster = useGroupMembers(signalAxis === 'room' ? conversationId : '').data;
  const joinedAt = useMemo(
    () =>
      roster === undefined || roster.length === 0
        ? undefined
        : Object.fromEntries(
            roster.map((m) => [
              m.username.toLowerCase(),
              // 서버는 마이크로초(6자리)까지 찍는다 — 3자리만 남겨야 어느 엔진에서든 읽힌다.
              Date.parse((m.joined_at ?? '').replace(/(\.\d{3})\d+/, '$1')) || 0,
            ]),
          ),
    [roster],
  );
  const lastSentRef = useRef(0);
  // 핸들러/재연결 콜백은 effect 안에 갇혀 있어 최신 props 를 못 본다 — ref 로 건넨다.
  // (의존성에 넣으면 커서가 오를 때마다 소켓 구독이 붙었다 떨어진다.)
  // 렌더 중에 ref 를 쓰지 않고 effect 에서 맞춘다 — 먼저 선언된 effect 가 먼저 돌므로
  // 아래 발신/수신 effect 들은 이번 커밋의 값을 본다.
  const latestSeenRef = useRef(latestSeenTs);
  const sendEnabledRef = useRef(sendReadReceipts);
  const postRef = useRef(postSignal);
  useEffect(() => {
    latestSeenRef.current = latestSeenTs;
    sendEnabledRef.current = sendReadReceipts;
    postRef.current = postSignal;
  });
  /** 이번 방(연결)에서 재동기화 요청을 이미 붙여 보냈는지 — 요청은 한 번이면 된다. */
  const askedRef = useRef(false);
  /** 모으는 중인 전진 (`READ_CURSOR_COALESCE_MS`) · 처음 미룬 시각. */
  const flushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flushSinceRef = useRef(0);
  /** 실패한 전송의 재시도 예약. */
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 이 방이 아직 화면에 있는가 — 떠난 방의 재시도는 예약하지 않는다. */
  const activeRef = useRef(false);
  /**
   * 실패한 `req` 가 아직 서버에 닿지 않았다 — 다음 재시도 · 모아 보내기에 다시 싣는다.
   *
   * 방에 들어와 처음 보내는 `req` 가 늦게 실패하는 사이 모아 둔 전진이 먼저 나가면, 커서 값은
   * 그쪽이 대신하지만 "네 것도 알려 줘" 는 실리지 않는다. 그대로 두면 상대가 자기 커서로 답하지
   * 않아 내 화면의 "1" 이 남는다.
   */
  const reqOwedRef = useRef(false);

  /**
   * 커서 한 번 발신. `req` 면 상대에게 "네 것도 알려 줘" 를 함께 요청한다.
   *
   * 망 오류 · 서버 일시 오류(5xx)면 1 · 3 · 10초 뒤 같은 값을 다시 보낸다 (2026-10-27) — 커서가
   * 그 사이 전진했거나 방을 떠났으면 그만둔다. 401 · 403 은 다시 보내지 않는다. 응답의
   * `delivered: false`(상대 앱이 꺼져 있음)는 실패가 아니다 — 상대가 접속하면 앱 전역 처리가 한 번
   * 다시 보낸다(`read-cursor-undelivered`).
   */
  const emitCursor = useCallback(
    (upTo: number, req: boolean) => {
      if (!conversationId || upTo <= 0) return;
      const target = { conversationId, signalAxis, signalTargetId };
      const send = (value: number, withReq: boolean, attempt: number) => {
        if (!sendEnabledRef.current) return;
        // ⚠️ 결과는 **이 전송의 promise** 로 받는다 (2026-10-27). `mutate(vars, { onSuccess,
        // onError })` 의 호출별 콜백은 TanStack v5 에서 그 훅의 가장 최근 전송에만, 그것도 방이
        // 떠 있을 때만 불린다. 그래서 방을 떠난 뒤 도착한 `delivered: false` 는 기록되지 않았고,
        // 뒤 전송이 시작된 앞 전송의 실패는 재시도되지 않았다.
        void postRef.current.mutateAsync(readCursorSignalVars(target, value, withReq)).then(
          (response) => {
            if (withReq) reqOwedRef.current = false;
            if (signalAxis !== 'peer') return;
            // 방을 떠난 뒤에 온 응답도 기록한다 — 읽고 바로 나간 커서도 상대가 접속하면 다시 간다.
            noteReadCursorDelivery(
              { roomId: conversationId, peer: signalTargetId ?? conversationId, upTo: value },
              response,
            );
          },
          (err: unknown) => {
            // ⚠️ release 에서도 남긴다. 이 전송이 실패하면 **상대 화면의 안읽은 숫자가
            // 영영 안 내려간다** — 화면에는 아무 표시도 없어서 조용히 묻히면 원인 추적이
            // 불가능하다.
            // eslint-disable-next-line no-console
            console.warn(
              '[read-cursor] 전송 실패 · room:',
              conversationId,
              (err as Error)?.message ?? err,
            );
            if (withReq) reqOwedRef.current = true;
            if (!activeRef.current) return;
            // 모으는 중이면 그 전송이 이 값을 대신하고 못 보낸 `req` 도 싣는다(`flushPending`).
            if (flushTimerRef.current !== null) return;
            // 더 새 커서가 이미 나갔다 — 값은 그쪽이 대신한다. `req` 를 못 보냈으면 아래 재시도가
            // 최신 값에 실어 보낸다.
            const superseded = value < lastSentRef.current;
            if (superseded && !withReq) return;
            const delay = readCursorRetryDelay(err, attempt);
            if (delay === null) {
              // 다시 보내지 않을 실패이거나 재시도를 다 썼다 — 다음 전진 때 다시 나가도록
              // 커서를 되돌린다(예전 그대로). 더 새 값이 이미 나갔으면 그대로 둔다.
              if (!superseded) lastSentRef.current = 0;
              return;
            }
            clearTimer(retryTimerRef);
            retryTimerRef.current = setTimeout(() => {
              retryTimerRef.current = null;
              if (!activeRef.current) return;
              const owed = reqOwedRef.current;
              if (value < lastSentRef.current && !owed) return;
              send(Math.max(value, lastSentRef.current), owed, attempt + 1);
            }, delay);
          },
        );
      };
      send(upTo, req, 0);
    },
    [conversationId, signalTargetId, signalAxis],
  );

  /** 모아 둔 전진을 지금 보낸다 — 그 사이 가장 큰 값 하나. 못 보낸 `req` 가 있으면 함께 싣는다. */
  const flushPending = useCallback(() => {
    clearTimer(flushTimerRef);
    flushSinceRef.current = 0;
    const upTo = latestSeenRef.current;
    if (!sendEnabledRef.current || upTo <= lastSentRef.current) return;
    lastSentRef.current = upTo;
    emitCursor(upTo, reqOwedRef.current);
  }, [emitCursor]);

  // 이 방이 열려 있다고 알린다(앱 전역 처리는 열린 방을 건너뛴다). 떠날 때는 모으던 커서를
  // 지금 보내고 — 읽고 바로 나가도 상대에게 간다 — 재시도는 멈춘다.
  useEffect(() => {
    if (!conversationId) return undefined;
    activeRef.current = true;
    const closeRoom = markReadCursorRoomOpen(conversationId);
    return () => {
      if (flushTimerRef.current !== null) flushPending();
      clearTimer(retryTimerRef);
      activeRef.current = false;
      closeRoom();
    };
  }, [conversationId, flushPending]);

  // 저장된 커서를 올린다 — 앱을 다시 켜거나 방에 다시 들어와도 읽음 표시가 남아 있게.
  useEffect(() => {
    void useReadReceiptStore.getState().hydrate();
  }, []);

  // 수신 — 이 대화로 오는 읽음 커서만.
  // P2-CD 이후 · 그룹은 · 서버가 · room_id/conversation_id · 필드 · 를 · 실어 보내고 ·
  // 1:1 · 은 · peer_user_id · = · sender · (양쪽 · 관점에서 · 상대 = 나의 conversationId) ·
  // 로 · 라우팅. 두 경로를 · 모두 · 매치.
  useEffect(() => {
    if (!conversationId) return;
    chatSocket.connect();
    const off = chatSocket.onType('signal', (event) => {
      const sig = event as WsSignalEvent;
      if (sig.signal_type !== READ_CURSOR_SIGNAL) return;
      // ⚠️ 서버가 /ws 접속 때 다시 준 커서는 방 화면이 받지 않는다 (2026-10-27 · `cursorReplayed`).
      // 아래 판정은 옛 발신 빌드 호환으로 열린 비밀 1:1 방이 방을 지목하지 않은 커서도 받는데,
      // 일반 1:1 커서의 재생도 방을 지목하지 않아 비밀 방을 연 채 재접속할 때마다 비밀 메시지의
      // "1" 이 지워졌다. 재생은 앱 전역 처리(`app-read-cursor-handler`)가 열린 방까지 엄격하게
      // 기록하고, 이 화면은 같은 저장소(`useReadReceiptStore`)를 읽으므로 숫자는 그대로 따라온다.
      if (cursorReplayed(sig)) return;
      const room = sig.conversation_id ?? sig.room_id ?? sig.room ?? null;
      const peerFromEvent = (sig as { peer_user_id?: unknown }).peer_user_id ?? sig.sender ?? null;
      const matchesRoom = room !== null && room === conversationId;
      const matchesPeer =
        signalAxis === 'peer' &&
        typeof peerFromEvent === 'string' &&
        peerFromEvent === (signalTargetId ?? conversationId);
      if (!matchesRoom && !matchesPeer) return;
      if (isEpochRoomId(conversationId)) {
        if (cursorTargetRoom(room, sig.local_message_id) !== conversationId) return;
        if (sig.sender !== signalTargetId) return;
      } else if (signalAxis === 'peer' && isSecretDirectRoomId(conversationId)) {
        // ⚠️ 비밀 1:1 방은 상대가 맞아도 **방을 지목했으면 그 방이어야 한다** (2026-10-20).
        // 같은 상대와 방이 둘(H(나,상대) · H(상대,나))이라, 상대만 보고 받으면 다른 방에서
        // 읽은 커서가 지금 열린 방의 안읽음 숫자를 내렸다. 방을 지목하지 않은 옛 프레임은
        // 예전처럼 상대만 본다. 방 id 는 두 사람 이름에서 누구나 계산할 수 있으므로 방이
        // 맞아도 보낸 사람이 이 방 상대가 아니면 받지 않는다.
        // 일반 1:1 · 그룹은 이 분기를 타지 않는다 — 예전 판정 그대로다.
        const named = cursorTargetRoom(room, sig.local_message_id);
        if (named !== null && named !== conversationId) return;
        if (!matchesPeer) return;
      } else if (signalAxis === 'peer') {
        // ⚠️ 일반 1:1 방은 같은 상대의 **비밀 1:1 방을 지목한** 커서를 받지 않는다 (2026-10-27).
        // 상대만 보고 받아서, 상대가 비밀 방을 읽는 순간 내가 일반 방을 열어 두었으면 그 시각이
        // 일반 방의 안 읽은 "1" 을 지웠다. 서버 재생(`replay_peer_read_cursors`)은 위에서 이미
        // 걸렀다 — 여기는 라이브 프레임이다. 정상적인 일반 1:1 커서는 `sd_` 방을 지목하지 않는다
        // (`readCursorSignalVars` — 방 필드 없음 · local_message_id 는 받는 사람 이름).
        const named = cursorTargetRoom(room, sig.local_message_id);
        if (named !== null && (isSecretDirectRoomId(named) || isEpochRoomId(named))) return;
      }
      if (!sig.sender) return;
      const upTo = Number((sig as { up_to_ts?: unknown }).up_to_ts);
      if (!Number.isFinite(upTo)) return;
      useReadReceiptStore.getState().noteRead(conversationId, sig.sender, upTo);
      // 상대가 "네 것도 알려 줘" 로 물었으면 내 커서를 한 번 되쏜다(요청 없이).
      if (cursorRequested(sig)) emitCursor(latestSeenRef.current, false);
    });
    return off;
  }, [conversationId, signalTargetId, emitCursor, signalAxis]);

  // 재연결(ws_open) 직후 재동기화 — 1:1 의 마지막 커서는 새 서버가 /ws 접속 때 재생하지만
  // (`cursorReplayed` · 앱 전역 처리가 기록) 서버를 다시 켠 직후 · 7일이 지난 뒤 · 옛 서버처럼
  // 다시 주지 못하는 경우가 있고, 끊긴 사이 상대도 내 커서를 놓쳤을 수 있다. 그래서 돌아오는
  // 즉시 내 커서를 요청(`req`)과 함께 다시 쏜다 — 재생이 있다고 이 재전송을 지우면 안 된다.
  useEffect(() => {
    if (!conversationId) return;
    return chatSocket.onType('ws_open', () => {
      // 모으던 전진 · 앞의 재시도는 이 한 번이 대신한다(값이 그대로여도 다시 나간다).
      clearTimer(flushTimerRef);
      flushSinceRef.current = 0;
      clearTimer(retryTimerRef);
      askedRef.current = true;
      // 이 전송이 `req` 를 싣는다 — 실패하면 다시 표시된다.
      reqOwedRef.current = false;
      if (sendEnabledRef.current) lastSentRef.current = latestSeenRef.current;
      emitCursor(latestSeenRef.current, true);
    });
  }, [conversationId, emitCursor]);

  // **내 커서도 로컬에 기록한다** (2026-08-17).
  //
  // 예전에는 남의 커서만 저장했다. 내 것은 신호로 내보내기만 하고 로컬 `cursors` 에는
  // 없었는데, 그래도 문제가 없었던 이유는 배지를 **내 메시지에만** 그렸기 때문이다 —
  // `unreadReadersFor` 가 발신자(=나)의 커서를 어차피 세지 않으니까.
  //
  // 이제 남의 메시지에도 배지를 그리므로 내 커서가 반드시 필요하다. 없으면 내가
  // 방을 보고 있는데도 "안 읽은 사람" 에 내가 계속 포함돼 숫자가 안 내려간다.
  //
  // 보내기 정책(`sendReadReceipts`)과 무관하게 기록한다 — 읽음 알림을 꺼도 **내
  // 화면의 숫자**는 사실대로여야 한다. 끄는 것은 "남에게 알리지 않는다" 이지
  // "내가 안 읽었다" 가 아니다.
  useEffect(() => {
    if (!conversationId || latestSeenTs <= 0 || currentUser === '') return;
    useReadReceiptStore.getState().noteRead(conversationId, currentUser, latestSeenTs);
  }, [conversationId, currentUser, latestSeenTs]);

  // 발신 — 커서가 실제로 전진했을 때만. 단, 이 방에서 처음 보내는 한 번은 상대에게
  // "네 커서도 알려 줘" 를 함께 붙여 **바로** 보낸다(방 재진입 시 잃은 읽음 표시 복구 —
  // 상대의 답이 이 요청에 달려 있다). 이후 전진은 잠깐 모아서 가장 큰 값 하나만 보낸다.
  useEffect(() => {
    if (!conversationId || latestSeenTs <= 0) return;
    if (!sendReadReceipts) return;
    if (latestSeenTs <= lastSentRef.current) return;
    // 더 새 커서가 나간다 — 앞의 실패를 다시 보낼 필요가 없다.
    clearTimer(retryTimerRef);
    if (!askedRef.current) {
      clearTimer(flushTimerRef);
      flushSinceRef.current = 0;
      askedRef.current = true;
      lastSentRef.current = latestSeenTs;
      emitCursor(latestSeenTs, true);
      return;
    }
    const now = Date.now();
    if (flushSinceRef.current === 0) flushSinceRef.current = now;
    const waited = now - flushSinceRef.current;
    clearTimer(flushTimerRef);
    flushTimerRef.current = setTimeout(
      flushPending,
      Math.max(0, Math.min(READ_CURSOR_COALESCE_MS, READ_CURSOR_COALESCE_MAX_MS - waited)),
    );
  }, [conversationId, latestSeenTs, sendReadReceipts, emitCursor, flushPending]);

  // 상대 메시지가 도착하면 **그 시점까지는 읽은 것**으로 본다.
  //
  // 카톡과 같은 상식이다 — 답장을 했다면 그 앞의 말은 봤다. 그리고 읽음 커서가 어떤
  // 이유로든(전송 실패 · 정책 꺼짐) 안 오는 상황에서도 숫자가 현실을 따라가게 해 준다.
  // 커서는 단조 증가라 이 추정이 나중에 오는 진짜 커서를 되돌리지 않는다.
  useEffect(() => {
    if (!conversationId) return;
    for (const m of peerMessages) {
      useReadReceiptStore.getState().noteRead(conversationId, m.senderId, m.timestamp);
    }
  }, [conversationId, peerMessages]);

  // ⚠️ 방을 떠날 때 커서를 버리지 않는다.
  //
  // 예전에는 언마운트에서 `clearRoom` 을 불렀는데, 그러면 방을 나갔다 들어오는 순간
  // **읽음 표시가 1 로 되살아났다** — 상대는 이미 읽어서 새로 보낼 커서가 없기 때문에
  // 그 방의 읽음 정보를 되찾을 길이 없었다. 이제 커서는 기기에 남고(read-receipt-store),
  // 방 자체를 나가거나 폭파할 때만 `clearRoom` 으로 지운다.

  return useCallback(
    (message: { timestamp: number; senderId: string }) =>
      unreadReadersFor({
        cursors,
        messageTs: message.timestamp,
        senderId: message.senderId,
        expectedReaders,
        joinedAt,
      }),
    [cursors, expectedReaders, joinedAt],
  );
}

/** 상대가 보낸 메시지만 (내 것 제외) — "답장했으면 읽었다" 추정의 근거. */
export function peerMessagesOf<T extends { senderId: string }>(messages: T[], selfId: string): T[] {
  const me = selfId.toLowerCase();
  return messages.filter((m) => m.senderId.toLowerCase() !== me);
}

/** 내가 본 가장 최근 메시지 시각 — 커서로 보낼 값. */
export function latestTimestamp(messages: readonly { timestamp: number }[]): number {
  let max = 0;
  for (const m of messages) if (m.timestamp > max) max = m.timestamp;
  return max;
}

/**
 * 1:1 에서 밖으로 보낼 읽음 커서 — 첫 **가려진 상대 메시지** 바로 앞에서 멈춘다 (일반 1:1 모듈 보호 ·
 * 2026-11-01). 못 본 글을 읽었다고 알리지 않는다. 보이게 되면 다시 그린 값으로 나아간다.
 *
 * `messages` 는 화면 배열 그대로(가장 늦은 시각을 잰다), `folded` 는 수정본을 접은 흐름(`foldMessageEdits`) —
 * 평문 원본도 그 위의 가장 늦은 수정본이 가려졌으면 가려진 줄로 보인다. 가려진 수정본 · 댓글 줄 자체는 대화
 * 흐름에 보이지 않아 막지 않는다.
 */
export function readCursorBeforeLocked(
  messages: readonly { timestamp: number }[],
  folded: readonly {
    senderId: string;
    timestamp: number;
    lockedByAuthorId?: string;
    sealedKind?: 'msg' | 'edit' | 'comment';
  }[],
  currentUser: string,
): number {
  const latest = latestTimestamp(messages);
  const me = currentUser.toLowerCase();
  let firstLocked = Number.POSITIVE_INFINITY;
  for (const m of folded) {
    if (m.lockedByAuthorId === undefined) continue;
    if (m.sealedKind === 'edit' || m.sealedKind === 'comment') continue;
    if (m.senderId.toLowerCase() === me) continue;
    if (m.timestamp < firstLocked) firstLocked = m.timestamp;
  }
  return Number.isFinite(firstLocked) ? Math.min(latest, firstLocked - 1) : latest;
}
