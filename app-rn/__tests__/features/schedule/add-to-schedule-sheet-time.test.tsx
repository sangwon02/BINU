import { fireEvent, render } from '@testing-library/react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';

import { nextRoundHour } from '@/features/assistant/companion/lime-card-host';
import type { FoundAppointment } from '@/features/schedule/appointment-parser';
import {
  AddToScheduleSheet,
  minuteShift,
} from '@/features/schedule/components/add-to-schedule-sheet';

/**
 * 일정 시트의 시각 — 분 ◀ ▶ 가 눈금(10분)에 맞아 정각에 닿는지, 날짜를 짐작한 제안이면 날짜 확인을 알리는지
 * (사용자 제보 2026-11-15: ‘3시에 보실?’ 제안 시트가 3:25 로 열리고 3:00 을 고를 수 없었다).
 */

jest.mock('@/components/use-sheet-entrance', () => ({
  useSheetMotion: () => ({
    scrimStyle: {},
    sheetStyle: {},
    onSheetLayout: () => {},
    animateOut: () => {},
  }),
}));

jest.mock('@/features/schedule/schedule-store', () => ({
  useScheduleStore: (select: (s: { add: () => Promise<void> }) => unknown) =>
    select({ add: () => Promise.resolve() }),
}));

function appointment(
  hour: number,
  minute: number,
  extra: Partial<FoundAppointment> = {},
): FoundAppointment {
  const next = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);
  return {
    when: {
      year: next.getFullYear(),
      month: next.getMonth() + 1,
      day: next.getDate(),
      hour,
      minute,
    },
    hasExplicitDate: true,
    meridiemGuessed: false,
    matched: '',
    spans: [],
    ...extra,
  };
}

async function renderSheet(a: FoundAppointment) {
  return await render(
    <SafeAreaInsetsContext.Provider value={{ top: 0, right: 0, bottom: 0, left: 0 }}>
      <AddToScheduleSheet
        appointment={a}
        peerName="민재"
        conversationId="peer-minjae"
        onClose={jest.fn()}
      />
    </SafeAreaInsetsContext.Provider>,
  );
}

describe('minuteShift — 분 ◀ ▶ 는 10분 눈금에 맞춘다', () => {
  it('눈금 위에서는 10분씩', () => {
    expect(minuteShift(0, 1)).toBe(10);
    expect(minuteShift(0, -1)).toBe(-10);
    expect(minuteShift(30, 1)).toBe(10);
  });
  it('눈금 밖(3:25)이면 ▶ 3:30 · ◀ 3:20 — 그다음부터 정각에 닿는다', () => {
    expect(minuteShift(25, 1)).toBe(5);
    expect(minuteShift(25, -1)).toBe(-5);
    expect(minuteShift(5, -1)).toBe(-5);
    expect(minuteShift(59, 1)).toBe(1);
  });
});

describe('시트 — 분을 옮겨 정각을 고른다', () => {
  it('15:25 에서 ◀ 두 번이면 15:10, ◀ ▶ 로 15:00 에 닿는다', async () => {
    const screen = await renderSheet(appointment(15, 25));
    await fireEvent.press(screen.getByTestId('schedule-sheet-date'));
    const earlier = () => screen.getByLabelText(/^(Min earlier|분 앞으로)$/);
    const later = () => screen.getByLabelText(/^(Min later|분 뒤로)$/);
    await fireEvent.press(earlier());
    expect(screen.queryByText(/3:20/)).not.toBeNull();
    await fireEvent.press(earlier());
    expect(screen.queryByText(/3:10/)).not.toBeNull();
    await fireEvent.press(earlier());
    expect(screen.queryByText(/PM 3:00|3:00 PM/)).not.toBeNull();
    await fireEvent.press(later());
    expect(screen.queryByText(/3:10/)).not.toBeNull();
  });
});

describe('시트 — 날짜를 짐작한 제안은 날짜 확인을 알린다', () => {
  it('날짜 없이 시각만 읽은 제안(3시) — 날짜와 AM/PM 을 확인하라고 한다', async () => {
    const screen = await renderSheet(
      appointment(15, 0, { hasExplicitDate: false, meridiemGuessed: true }),
    );
    expect(
      screen.queryByText('날짜와 AM/PM 을 확인해 주세요') ??
        screen.queryByText('Check the date and AM/PM'),
    ).not.toBeNull();
  });
  it('날짜가 분명하면 AM/PM 만', async () => {
    const screen = await renderSheet(
      appointment(15, 0, { hasExplicitDate: true, meridiemGuessed: true }),
    );
    expect(
      screen.queryByText('AM/PM 을 확인해 주세요') ?? screen.queryByText('Check AM/PM'),
    ).not.toBeNull();
    expect(screen.queryByText('날짜와 AM/PM 을 확인해 주세요')).toBeNull();
  });
});

describe('nextRoundHour — 아무 시각도 못 읽은 제안의 처음 값', () => {
  const at = (h: number, m: number) => new Date(2026, 10, 15, h, m, 0, 0).getTime();
  it('30분 넘게 남은 다음 정각', () => {
    expect(nextRoundHour(at(14, 25))).toBe(at(15, 0));
    expect(nextRoundHour(at(14, 30))).toBe(at(15, 0));
    expect(nextRoundHour(at(14, 40))).toBe(at(16, 0));
    expect(nextRoundHour(at(23, 50))).toBe(new Date(2026, 10, 16, 1, 0, 0, 0).getTime());
  });
});
