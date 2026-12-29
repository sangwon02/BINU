// 아바타 모션 — '안녕' · '축하해' 같은 글에 두 사람의 아바타가 움직인다. 고르는 규칙 · 장면 그림은 휴대폰 코드
// (pixel-character/motion)를 그대로 쓰고, 그리는 것만 웹(svg)으로 옮겼다.
import { useEffect, useRef, useState, type RefObject } from 'react';

import { analyzableText } from '@/features/assistant/report/analyzable-text';
import { isCommentBodyText } from '@/features/chats/message-comment';
import {
  chibiLookFromRecipe,
  defaultRecipeFor,
} from '@/features/pixel-character/motion/chibi-look';
import {
  InteractionDirector,
  sceneRoles,
  type InteractionEvent,
} from '@/features/pixel-character/motion/interaction-rules';
import {
  SCENE_FPS,
  SCENE_WIDTH,
  sceneFrame,
  SCENES,
  type ColorRun,
} from '@/features/pixel-character/motion/scene-frame';
import type { PixelRecipe } from '@/features/pixel-character/pixel-recipe';

import type { PcMessage } from '../engine/engine';

/**
 * 움직임 설정 — 고르지 않았으면 컴퓨터의 '동작 줄이기'를 따른다(그때는 정지 그림). 설정 메뉴에서 켜면
 * 그 설정과 상관없이 움직인다.
 */
export type MotionMode = 'off' | 'still' | 'full';
const MOTION_KEY = 'binu.motion';
export function motionMode(): MotionMode {
  const picked = localStorage.getItem(MOTION_KEY);
  if (picked !== null) return picked === 'on' ? 'full' : 'off';
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'still' : 'full';
}
export const setMotion = (on: boolean) => localStorage.setItem(MOTION_KEY, on ? 'on' : 'off');

/** 서버에서 받은 조합, 없으면 아이디로 만든 기본 아바타(휴대폰과 같다). */
export const lookOf = (recipes: Record<string, unknown>, user: string) =>
  chibiLookFromRecipe(
    (recipes[user.toLowerCase()] as PixelRecipe | undefined) ?? defaultRecipeFor(user),
  );

const runsPath = (rects: ColorRun['rects']) =>
  rects.map(([x, y, w, h]) => `M${x} ${y}h${w}v${h}h${-w}z`).join('');

export function PixelRuns({ runs, viewBox }: { runs: readonly ColorRun[]; viewBox: string }) {
  return (
    <svg viewBox={viewBox} shapeRendering="crispEdges" aria-hidden>
      {runs.map((r, i) => (
        <path key={i} d={runsPath(r.rects)} fill={r.color} />
      ))}
    </svg>
  );
}

// 이번 실행 동안 방마다 — 이미 본 글로 다시 움직이지 않게 하고, 돌아오면 그사이 온 마지막 것만 보여 준다.
const directors = new Map<string, InteractionDirector>();
const seenUntil = new Map<string, number>();

function useVisible(): boolean {
  const [visible, setVisible] = useState(() => !document.hidden);
  useEffect(() => {
    const on = () => setVisible(!document.hidden);
    document.addEventListener('visibilitychange', on);
    return () => document.removeEventListener('visibilitychange', on);
  }, []);
  return visible;
}

interface Playing {
  sceneId: ReturnType<typeof sceneRoles>['sceneId'];
  look: ReturnType<typeof sceneRoles>['look'];
  ids: readonly string[];
  token: number;
  /** 말풍선을 밀어 올릴 높이(px). */
  space: number;
}

/**
 * 대화 위에 겹치는 무대. `rows` = 화면에 그린 줄(오래된 것부터), `peer` = 1:1 상대 · 단톡이면 최근에 말한 멤버.
 * `onSpace` = 맨 아래를 보고 있을 때 말풍선을 밀어 올릴 높이(px · 끝나면 0).
 */
export function MotionStage({
  room,
  me,
  peer,
  rows,
  edited,
  recipes,
  mode,
  list,
  onSpace,
}: {
  room: string;
  me: string;
  peer: string;
  rows: readonly PcMessage[];
  edited: ReadonlySet<string>;
  recipes: Record<string, unknown>;
  mode: MotionMode;
  list: RefObject<HTMLDivElement | null>;
  onSpace: (px: number) => void;
}) {
  const visible = useVisible();
  const entered = useRef(false);
  const fresh = useRef(true);
  const stage = useRef<HTMLDivElement>(null);
  const [playing, setPlaying] = useState<Playing | null>(null);

  useEffect(() => {
    // 창을 안 보는 동안은 고르지 않는다 — 돌아올 때 `enter` 가 그사이 온 글을 본다.
    if (!visible) {
      entered.current = false;
      return;
    }
    const director = directors.get(room) ?? new InteractionDirector();
    directors.set(room, director);
    const newestFirst = rows
      .filter((m) => !isCommentBodyText(m.text))
      .map((m) => ({
        messageId: m.id,
        senderId: m.from,
        timestamp: m.ts,
        text: edited.has(m.id) ? null : analyzableText(m.text),
        failed: m.status === 'failed',
      }))
      .reverse();
    const el = list.current;
    const guards = {
      enabled: mode !== 'off' && me !== '' && peer !== '',
      viewing: true,
      searching: false,
      tapToReveal: false,
      limeBusy: false,
      // 방을 막 열었으면 곧 맨 아래로 내려간다(App) — 아직 안 내려간 자리를 재지 않는다.
      nearBottom:
        fresh.current || el === null || el.scrollHeight - el.scrollTop - el.clientHeight < 200,
      selfId: me,
    };
    let event: InteractionEvent | null;
    if (entered.current) event = director.observe(newestFirst, guards, Date.now());
    else event = director.enter(newestFirst, guards, seenUntil.get(room) ?? null).event;
    entered.current = true;
    fresh.current = false;
    const newest = newestFirst.reduce((max, r) => Math.max(max, r.timestamp), 0);
    // 빈 방도 적는다 — 다른 방에 다녀온 사이 온 첫 글이 움직이게.
    seenUntil.set(room, Math.max(newest, seenUntil.get(room) ?? 0));
    if (event === null) {
      // 움직이던 글이 지워지거나 고쳐졌다 · 움직임을 껐다.
      const gone = (id: string) => newestFirst.find((r) => r.messageId === id)?.text == null;
      setPlaying((p) => (p !== null && (mode === 'off' || p.ids.some(gone)) ? null : p));
      return;
    }
    const mine = event.senderId.toLowerCase() === me.toLowerCase();
    const other = mine ? peer : event.senderId;
    const roles = sceneRoles(event.kind, mine, lookOf(recipes, me), lookOf(recipes, other));
    const width = stage.current?.firstElementChild?.clientWidth ?? SCENE_WIDTH;
    const space = guards.nearBottom ? (SCENES[roles.sceneId].space * width) / SCENE_WIDTH : 0;
    setPlaying({ ...roles, ids: event.ids, token: Date.now(), space });
  }, [rows, visible, mode]);

  useEffect(() => onSpace(playing?.space ?? 0), [playing]);

  return (
    <div className="motion" ref={stage} aria-hidden>
      {/* 무대 폭 — 말풍선을 밀어 올릴 높이도 이것으로 잰다 */}
      <div className="motion-stage">
        {playing !== null && mode !== 'off' ? (
          <Scene
            key={playing.token}
            playing={playing}
            still={mode === 'still'}
            onEnd={() => setPlaying((p) => (p?.token === playing.token ? null : p))}
          />
        ) : null}
      </div>
    </div>
  );
}

function Scene({
  playing,
  still,
  onEnd,
}: {
  playing: Playing;
  still: boolean;
  onEnd: () => void;
}) {
  const scene = SCENES[playing.sceneId];
  const [t, setT] = useState(still ? scene.still : 0);
  useEffect(() => {
    const start = Date.now();
    const end = setTimeout(onEnd, still ? 1_500 : scene.T * 1_000);
    const tick = still
      ? undefined
      : setInterval(() => setT((Date.now() - start) / 1_000), 1_000 / SCENE_FPS);
    return () => {
      clearTimeout(end);
      clearInterval(tick);
    };
  }, []);
  // 무대 바닥(752)이 대화 아래 끝이다(휴대폰 framePaths 와 같다).
  return (
    <PixelRuns runs={sceneFrame(playing.sceneId, t, playing.look)} viewBox={`0 0 ${SCENE_WIDTH} 752`} />
  );
}
