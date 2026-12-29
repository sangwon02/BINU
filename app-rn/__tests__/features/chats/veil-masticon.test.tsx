/**
 * 가림 무늬 '마스티콘' (2026-10-02 시안 9종) — 본문 대신 5마리 고정 줄.
 *
 * 지키는 것: 본문이 화면에 안 올라간다 · 폭이 본문 길이와 무관하다 · 모습이 시안 순서로
 * 바뀐다 · 그림 데이터가 40×40 격자다. 캐릭터가 예쁜지는 기기에서 본다.
 *
 * ⚠️ 이 저장소의 RNTL 설정은 render/act 가 비동기다(await 필수).
 */

import { act, fireEvent, render, renderHook } from '@testing-library/react-native';
import React from 'react';
import { processColor, StyleSheet, Text } from 'react-native';

import { UI_ICON_PATHS } from '@/components/icons/ui-icons';
import { ModuleShieldFlag } from '@/features/chats/components/chat-room-header';
import { TapToReveal, VeilBlock } from '@/features/chats/components/tap-to-reveal';
import {
  MASTICON_COLOR,
  MASTICON_COUNT,
  MASTICON_FRAME_PATHS,
  MASTICON_GRID,
  MASTICON_PIXEL,
  MASTICON_IDS,
  MASTICON_SIZE,
  useMasticonFrame,
} from '@/features/chats/veil-masticon';
import { MASTICON_ART, type MasticonArt } from '@/features/chats/veil-masticon-art';
import {
  useVeilPatternStore,
  VEIL_PATTERN_LABEL,
  veilPatternLabel,
} from '@/features/chats/veil-pattern-store';
import { useLanguageStore } from '@/features/i18n/language-store';
import { MODULE_STATUS } from '@/features/module/types';
import { useModuleStore } from '@/store/module-store';
import { redesignColors } from '@/theme/redesign';

describe('마스티콘 가림 무늬', () => {
  it('9종 모두 시안 1픽셀 = 2.5pt — 캐릭터가 자리(40pt)의 절반 안팎', () => {
    for (const id of MASTICON_IDS) {
      const xs = MASTICON_FRAME_PATHS[id][0]
        .split('M')
        .slice(1)
        .flatMap((seg) => {
          const [x, rest] = seg.split(' ');
          const w = Number(rest.split('h')[1].split('v')[0]);
          return [Number(x), Number(x) + w];
        });
      const width = Math.max(...xs) - Math.min(...xs);
      // 대부분 8픽셀 = 20pt, 문어 9픽셀 · 핑크 7픽셀 — 모두 2.5pt 의 배수다.
      expect(width % MASTICON_PIXEL).toBeCloseTo(0);
      expect(width).toBeLessThanOrEqual(MASTICON_SIZE / 2 + MASTICON_PIXEL);
    }
    expect(MASTICON_PIXEL).toBe(2.5);
  });

  it('9종 모두 정사각 격자(라임만 32칸, 나머지 40칸)이고, 순서가 가리키는 모습이 다 있다', () => {
    expect(MASTICON_IDS).toHaveLength(9);
    for (const id of MASTICON_IDS) {
      const art: MasticonArt = MASTICON_ART[id];
      const { frames, sequence } = art;
      const grid = art.grid ?? MASTICON_GRID;
      expect(grid).toBe(id === 'lime' ? 32 : MASTICON_GRID);
      for (const frame of frames) {
        expect(frame).toHaveLength(grid);
        for (const row of frame) expect(row).toMatch(new RegExp(`^[.#]{${grid}}$`));
      }
      expect(new Set(MASTICON_FRAME_PATHS[id]).size).toBe(frames.length);
      // 쓰이지 않는 모습도, 없는 모습을 가리키는 순서도 없다.
      expect([...new Set(sequence)].sort()).toEqual(frames.map((_, i) => i));
      expect(MASTICON_COLOR[id]).toMatch(/^#[0-9A-F]{6}$/);
    }
  });

  it('가려진 말풍선은 본문을 그리지 않고 5마리 고정 폭이다', async () => {
    const onReveal = jest.fn();
    const long = await render(
      <TapToReveal hidden onReveal={onReveal} mine={false}>
        <Text>아주 긴 비밀 내용이 여기에 들어 있다고 치자 아주 길게</Text>
      </TapToReveal>,
    );

    expect(long.queryByText(/비밀 내용/)).toBeNull();
    const row = long.getByTestId('tap-to-reveal-masticon');
    expect(StyleSheet.flatten(row.props.style).width).toBe(MASTICON_SIZE * MASTICON_COUNT);

    // 누르면 여전히 열린다.
    await fireEvent.press(long.getByTestId('tap-to-reveal'));
    expect(onReveal).toHaveBeenCalledTimes(1);
    await long.unmount();
  });

  it('잠긴 메시지도 같은 5마리 줄이다', async () => {
    const view = await render(<VeilBlock mine testID="locked" />);
    expect(StyleSheet.flatten(view.getByTestId('locked').props.style).width).toBe(
      MASTICON_SIZE * MASTICON_COUNT,
    );
    await view.unmount();
  });

  it('내 것은 캐릭터 색, 상대 것은 캐릭터와 상관없이 회색이다', async () => {
    useVeilPatternStore.setState({ pattern: 'pink' });
    const fillOf = (view: Awaited<ReturnType<typeof render>>) =>
      collectPaths(view.toJSON())[0]?.props?.fill;
    const color = (c: string) => ({ type: 0, payload: processColor(c) });

    const mine = await render(<VeilBlock mine />);
    expect(fillOf(mine)).toEqual(color(MASTICON_COLOR.pink));
    await mine.unmount();

    const theirs = await render(<VeilBlock mine={false} />);
    expect(fillOf(theirs)).toEqual(color(redesignColors.onDarkMuted));
    await theirs.unmount();
    useVeilPatternStore.setState({ pattern: 'lime' });
  });

  it('모습이 시안 순서대로 1.1초마다 바뀐다 — 길이가 다른 캐릭터도 같은 시계', async () => {
    jest.useFakeTimers();
    try {
      const { result, unmount } = await renderHook(() => ({
        lime: useMasticonFrame('lime'),
        octopus: useMasticonFrame('octopus'),
        teal: useMasticonFrame('teal'),
      }));
      await act(async () => {});
      const lime = [result.current.lime];
      const octopus = [result.current.octopus];
      const teal = [result.current.teal];
      for (let i = 0; i < 7; i += 1) {
        await act(async () => {
          jest.advanceTimersByTime(1100);
        });
        lime.push(result.current.lime);
        octopus.push(result.current.octopus);
        teal.push(result.current.teal);
      }
      // 라임 = 2026-10-16 시안 GIF 순서(6장).
      expect(lime).toEqual([0, 1, 0, 2, 0, 3, 0, 1]);
      expect(octopus).toEqual([0, 1, 2, 3, 0, 3, 2, 1]);
      // 민트는 6장이라 일곱 번째 장에서 처음으로 돌아간다.
      expect(teal).toEqual([0, 1, 2, 1, 0, 3, 0, 1]);
      await unmount();
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('헤더 방패 색 = 고른 마스티콘 색', () => {
  afterEach(() => {
    useVeilPatternStore.setState({ pattern: 'lime' });
    useModuleStore.setState({ status: MODULE_STATUS.off });
  });

  /** 방패 경로(RNSVGPath)의 stroke — 네이티브 색 형식이라 `processColor` 로 비교한다. */
  function shieldStroke(view: Awaited<ReturnType<typeof render>>): unknown {
    const d = UI_ICON_PATHS.shield[0];
    return collectPaths(view.toJSON()).find((n) => n.props?.d === d)?.props?.stroke;
  }

  const stroke = (color: string) => ({ type: 0, payload: processColor(color) });

  it('모듈이 붙어 있으면 설정의 캐릭터 색으로 바뀐다', async () => {
    useModuleStore.setState({ status: MODULE_STATUS.ready });
    useVeilPatternStore.setState({ pattern: 'pink' });
    const view = await render(<ModuleShieldFlag />);
    expect(shieldStroke(view)).toEqual(stroke(MASTICON_COLOR.pink));

    await act(async () => {
      useVeilPatternStore.setState({ pattern: 'teal' });
    });
    expect(shieldStroke(view)).toEqual(stroke(MASTICON_COLOR.teal));
    await view.unmount();
  });
});

interface JsonNode {
  type?: string;
  props?: Record<string, unknown>;
  children?: unknown;
}

function collectPaths(node: unknown, out: JsonNode[] = []): JsonNode[] {
  if (Array.isArray(node)) {
    node.forEach((child) => collectPaths(child, out));
    return out;
  }
  if (!node || typeof node !== 'object') return out;
  const typed = node as JsonNode;
  if (typed.type === 'RNSVGPath') out.push(typed);
  collectPaths(typed.children, out);
  return out;
}

describe('무늬 이름 — 표시 언어', () => {
  afterEach(() => useLanguageStore.setState({ language: 'en' }));

  it('영어 모드는 영어, 한국어 모드는 예전 이름 그대로 (읽는 순간 고른다)', () => {
    expect(veilPatternLabel('teal')).toBe('Mint');
    expect(VEIL_PATTERN_LABEL.octopus).toBe('Octopus');
    useLanguageStore.setState({ language: 'ko' });
    expect(veilPatternLabel('teal')).toBe('민트');
    expect(MASTICON_IDS.map((id) => VEIL_PATTERN_LABEL[id])).toEqual(
      MASTICON_IDS.map((id) => veilPatternLabel(id)),
    );
    expect(VEIL_PATTERN_LABEL.lime).toBe('라임');
    expect(VEIL_PATTERN_LABEL.yellow).toBe('옐로');
  });
});
