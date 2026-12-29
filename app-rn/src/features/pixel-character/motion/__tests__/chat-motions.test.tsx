import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { AccessibilityInfo, Linking, Text, ScrollView } from 'react-native';

import * as textAnalysis from '@/features/assistant/report/analyzable-text';
import { BubbleBody } from '@/features/chats/components/bubble-body';
import { encodeCommentBodyText, foldComments } from '@/features/chats/message-comment';
import { encodeReplyBodyText } from '@/features/chats/normal-reply-body-codec';
import { sortNormalMessages, type NormalMessage } from '@/features/chats/normal-chat-model';

import { MotionBubbleBody } from '../motion-bubble-body';
import { MotionStage } from '../motion-stage';
import { EMPTY_ROOM, useMotionStore } from '../motion-store';
import { __testing as peerRecipes } from '../../peer-recipes';
import { saveCharacterRecipe } from '../../pixel-storage';
import { DEFAULT_RECIPE, type PixelRecipe } from '../../pixel-recipe';
import { chibiLookFromRecipe, defaultRecipeFor } from '../chibi-look';
import { limeBlocksMotion } from '../interaction-rules';
import { CHAR } from '../scene-frame';
import { motionRoomKey, motionTextDigest, useChatMotions } from '../use-chat-motions';

jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn() }));
const mockAccessibility = { reduced: false };
jest.mock('@/features/chats/veil-masticon', () => ({
  ...jest.requireActual('@/features/chats/veil-masticon'),
  useMasticonReduceMotion: () => mockAccessibility.reduced,
}));

const NOW = 1800000000000;
const none = new Set<string>();
let roomId: string;
let roomNumber = 0;
const message = (id: string, text: string, extra: Partial<NormalMessage> = {}): NormalMessage => ({
  messageId: id,
  bodyText: text,
  senderId: 'peer',
  timestamp: Date.now(),
  status: 'delivered',
  ...extra,
});
const displayRows = (rows: NormalMessage[]) =>
  [...foldComments(sortNormalMessages(rows), { keepOrphans: true }).rows].reverse();
interface Props {
  rows: NormalMessage[];
  viewing?: boolean;
  searching?: boolean;
  tapToReveal?: boolean;
  limeBusy?: boolean;
  editedIds?: ReadonlySet<string>;
}
function Harness({
  rows,
  viewing = true,
  searching = false,
  tapToReveal = false,
  limeBusy = false,
  editedIds = none,
}: Props) {
  const motion = useChatMotions({
    roomId,
    messages: rows,
    selfId: 'me',
    peerId: 'peer',
    viewing,
    searching,
    tapToReveal,
    limeBusy,
    editedIds,
  });
  return (
    <ScrollView testID="scroll" onScroll={motion.onScroll}>
      <Text testID="pull-match">{String(motion.matchesNewest)}</Text>
      {rows.map((row) => (
        <MotionBubbleBody
          key={row.messageId}
          roomId={roomId}
          messageId={row.messageId}
          eligible={
            !tapToReveal &&
            !row.lockedByAuthorId &&
            !row.sealedBroken &&
            !editedIds.has(row.messageId)
          }
          text={row.bodyText}
          mine={row.senderId === 'me'}
          linkify
        />
      ))}
      <MotionStage roomId={roomId} />
    </ScrollView>
  );
}
const playing = () => useMotionStore.getState().rooms[roomId]?.playing ?? null;
const marks = () => useMotionStore.getState().rooms[roomId]?.marks ?? {};

beforeEach(() => {
  mockAccessibility.reduced = false;
  jest.spyOn(Date, 'now').mockReturnValue(NOW);
  jest.spyOn(AccessibilityInfo, 'isScreenReaderEnabled').mockResolvedValue(false);
  roomId = motionRoomKey('me', `room-${++roomNumber}`);
  useMotionStore.setState({ enabled: true, rooms: {} });
});
afterEach(() => {
  jest.restoreAllMocks();
});

it('baselines history, plays a new row once, and underlines only that played row', async () => {
  const old = message('old', '안녕', { timestamp: NOW - 1000 });
  const view = await render(<Harness rows={[old]} />);
  expect(playing()).toBeNull();
  expect(screen.queryByTestId('bubble-motion-word')).toBeNull();
  const row = message('new', '안녕!');
  await view.rerender(<Harness rows={[row, old]} />);
  expect(playing()?.sceneId).toBe('wave');
  expect(screen.getByTestId('bubble-motion-word')).toHaveTextContent('안녕');
  expect(Object.keys(marks())).toEqual(['new']);
  await act(() => useMotionStore.getState().finish(roomId));
  await view.rerender(<Harness rows={[{ ...row, status: 'read' }, old]} />);
  expect(playing()).toBeNull();
  await view.rerender(
    <Harness rows={[{ ...row, bodyText: '축하' }, old]} editedIds={new Set(['new'])} />,
  );
  expect(playing()).toBeNull();
  expect(screen.queryByTestId('bubble-motion-word')).toBeNull();
  await view.rerender(<Harness rows={[old]} />);
  expect(playing()).toBeNull();
});

it.each([
  ['안녕!', 'wave', false],
  ['고민이야', 'think', false],
  ['안녕!', 'wave', true],
  ['고민이야', 'think', true],
] as const)(
  'plays the next %s as %s immediately, including during playback=%s',
  async (text, sceneId, duringPlayback) => {
    const old = message('old', 'ordinary', { timestamp: NOW - 1000 });
    const first = message('first', '안녕');
    const view = await render(<Harness rows={[old]} />);
    await view.rerender(<Harness rows={[first, old]} />);
    const firstToken = playing()!.token;
    if (!duringPlayback) await act(() => useMotionStore.getState().finish(roomId, firstToken));
    const second = message('second', text);
    await view.rerender(<Harness rows={[second, first, old]} />);
    const replacement = playing();
    expect(replacement?.sceneId).toBe(sceneId);
    expect(replacement?.token).not.toBe(firstToken);
    expect(Object.keys(marks())).toEqual(['first', 'second']);
    await act(() => useMotionStore.getState().finish(roomId, firstToken));
    expect(playing()).toBe(replacement);
  },
);

it.each([false, true])(
  '야!는 재생 중 여부=%s와 관계없이 보낼 때마다 호출한다',
  async (duringPlayback) => {
    const old = message('old', 'ordinary', { timestamp: NOW - 1000 });
    const view = await render(<Harness rows={[old]} />);
    const rows = [old];
    let previousToken: number | undefined;
    for (const id of ['1', '2', '3', '4']) {
      rows.unshift(message(id, '야!'));
      await view.rerender(<Harness rows={[...rows]} />);
      expect(playing()?.sceneId).toBe('callIn');
      expect(playing()?.token).not.toBe(previousToken);
      expect(marks()[id]?.kind).toBe('call');
      previousToken = playing()?.token;
      if (!duringPlayback) await act(() => useMotionStore.getState().finish(roomId));
    }
    expect(Object.keys(marks())).toHaveLength(4);
  },
);

it('야 두 행 뒤의 야!는 한 번 재생하고 세 행 모두에 밑줄을 표시한다', async () => {
  const old = message('old', 'ordinary', { timestamp: NOW - 1000 });
  const view = await render(<Harness rows={[old]} />);
  const play = jest.spyOn(useMotionStore.getState(), 'play');
  const first = message('first', '야');
  const second = message('second', '야');
  const bang = message('bang', '야!');
  await view.rerender(<Harness rows={[first, old]} />);
  await view.rerender(<Harness rows={[second, first, old]} />);
  expect(playing()).toBeNull();
  await view.rerender(<Harness rows={[bang, second, first, old]} />);
  expect(playing()?.sceneId).toBe('callIn');
  expect(play).toHaveBeenCalledTimes(1);
  expect(Object.keys(marks())).toEqual(['bang', 'second', 'first']);
  expect(screen.getAllByTestId('bubble-motion-word')).toHaveLength(3);
});

it('finds a later arrival behind three known rows with newer timestamps', async () => {
  const old = message('old', 'ordinary', { timestamp: NOW - 1000 });
  const view = await render(<Harness rows={[old]} />);
  const newer = [
    message('first', '안녕', { timestamp: NOW + 3000 }),
    message('second', 'ordinary', { timestamp: NOW + 2000 }),
    message('third', 'ordinary', { timestamp: NOW + 1000 }),
  ];
  await view.rerender(<Harness rows={[...newer, old]} />);
  const firstToken = playing()!.token;
  const later = message('later', '축하', { timestamp: NOW });
  await view.rerender(<Harness rows={[...newer, later, old]} />);
  expect(playing()?.sceneId).toBe('cheer');
  expect(playing()?.token).not.toBe(firstToken);
  expect(marks().later?.kind).toBe('cheer');
});

it.each([false, true])(
  'does not start or interrupt playback when a comment becomes orphaned, playing=%s',
  async (duringPlayback) => {
    const old = message('old', 'ordinary', { timestamp: NOW - 10_000 });
    const parent = message('parent', 'ordinary', { timestamp: NOW - 5000 });
    const comment = message('comment', encodeCommentBodyText(parent, 'ordinary', '축하'), {
      timestamp: NOW - 1000,
    });
    const view = await render(<Harness rows={displayRows([old, parent, comment])} />);
    const head = message('head', '안녕');
    await view.rerender(<Harness rows={displayRows([old, parent, comment, head])} />);
    expect(playing()?.sceneId).toBe('wave');
    if (!duringPlayback) await act(() => useMotionStore.getState().finish(roomId));
    const before = playing();
    const orphanRows = displayRows([old, comment, head]);
    expect(orphanRows.map((row) => row.messageId)).toEqual(['head', 'comment', 'old']);
    await view.rerender(<Harness rows={orphanRows} />);
    expect(playing()).toBe(before);
    expect(marks().comment).toBeUndefined();

    const arrival = message('arrival', '고민', { timestamp: NOW - 500 });
    await view.rerender(<Harness rows={displayRows([old, comment, arrival, head])} />);
    expect(playing()?.sceneId).toBe('think');
    const replacement = playing();
    const page = message('page', '축하', { timestamp: NOW - 20_000 });
    await view.rerender(<Harness rows={displayRows([page, old, comment, arrival, head])} />);
    expect(playing()).toBe(replacement);
    expect(marks().page).toBeUndefined();
  },
);

it('plays a real arrival behind a comment exposed by the same parent deletion', async () => {
  const old = message('old', 'ordinary', { timestamp: NOW - 10_000 });
  const parent = message('parent', 'ordinary', { timestamp: NOW - 5000 });
  const comment = message('comment', encodeCommentBodyText(parent, 'ordinary', '축하'), {
    timestamp: NOW - 1000,
  });
  const head = message('head', 'ordinary');
  const view = await render(<Harness rows={displayRows([old, parent, comment, head])} />);
  const arrival = message('arrival', '고민', { timestamp: NOW - 2000 });
  await view.rerender(<Harness rows={displayRows([old, arrival, comment, head])} />);
  expect(playing()?.sceneId).toBe('think');
  expect(Object.keys(marks())).toEqual(['arrival']);
});

it('analyzes only the arrival and possible call rows when the list changes', async () => {
  const analyze = jest.spyOn(textAnalysis, 'analyzableText');
  const history = Array.from({ length: 30 }, (_, index) =>
    message(`history-${index}`, `ordinary ${index}`, { timestamp: NOW - index * 100 }),
  );
  const view = await render(<Harness rows={history} />);
  analyze.mockClear();
  const arrival = message('arrival', '축하', { timestamp: NOW - 350 });
  await view.rerender(<Harness rows={[...history.slice(0, 4), arrival, ...history.slice(4)]} />);
  expect(playing()?.sceneId).toBe('cheer');
  expect(analyze).toHaveBeenCalledWith(arrival.bodyText);
  const needed = new Set([...history.slice(0, 3).map((row) => row.bodyText), arrival.bodyText]);
  expect(analyze.mock.calls.every(([body]) => body !== null && needed.has(body))).toBe(true);
});

it('does not replay an optimistic row when its timestamp and status are confirmed', async () => {
  const old = message('old', 'ordinary', { timestamp: NOW - 1000 });
  const view = await render(<Harness rows={[old]} />);
  const pending = message('wire-id', '안녕', { senderId: 'me', status: 'pending' });
  await view.rerender(<Harness rows={[pending, old]} />);
  const firstToken = playing()!.token;
  const confirmed = { ...pending, timestamp: NOW + 2000, status: 'sent' as const };
  await view.rerender(<Harness rows={[confirmed, old]} />);
  expect(playing()?.token).toBe(firstToken);
  await act(() => useMotionStore.getState().finish(roomId, firstToken));
  await view.rerender(<Harness rows={[confirmed, message('later', '안녕'), old]} />);
  expect(playing()?.sceneId).toBe('wave');
  expect(playing()?.token).not.toBe(firstToken);
  expect(Object.keys(marks())).toEqual(['wire-id', 'later']);
});

it('baselines the room again on entry and plays the next new message immediately', async () => {
  const old = message('old', 'ordinary', { timestamp: NOW - 1000 });
  const first = message('first', '안녕');
  const view = await render(<Harness rows={[old]} />);
  await view.rerender(<Harness rows={[first, old]} />);
  await view.unmount();
  expect(playing()).toBeNull();
  const chat = await render(<Harness rows={[first, old]} />);
  expect(playing()).toBeNull();
  await chat.rerender(<Harness rows={[message('second', '안녕'), first, old]} />);
  expect(playing()?.sceneId).toBe('wave');
  expect(Object.keys(marks())).toEqual(['first', 'second']);
});

// 'viewing'(방을 안 보던 중 도착)은 2026-11-12 부터 돌아올 때 재생한다 — 아래 '다른 곳에 있다 들어오면' 테스트.
it.each([
  'searching',
  'tapToReveal',
  'limeBusy',
  'failed',
  'locked',
  'broken',
  'edited',
  'disabled',
  'away',
])('drops %s arrivals without replaying when the guard clears', async (guard) => {
  const old = message('old', 'ordinary', { timestamp: NOW - 1000 });
  const view = await render(<Harness rows={[old]} />);
  const props: Omit<Props, 'rows'> = {};
  const extra: Partial<NormalMessage> = {};
  if (guard === 'searching') props.searching = true;
  if (guard === 'tapToReveal') props.tapToReveal = true;
  if (guard === 'limeBusy') props.limeBusy = true;
  if (guard === 'failed') extra.status = 'failed';
  if (guard === 'locked') extra.lockedByAuthorId = 'peer';
  if (guard === 'broken') extra.sealedBroken = true;
  if (guard === 'edited') props.editedIds = new Set(['new']);
  if (guard === 'disabled') await act(() => useMotionStore.getState().setEnabled(false));
  if (guard === 'away')
    await fireEvent(screen.getByTestId('scroll'), 'scroll', {
      nativeEvent: { contentOffset: { y: 100 } },
    });
  const row = message('new', '안녕', extra);
  await view.rerender(<Harness rows={[row, old]} {...props} />);
  expect(playing()).toBeNull();
  expect(marks()).toEqual({});
  await act(() => useMotionStore.getState().setEnabled(true));
  await view.rerender(
    <Harness
      rows={[
        {
          ...row,
          status: 'delivered',
          protectedAuthor: undefined,
          lockedByAuthorId: undefined,
          sealedBroken: undefined,
        },
        old,
      ]}
    />,
  );
  expect(playing()).toBeNull();
});

it('own sends play away from bottom without adding list space', async () => {
  const old = message('old', 'ordinary', { timestamp: NOW - 1000 });
  const view = await render(<Harness rows={[old]} />);
  await fireEvent(screen.getByTestId('scroll'), 'scroll', {
    nativeEvent: { contentOffset: { y: 400 } },
  });
  await view.rerender(<Harness rows={[message('new', '합격!', { senderId: 'ME' }), old]} />);
  expect(playing()?.sceneId).toBe('cheer');
  expect(playing()?.reserveSpace).toBe(false);
});

it('underlined word replays after a scene ends, keeps long press and link behavior', async () => {
  const onLongPress = jest.fn();
  const view = await render(
    <BubbleBody
      text="안녕 www.binu.app"
      mine={false}
      linkify
      highlights={[{ start: 0, end: 2 }]}
      onHighlightPress={jest.fn()}
      onLongPress={onLongPress}
    />,
  );
  await fireEvent(screen.getByTestId('bubble-motion-word'), 'longPress');
  expect(onLongPress).toHaveBeenCalledTimes(1);
  expect(screen.getByTestId('bubble-link').props.accessibilityRole).toBe('link');
  expect(screen.getByTestId('bubble-link').props.onLongPress).toBeDefined();
  await view.unmount();
  const old = message('old', 'ordinary', { timestamp: NOW - 1000 });
  const chat = await render(<Harness rows={[old]} />);
  await chat.rerender(<Harness rows={[message('new', '안녕!'), old]} />);
  const firstToken = playing()?.token;
  await act(() => useMotionStore.getState().finish(roomId));
  await fireEvent.press(screen.getByTestId('bubble-motion-word'));
  expect(playing()?.sceneId).toBe('wave');
  expect(playing()?.token).not.toBe(firstToken);
});

it('does not make a replay word inside a link', async () => {
  const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
  await render(
    <BubbleBody
      text="https://binu.app/hello"
      mine={false}
      linkify
      highlights={[{ start: 8, end: 12 }]}
      onHighlightPress={jest.fn()}
    />,
  );
  expect(screen.queryByTestId('bubble-motion-word')).toBeNull();
  expect(screen.getByTestId('bubble-link')).toBeTruthy();
  expect(open).not.toHaveBeenCalled();
});

it('ignores quoted trigger words through the existing analyzableText helper', async () => {
  const old = message('old', 'ordinary', { timestamp: NOW - 1000 });
  const view = await render(<Harness rows={[old]} />);
  const reply = encodeReplyBodyText(
    { messageId: 'quote', senderId: 'me', snippet: '합격 축하 안녕' },
    '좋았어',
  );
  await view.rerender(<Harness rows={[message('reply', reply), old]} />);
  expect(playing()).toBeNull();
  expect(marks()).toEqual({});
});

it('hides marks for a changed or veiled message and cancels active art', async () => {
  const old = message('old', 'ordinary', { timestamp: NOW - 1000 });
  const view = await render(<Harness rows={[old]} />);
  const row = message('new', '힘들어');
  await view.rerender(<Harness rows={[row, old]} />);
  expect(playing()?.sceneId).toBe('pat');
  await view.rerender(
    <Harness rows={[{ ...row, protectedAuthor: true, lockedByAuthorId: 'peer' }, old]} />,
  );
  expect(playing()).toBeNull();
  expect(screen.queryByTestId('bubble-motion-word')).toBeNull();
});

it('marks do not appear merely because a row contains a trigger', async () => {
  await render(
    <MotionBubbleBody roomId={roomId} messageId="old" eligible text="축하해" mine={false} />,
  );
  expect(screen.queryByTestId('bubble-motion-word')).toBeNull();
  await act(() =>
    useMotionStore
      .getState()
      .play(
        roomId,
        { sceneId: 'cheer', look: CHAR, reduced: false, reserveSpace: true },
        { old: { kind: 'cheer', digest: motionTextDigest('축하해') } },
      ),
  );
  expect(screen.getByTestId('bubble-motion-word')).toBeTruthy();
  expect((useMotionStore.getState().rooms.unknown ?? EMPTY_ROOM).marks).toEqual({});
});

it('uses my saved recipe and the peer username default at the synchronization seam', async () => {
  saveCharacterRecipe('me', { ...DEFAULT_RECIPE, skin: 4, hair: 'shaved', cloth: 3 });
  const view = await render(
    <Harness rows={[message('old', 'ordinary', { timestamp: NOW - 1000 })]} />,
  );
  await view.rerender(<Harness rows={[message('new', '안녕')]} />);
  expect(playing()?.look.b.skin).toBe(
    chibiLookFromRecipe({ ...DEFAULT_RECIPE, skin: 4, hair: 'shaved', cloth: 3 }).skin,
  );
  expect(playing()?.look.b.front).toEqual([]);
  expect(playing()?.look.a.skin).toBe(chibiLookFromRecipe(defaultRecipeFor('peer')).skin);
});

// 아바타 동기화 (2026-11-11) — 서버에서 받아 둔 상대 조합이 있으면 그 모습으로 그린다.
it('uses the peer recipe fetched from the server instead of the username default', async () => {
  const custom: PixelRecipe = { ...DEFAULT_RECIPE, skin: 2, hair: 'shaved', cloth: 5 };
  peerRecipes.seed('peer', custom);
  try {
    const view = await render(
      <Harness rows={[message('old', 'ordinary', { timestamp: NOW - 1000 })]} />,
    );
    await view.rerender(<Harness rows={[message('new', '안녕')]} />);
    const json = (v: unknown) => JSON.stringify(v);
    expect(json(playing()?.look.a)).toBe(json(chibiLookFromRecipe(custom)));
    expect(json(playing()?.look.a)).not.toBe(json(chibiLookFromRecipe(defaultRecipeFor('peer'))));
  } finally {
    peerRecipes.reset();
  }
});

it('단톡에서 받아 둔 멤버 조합이 있으면 그 멤버 모습으로 재생한다', async () => {
  const custom: PixelRecipe = { ...DEFAULT_RECIPE, skin: 1, hair: 'shaved', cloth: 6 };
  peerRecipes.seed('yonsoo', custom);
  try {
    const old = message('old', '안녕하세요', { timestamp: NOW - 1000 });
    const view = await render(<Harness rows={[old]} />);
    await view.rerender(<Harness rows={[message('g1', '고마워', { senderId: 'yonsoo' }), old]} />);
    expect(playing()?.sceneId).toBe('thanks');
    expect(JSON.stringify(playing()?.look.a)).toBe(JSON.stringify(chibiLookFromRecipe(custom)));
  } finally {
    peerRecipes.reset();
  }
});

// 2026-11-12 — 방을 안 보는 동안 온 인터랙션은 돌아올 때 맨 마지막만 재생, 나머지는 눌러서 본다.
it('다른 곳에 있다 들어오면 그 사이 온 인터랙션 중 맨 마지막만 재생하고, 나머지는 밑줄로 남는다', async () => {
  const old = message('old', '그냥 글', { timestamp: NOW - 60 * 60_000 });
  const view = await render(<Harness rows={[old]} />);
  expect(playing()).toBeNull();
  // 다른 화면에 가 있는 동안 상대가 두 번 보냄(30초보다 오래 전).
  const a = message('a', '축하해', { timestamp: NOW - 10 * 60_000 });
  const b = message('b', '고마워', { timestamp: NOW - 5 * 60_000 });
  await view.rerender(<Harness rows={[old]} viewing={false} />);
  await view.rerender(<Harness rows={[b, a, old]} viewing={false} />);
  expect(playing()).toBeNull();
  // 돌아옴 — 맨 마지막(b)만 재생, a 는 눌러서 볼 수 있게 표시.
  await view.rerender(<Harness rows={[b, a, old]} />);
  expect(playing()?.sceneId).toBe('thanks');
  expect(Object.keys(marks()).sort()).toEqual(['a', 'b']);
  await act(() => useMotionStore.getState().finish(roomId));
  // 다시 나갔다 들어와도 이미 본 것은 다시 재생하지 않는다.
  await view.rerender(<Harness rows={[b, a, old]} viewing={false} />);
  await view.rerender(<Harness rows={[b, a, old]} />);
  expect(playing()).toBeNull();
});

it('방을 처음 열 때(마지막으로 본 기록 없음)는 예전처럼 옛 글을 재생하지 않는다', async () => {
  const a = message('a', '안녕', { timestamp: NOW - 10 * 60_000 });
  await render(<Harness rows={[a]} />);
  expect(playing()).toBeNull();
  expect(marks()).toEqual({});
});

it('빈 방에서 보낸 첫 글도 바로 재생한다 (내 글 · 상대 글)', async () => {
  const view = await render(<Harness rows={[]} />);
  const mine = message('m1', '합격!', { senderId: 'me', timestamp: NOW });
  await view.rerender(<Harness rows={[mine]} />);
  expect(playing()?.sceneId).toBe('cheer');
  await act(() => useMotionStore.getState().finish(roomId));
  const reply = message('p1', '고마워', { timestamp: NOW + 1000 });
  await view.rerender(<Harness rows={[reply, mine]} />);
  expect(playing()?.sceneId).toBe('thanks');
});

it('빈 방에서 상대의 첫 글이 오면 재생한다', async () => {
  const view = await render(<Harness rows={[]} />);
  await view.rerender(<Harness rows={[message('p1', '고마워', { timestamp: NOW })]} />);
  expect(playing()?.sceneId).toBe('thanks');
});

it('비어 보이다가 늦게 불러온 옛 글은 재생하지 않는다', async () => {
  const view = await render(<Harness rows={[]} />);
  const old = message('old', '고마워', { timestamp: NOW - 10 * 60_000 });
  await view.rerender(<Harness rows={[old]} />);
  expect(playing()).toBeNull();
});

it('stops moving immediately when reduced motion is enabled during playback', async () => {
  const old = message('old', 'ordinary', { timestamp: NOW - 1000 });
  const view = await render(<Harness rows={[old]} />);
  const rows = [message('new', '축하'), old];
  await view.rerender(<Harness rows={rows} />);
  expect(playing()?.reduced).toBe(false);
  mockAccessibility.reduced = true;
  await view.rerender(<Harness rows={rows} />);
  expect(playing()).toBeNull();
});

it.each([
  [{ phase: 'home', say: '잠깐만요' }, true],
  [{ phase: 'home', toast: '완료' }, true],
  [{ phase: 'home', modelOffer: true }, true],
  [{ phase: 'alert' }, true],
  [{ phase: 'say' }, true],
  [{ phase: 'present' }, true],
  [{ phase: 'home', say: null }, false],
  [null, false],
] as const)('respects every visible Lime intervention: %j', (api, expected) => {
  expect(limeBlocksMotion(api)).toBe(expected);
});

it.each([
  ['안녕!', 'wave'],
  ['고민이야', 'think'],
  ['축하해!', 'cheer'],
  ['오늘 힘들었어', 'pat'],
  ['야!!', 'callIn'],
] as const)(
  'readable protected receive %s plays once without a scroll event',
  async (text, sceneId) => {
    const old = message('f'.repeat(32), 'ordinary', { timestamp: NOW - 1000 });
    const callRows =
      sceneId === 'callIn'
        ? [
            message('d'.repeat(32), '야아!', { timestamp: NOW - 100, protectedAuthor: true }),
            message('c'.repeat(32), '야', { timestamp: NOW - 200, protectedAuthor: true }),
          ]
        : [];
    const view = await render(<Harness rows={[...callRows, old]} />);
    expect(useMotionStore.getState().rooms[roomId]?.nearBottom).toBe(true);
    expect(playing()).toBeNull();
    const row = message('0'.repeat(32), text, { timestamp: NOW, protectedAuthor: true });
    const rows = [row, ...callRows, old];
    await view.rerender(<Harness rows={rows} />);
    expect(playing()?.sceneId).toBe(sceneId);
    expect(screen.getByTestId('pull-match')).toHaveTextContent('true');
    expect(screen.getAllByTestId('bubble-motion-word').length).toBe(sceneId === 'callIn' ? 3 : 1);
    await act(() => useMotionStore.getState().finish(roomId));
    await view.rerender(<Harness rows={[{ ...row, status: 'read' }, ...callRows, old]} />);
    expect(playing()).toBeNull();
  },
);

it('a veiled protected receive never plays, including when that same id becomes readable', async () => {
  const old = message('f'.repeat(32), 'ordinary', { timestamp: NOW - 1000 });
  const view = await render(<Harness rows={[old]} />);
  const row = message('0'.repeat(32), '', { protectedAuthor: true, lockedByAuthorId: 'peer' });
  await view.rerender(<Harness rows={[row, old]} />);
  expect(playing()).toBeNull();
  expect(marks()).toEqual({});
  expect(screen.getByTestId('pull-match')).toHaveTextContent('false');
  await view.rerender(
    <Harness rows={[{ ...row, lockedByAuthorId: undefined, bodyText: '안녕!' }, old]} />,
  );
  expect(playing()).toBeNull();
  expect(screen.queryByTestId('bubble-motion-word')).toBeNull();
});

// 단톡(2026-11-10) — 남이 보낸 글이면 그 사람이 상대 캐릭터다(방이 고른 peerId 가 아니라).
it('단톡에서 다른 멤버가 보낸 고마워는 그 멤버 모습으로 THANKS 장면을 재생한다', async () => {
  const old = message('old', '안녕하세요', { timestamp: NOW - 1000 });
  const view = await render(<Harness rows={[old]} />);
  const row = message('g1', '고마워', { senderId: 'yonsoo' });
  await view.rerender(<Harness rows={[row, old]} />);
  expect(playing()?.sceneId).toBe('thanks');
  const json = (v: unknown) => JSON.stringify(v);
  expect(json(playing()?.look.a)).toBe(json(chibiLookFromRecipe(defaultRecipeFor('yonsoo'))));
  expect(json(playing()?.look.a)).not.toBe(json(chibiLookFromRecipe(defaultRecipeFor('peer'))));
});
