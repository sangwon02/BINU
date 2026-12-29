import type { ChibiLook } from './motion/scene-frame';

/**
 * CO-SHOW 캐릭터 칸 데이터 "치비 팩" v1 (2026-11-12).
 *
 * CO-SHOW 부스에서 사진으로 만든 AI 픽셀 캐릭터를 채팅 모션 엔진(`scene-frame.ts`, 18x20 칸)에
 * 맞춰 칸 단위로 옮긴 것. 머리카락은 칸마다 색(`hairFront` · `hairBack` = [x, y, 색]),
 * 몸통 6x4 · 소매 4줄 · 다리 3줄은 칸별 색이다. 눈 · 입 · 팔다리 움직임은 엔진이 그린다.
 *
 * 서버(`/me/coshow-characters`)가 모양을 검사해 주지만, 상대 앱이 보낸 조합(`recipe.chibi`)으로도
 * 들어오므로 그리기 전에 여기서 한 번 더 고친다 — 틀리면 통째로 버린다(기본 캐릭터로 그린다).
 */
export interface ChibiPack {
  readonly v: 1;
  /** 보관함 캐릭터 id — 캐릭터 화면에서 어느 것을 골랐는지 표시한다. */
  readonly id?: string;
  readonly skin: string;
  readonly hair: string;
  readonly hairFront: readonly (readonly [number, number, string])[];
  readonly hairBack: readonly (readonly [number, number, string])[];
  /** 4줄 x 6칸 (엔진 칸 x 6..11, y 10..13) */
  readonly torso: readonly (readonly string[])[];
  /** 4줄 (y 10..13) */
  readonly sleeve: readonly string[];
  /** 3줄 (y 14..16) */
  readonly leg: readonly string[];
  readonly shoe: string;
  readonly eye?: string;
}

const HEX = /^#[0-9a-fA-F]{6}$/;
const ID = /^[A-Za-z0-9_-]{1,32}$/;
const MAX_CELLS = 400;

function color(value: unknown): string | null {
  return typeof value === 'string' && HEX.test(value) ? value.toLowerCase() : null;
}

function colors(value: unknown, n: number): string[] | null {
  if (!Array.isArray(value) || value.length !== n) return null;
  const out = value.map(color);
  return out.every((c): c is string => c !== null) ? out : null;
}

function cells(value: unknown): [number, number, string][] | null {
  if (!Array.isArray(value) || value.length > MAX_CELLS) return null;
  const out: [number, number, string][] = [];
  for (const cell of value) {
    if (!Array.isArray(cell) || cell.length !== 3) return null;
    const [x, y, c] = cell as unknown[];
    const hex = color(c);
    if (!Number.isInteger(x) || !Number.isInteger(y) || hex === null) return null;
    if ((x as number) < -1 || (x as number) > 18 || (y as number) < -1 || (y as number) > 19)
      return null;
    out.push([x as number, y as number, hex]);
  }
  return out;
}

/** 틀린 데가 하나라도 있으면 undefined. */
export function sanitizeChibiPack(input: unknown): ChibiPack | undefined {
  if (typeof input !== 'object' || input === null) return undefined;
  const raw = input as Record<string, unknown>;
  if (raw.v !== 1) return undefined;
  const skin = color(raw.skin),
    hair = color(raw.hair),
    shoe = color(raw.shoe);
  const hairFront = cells(raw.hairFront),
    hairBack = cells(raw.hairBack);
  const torso =
    Array.isArray(raw.torso) && raw.torso.length === 4 ? raw.torso.map((r) => colors(r, 6)) : null;
  const sleeve = colors(raw.sleeve, 4),
    leg = colors(raw.leg, 3);
  if (!skin || !hair || !shoe || !hairFront || !hairBack || !sleeve || !leg) return undefined;
  if (!torso || torso.some((r) => r === null)) return undefined;
  const eye = raw.eye == null ? undefined : color(raw.eye);
  if (eye === null) return undefined;
  const id = typeof raw.id === 'string' && ID.test(raw.id) ? raw.id : undefined;
  return {
    v: 1,
    ...(id ? { id } : {}),
    skin,
    hair,
    hairFront,
    hairBack,
    torso: torso as string[][],
    sleeve,
    leg,
    shoe,
    ...(eye ? { eye } : {}),
  };
}

const clampIndex = (i: number, n: number) => Math.min(n - 1, Math.max(0, i));

/** 팩 → 모션 엔진의 모습. 머리카락은 칸 데이터(`hairCells`)로 칠한다. */
export function chibiLookFromPack(pack: ChibiPack): ChibiLook {
  return {
    skin: pack.skin,
    hair: pack.hair,
    sleeve: (y) => pack.sleeve[clampIndex(y - 10, 4)],
    torso: (x, y) => pack.torso[clampIndex(y - 10, 4)][clampIndex(x - 6, 6)],
    leg: (y) => pack.leg[clampIndex(y - 14, 3)],
    shoe: pack.shoe,
    back: [],
    front: [],
    hairCells: { front: pack.hairFront, back: pack.hairBack },
    ...(pack.eye ? { eye: pack.eye } : {}),
  };
}

/** 같은 캐릭터인지 비교용 (저장 버튼 활성화). */
export function chibiKey(pack: ChibiPack | undefined): string {
  if (!pack) return '';
  return pack.id ?? `${pack.skin}${pack.hair}${pack.hairFront.length}${pack.torso.join()}`;
}
