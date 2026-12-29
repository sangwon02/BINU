import { act, render, screen, waitFor } from '@testing-library/react-native';
import type { ReactNode } from 'react';

import { BubbleBody } from '@/features/chats/components/bubble-body';
import { useLanguageStore } from '@/features/i18n/language-store';
import {
  cacheKey,
  clearRoomTranslations,
  resetTranslateQueueForTest,
  roomLang,
  useTranslateStore,
} from '@/features/translate/translate-store';
import { TranslateRoomContext } from '@/features/translate/use-translated-text';

jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(async () => true) }));

const mockTranslate = jest.fn();

jest.mock('../../../modules/binu-translate', () => ({
  isTranslationSupported: () => true,
  isTranslationReady: jest.fn(async () => true),
  prepareTranslation: jest.fn(async () => undefined),
  translateTexts: (...args: unknown[]) => mockTranslate(...args),
}));

const ROOM = 'normal:room-1';
const SECRET = 'secret:room-2';

function inRoom(children: ReactNode, room = ROOM) {
  return <TranslateRoomContext.Provider value={room}>{children}</TranslateRoomContext.Provider>;
}

/** 묶음 대기(30ms)가 지나고 결과가 들어올 때까지. */
async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 80));
  });
}

beforeEach(() => {
  resetTranslateQueueForTest();
  useTranslateStore.setState({ targets: {}, langs: {}, preparing: {}, cache: {} });
  mockTranslate.mockReset();
  mockTranslate.mockImplementation(async (texts: string[], _source: string, target: string) =>
    texts.map((x) => `[${target}] ${x}`),
  );
});

describe('대화 번역', () => {
  it('번역을 켜지 않으면 원문 그대로', async () => {
    await render(inRoom(<BubbleBody text="See you tomorrow" mine={false} />));
    await settle();
    expect(screen.getByText('See you tomorrow')).toBeTruthy();
    expect(mockTranslate).not.toHaveBeenCalled();
  });

  it('한국어로 — 영어 말풍선만 한 번에 묶어 옮기고 한국어는 그대로', async () => {
    useTranslateStore.getState().setTarget(ROOM, 'ko');
    await render(
      inRoom(
        <>
          <BubbleBody text="See you tomorrow" mine={false} />
          <BubbleBody text="Good night" mine />
          <BubbleBody text="내일 봐" mine={false} />
        </>,
      ),
    );
    await waitFor(() => expect(screen.getByText('[ko] See you tomorrow')).toBeTruthy());
    expect(screen.getByText('[ko] Good night')).toBeTruthy();
    expect(screen.getByText('내일 봐')).toBeTruthy();
    expect(mockTranslate).toHaveBeenCalledTimes(1);
    expect(mockTranslate).toHaveBeenCalledWith(['See you tomorrow', 'Good night'], 'en', 'ko');
  });

  it('영어로 켰다가 원문으로 되돌리기', async () => {
    useTranslateStore.getState().setTarget(ROOM, 'en');
    await render(inRoom(<BubbleBody text="내일 봐" mine={false} />));
    await waitFor(() => expect(screen.getByText('[en] 내일 봐')).toBeTruthy());
    await act(async () => useTranslateStore.getState().setTarget(ROOM, null));
    expect(screen.getByText('내일 봐')).toBeTruthy();
  });

  it('언어마다 따로 묶어 옮긴다 — 일본어 · 중국어 · 아랍어 → 한국어', async () => {
    useTranslateStore.getState().setTarget(ROOM, 'ko');
    await render(
      inRoom(
        <>
          <BubbleBody text="ありがとう" mine={false} />
          <BubbleBody text="谢谢你" mine={false} />
          <BubbleBody text="شكرا جزيلا" mine={false} />
          <BubbleBody text="고마워" mine />
        </>,
      ),
    );
    await waitFor(() => expect(screen.getByText('[ko] ありがとう')).toBeTruthy());
    expect(screen.getByText('[ko] 谢谢你')).toBeTruthy();
    expect(screen.getByText('[ko] شكرا جزيلا')).toBeTruthy();
    expect(screen.getByText('고마워')).toBeTruthy();
    expect(mockTranslate).toHaveBeenCalledWith(['ありがとう'], 'ja', 'ko');
    expect(mockTranslate).toHaveBeenCalledWith(['谢谢你'], 'zh', 'ko');
    expect(mockTranslate).toHaveBeenCalledWith(['شكرا جزيلا'], 'ar', 'ko');
  });

  it('한 번 옮긴 글은 다시 부르지 않는다', async () => {
    useTranslateStore.getState().setTarget(ROOM, 'ko');
    await render(inRoom(<BubbleBody text="See you tomorrow" mine={false} />));
    await waitFor(() => expect(screen.getByText('[ko] See you tomorrow')).toBeTruthy());
    await render(inRoom(<BubbleBody text="See you tomorrow" mine />));
    await settle();
    expect(mockTranslate).toHaveBeenCalledTimes(1);
  });

  it('옮기지 못하면 원문을 보여 준다', async () => {
    mockTranslate.mockImplementation(async (texts: string[]) => texts.map(() => null));
    useTranslateStore.getState().setTarget(ROOM, 'ko');
    await render(inRoom(<BubbleBody text="See you tomorrow" mine={false} />));
    await settle();
    expect(mockTranslate).toHaveBeenCalledTimes(1);
    expect(screen.getByText('See you tomorrow')).toBeTruthy();
  });

  it('번역 방 밖(미리보기 등)에서는 옮기지 않는다', async () => {
    useTranslateStore.getState().setTarget(ROOM, 'ko');
    await render(<BubbleBody text="See you tomorrow" mine={false} />);
    await settle();
    expect(screen.getByText('See you tomorrow')).toBeTruthy();
    expect(mockTranslate).not.toHaveBeenCalled();
  });

  it('가린 말풍선 · 이모지만 있는 글은 옮기지 않는다', async () => {
    useTranslateStore.getState().setTarget(ROOM, 'ko');
    await render(
      inRoom(
        <>
          <BubbleBody text="Tap to read me" mine={false} hidden />
          <BubbleBody text="😀😀" mine={false} />
        </>,
      ),
    );
    await settle();
    expect(mockTranslate).not.toHaveBeenCalled();
  });

  it('토글을 껐다 켜면 그 방에서 마지막으로 고른 언어로 돌아온다', async () => {
    useLanguageStore.setState({ language: 'en' });
    expect(roomLang(ROOM)).toBe('en'); // 처음엔 앱 화면 언어
    useTranslateStore.getState().setTarget(ROOM, 'ja');
    useTranslateStore.getState().setTarget(ROOM, null);
    expect(useTranslateStore.getState().targets[ROOM]).toBeUndefined();
    expect(roomLang(ROOM)).toBe('ja');
  });

  it('비밀 방 번역문은 그 방 칸에만 담고, 방을 나가면 버린다', async () => {
    useTranslateStore.getState().setTarget(SECRET, 'ko');
    useTranslateStore.getState().setTarget(ROOM, 'ko');
    await render(inRoom(<BubbleBody text="Secret plan" mine={false} />, SECRET));
    await waitFor(() => expect(screen.getByText('[ko] Secret plan')).toBeTruthy());
    const cache = useTranslateStore.getState().cache;
    expect(cache[cacheKey('ko', 'Secret plan')]).toBeUndefined(); // 일반 칸에는 없다
    expect(cache[cacheKey('ko', 'Secret plan', SECRET)]).toBe('[ko] Secret plan');

    clearRoomTranslations(SECRET);
    expect(Object.keys(useTranslateStore.getState().cache)).toHaveLength(0);
    expect(useTranslateStore.getState().targets[SECRET]).toBe('ko'); // 보기 언어는 남는다
  });

  it('옮기는 중에 비밀 방을 나가면 늦게 온 결과도 버린다', async () => {
    let release: (v: string[]) => void = () => {};
    mockTranslate.mockImplementation(
      () =>
        new Promise<string[]>((resolve) => {
          release = resolve;
        }),
    );
    useTranslateStore.getState().setTarget(SECRET, 'ko');
    await render(inRoom(<BubbleBody text="Late reply" mine={false} />, SECRET));
    await waitFor(() => expect(mockTranslate).toHaveBeenCalledTimes(1));
    clearRoomTranslations(SECRET);
    await act(async () => release(['[ko] Late reply']));
    await settle();
    expect(Object.keys(useTranslateStore.getState().cache)).toHaveLength(0);
  });

  it('일반 방은 나가도 번역문을 지우지 않는다', async () => {
    useTranslateStore.getState().setTarget(ROOM, 'ko');
    await render(inRoom(<BubbleBody text="See you" mine={false} />));
    await waitFor(() => expect(screen.getByText('[ko] See you')).toBeTruthy());
    clearRoomTranslations(ROOM);
    expect(useTranslateStore.getState().cache[cacheKey('ko', 'See you')]).toBe('[ko] See you');
  });
});
