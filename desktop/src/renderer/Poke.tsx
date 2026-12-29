/** 콕 찌르기 — 친구 줄의 손가락, 받은 콕에 반응하는 창, 둘만의 1회성 콕 채팅방(휴대폰 features/poke 와 같은 구성). */
import { useEffect, useMemo, useRef, useState } from 'react';

import {
  POKE_ANIM_SEC,
  POKE_STAGE_HEIGHT,
  POKE_STAGE_WIDTH,
  POKE_TALK_SEC,
  pokeStageFrame,
} from '@/features/poke/poke-stage-frame';
import { SCENE_FPS } from '@/features/pixel-character/motion/scene-frame';

import type { PcPokeRoom, PcPokes } from '../engine/poke';
import { Modal } from './dialogs';
import { lookOf, motionMode, PixelRuns } from './Motion';

/** 휴대폰 poke-hand-icon.tsx 와 같은 그림. */
export function PokeHand({ size = 20 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M9.2 8.4H19.6a1.75 1.75 0 0 1 0 3.5H13.2a1.6 1.6 0 0 1 0 3.2a1.5 1.5 0 0 1-.2 3a1.4 1.4 0 0 1-.6 2.7H8a4.6 4.6 0 0 1-4.6-4.6V12.6A4.2 4.2 0 0 1 7.6 8.4" />
      <path d="M7.6 8.4L6.4 6.1a1.35 1.35 0 0 1 2.2-1.5L11.6 8.4" />
      <path d="M13.2 15.1H10.8M13 18.1H10.8" />
    </svg>
  );
}

/** 친구 줄 오른쪽 — 찌르기 · (나를 찔렀으면) 반응하기 · (방이 열려 있으면) 그 방으로. */
export function PokeButton({
  user,
  name,
  pokes,
  onRoom,
  onReact,
}: {
  user: string;
  name: string;
  pokes: PcPokes;
  onRoom: (id: string) => void;
  onReact: (pokeId: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const room = pokes.rooms.find((r) => r.peer === user);
  const incoming = pokes.incoming.find((p) => p.from === user);
  const sent = pokes.sent.includes(user);
  if (incoming && !room) {
    return (
      <button
        type="button"
        className="small-btn primary"
        aria-label={`${name}님 콕에 반응하기`}
        onClick={() => onReact(incoming.id)}
      >
        콕!
      </button>
    );
  }
  const label = room ? `${name}님과 콕 채팅` : sent ? `${name}님을 찔렀어요` : `${name}님 콕 찌르기`;
  const poke = async () => {
    if (room) return onRoom(room.id);
    setBusy(true);
    const r = await window.binu.poke(user).catch(() => null);
    setBusy(false);
    if (r === null) window.alert('콕 찌르지 못했어요. 잠시 뒤 다시 해 주세요');
    else if (r !== 'sent') onRoom(r);
  };
  return (
    <button
      type="button"
      className={sent || room ? 'poke-btn on' : 'poke-btn'}
      aria-label={label}
      title={label}
      disabled={busy || (sent && !room)}
      onClick={() => void poke()}
    >
      <PokeHand />
    </button>
  );
}

const REACTIONS = ['무슨 일이야?', 'ㅋㅋ 왜 불러'];

/** 받은 콕 — 반응하면 콕 채팅이 열린다. 바깥을 눌러 닫으면 콕은 그대로 남는다. */
export function PokeReactDialog({
  poke,
  onClose,
  onRoom,
}: {
  poke: PcPokes['incoming'][number];
  onClose: () => void;
  onRoom: (id: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const react = async (text: string | null) => {
    setBusy(true);
    const room = await window.binu.pokeReact(poke.id, text).catch(() => null);
    onClose();
    if (room === null) window.alert('콕 채팅을 열지 못했어요. 콕이 사라졌을 수 있어요');
    else onRoom(room);
  };
  return (
    <Modal title={`${poke.name}님이 콕 찔렀어요`} onClose={onClose}>
      <p className="muted">
        반응하면 둘만 보는 콕 채팅이 열려요. 한 명이라도 나가면 대화는 사라져요.
      </p>
      <div className="poke-reacts">
        <button type="button" className="primary" disabled={busy} onClick={() => void react(null)}>
          <PokeHand /> 콕 되찌르기
        </button>
        {REACTIONS.map((text) => (
          <button key={text} type="button" disabled={busy} onClick={() => void react(text)}>
            {text}
          </button>
        ))}
        <button
          type="button"
          className="later"
          disabled={busy}
          onClick={() => {
            void window.binu.pokeDismiss(poke.id);
            onClose();
          }}
        >
          나중에 할게
        </button>
      </div>
    </Modal>
  );
}

const textOf = (m: PcPokeRoom['messages'][number]) =>
  m.kind === 'poke' ? '콕!' : (m.text ?? '열 수 없는 메시지');

/** 채팅 목록 줄의 마지막 글. */
export const pokePreview = (room: PcPokeRoom) => {
  const last = room.messages[room.messages.length - 1];
  return last === undefined ? '콕 채팅이 열렸어요' : `${last.mine ? '나: ' : ''}${textOf(last)}`;
};

export function PokeRoom({
  room,
  me,
  recipes,
}: {
  room: PcPokeRoom;
  me: string;
  recipes: Record<string, unknown>;
}) {
  const [draft, setDraft] = useState('');
  const send = async () => {
    const text = draft.trim();
    if (text === '') return;
    setDraft('');
    if (await window.binu.pokeSend(room.id, text).catch(() => false)) return;
    setDraft((now) => now || text);
    window.alert('보내지 못했어요');
  };
  const leave = async () => {
    if (!window.confirm(`콕 채팅을 나갈까요? 나가면 이 방과 대화가 ${room.name}님 화면에서도 사라져요.`))
      return;
    if (!(await window.binu.pokeLeave(room.id).catch(() => false)))
      window.alert('나가지 못했어요. 다시 해 주세요');
  };
  return (
    <>
      <header className="conv-head">
        <span className="poke-title">
          <PokeHand size={18} /> 콕 채팅
        </span>
        <span className="handle">{room.name}</span>
        <button type="button" className="small-btn" onClick={() => void leave()}>
          나가기
        </button>
      </header>
      <p className="poke-note">1회성 방이에요. 한 명이라도 나가면 대화가 모두 사라져요.</p>
      <p className="poke-opened">
        {room.openedByMe
          ? `${room.name}님의 콕에 반응해서 둘만의 콕 채팅이 열렸어요.`
          : `${room.name}님이 콕에 반응해서 둘만의 콕 채팅이 열렸어요.`}
      </p>
      <Stage room={room} me={me} recipes={recipes} />
      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <div className="composer-bar poke-bar">
          <input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="메시지 보내기..."
            aria-label="메시지"
            maxLength={500}
            autoFocus
          />
          <button type="submit" className="send" disabled={draft.trim() === ''}>
            보내기
          </button>
        </div>
      </form>
    </>
  );
}

/** 두 캐릭터 + 머리 위 말풍선(쪽마다 3개). 무대를 누르면 상대를 다시 콕 찌른다. */
function Stage({
  room,
  me,
  recipes,
}: {
  room: PcPokeRoom;
  me: string;
  recipes: Record<string, unknown>;
}) {
  const still = motionMode() !== 'full';
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), still ? 1_000 : 1_000 / SCENE_FPS);
    return () => clearInterval(timer);
  }, [still]);
  const look = useMemo(
    () => ({ me: lookOf(recipes, me), peer: lookOf(recipes, room.peer) }),
    [recipes, me, room.peer],
  );
  // 새로 온 콕 · 글에 맞춰 움직인다. 들어올 때는 방금 온 것만.
  const last = room.messages[room.messages.length - 1];
  const cue = useRef<{ id: string; at: number } | null>(null);
  if (last !== undefined && cue.current?.id !== last.id) {
    const live = cue.current !== null || Math.abs(Date.now() - last.at) < 5_000;
    cue.current = { id: last.id, at: live ? Date.now() : 0 };
  }
  const t = Math.max(0, (now - (cue.current?.at ?? 0)) / 1_000);
  const by = last?.mine ? ('me' as const) : ('peer' as const);
  const runs = pokeStageFrame({
    look,
    now: still ? 0 : now / 1_000,
    poke: !still && last?.kind === 'poke' && t < POKE_ANIM_SEC ? { by, t } : null,
    talking: !still && last?.kind === 'text' && t < POKE_TALK_SEC ? by : null,
  });
  // 긴 글을 올려 읽던 중이어도 새 글 · 콕이 오면 아래(거꾸로 쌓아서 0)로.
  const area = useRef<HTMLDivElement>(null);
  useEffect(() => {
    area.current!.scrollTop = 0;
  }, [last?.id]);
  const n = room.messages.length;
  const ages = new Map(room.messages.map((m, i) => [m.id, n - 1 - i]));
  return (
    <div ref={area} className="poke-area">
      <div className="poke-stage">
        <div className="poke-talk" aria-live="polite">
          {[false, true].map((mine) => (
            <div key={String(mine)} className={mine ? 'poke-col mine' : 'poke-col'}>
              {room.messages
                .filter((m) => m.mine === mine)
                .slice(-3)
                .map((m) => (
                  <div
                    key={m.id}
                    className={m.kind === 'text' && m.text === null ? 'poke-say lost' : 'poke-say'}
                    style={{ opacity: ages.get(m.id) === 0 ? 1 : ages.get(m.id)! <= 2 ? 0.62 : 0.38 }}
                  >
                    {textOf(m)}
                  </div>
                ))}
            </div>
          ))}
        </div>
        <button
          type="button"
          className="poke-floor"
          aria-label={`${room.name}님 캐릭터 콕 찌르기`}
          title="누르면 콕!"
          onClick={() => void window.binu.pokeSend(room.id, null)}
        >
          <PixelRuns runs={runs} viewBox={`0 0 ${POKE_STAGE_WIDTH} ${POKE_STAGE_HEIGHT}`} />
        </button>
      </div>
    </div>
  );
}
