import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Linking, StyleSheet } from 'react-native';

import { useActiveNotice } from '@/api/hooks/useNotices';
import type { Notice } from '@/api/schemas/notices';
import { useToastStore } from '@/components/toast';
import { useLanguageStore } from '@/features/i18n/language-store';
import { QaBoardCard } from '@/features/qa-board/components/qa-board-card';
import { QA_BOARD_LINKS } from '@/features/qa-board/qa-board-links';

jest.mock('@/api/hooks/useNotices', () => ({ useActiveNotice: jest.fn(() => null) }));

const NOTICE: Notice = {
  id: '점검-1',
  title: '서비스 점검 안내: 긴 제목도 한 줄로 보여요',
  body: '첫 번째 줄\n두 번째 줄\n**서식 없이 그대로** <태그>',
  starts_at: '2026-11-10T12:00:00+09:00',
  ends_at: '2026-11-11T22:00:00+09:00',
};

describe('QA 게시판', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(useActiveNotice).mockReturnValue(null);
  });
  afterEach(() => jest.restoreAllMocks());

  it('의견 보내기는 구글 폼, 운영자 공지는 노션을 연다', async () => {
    const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
    await render(<QaBoardCard />);

    await fireEvent.press(screen.getByTestId('qa-board-feedback'));
    expect(openURL).toHaveBeenLastCalledWith(QA_BOARD_LINKS.feedback);
    expect(QA_BOARD_LINKS.feedback).toContain('docs.google.com/forms');

    await fireEvent.press(screen.getByTestId('qa-board-notice'));
    expect(openURL).toHaveBeenLastCalledWith(QA_BOARD_LINKS.notice);
    expect(QA_BOARD_LINKS.notice).toContain('notion.site');
  });

  it('한 줄 칩 — 설명은 화면에 안 그리고 접근성 라벨로만 읽힌다', async () => {
    await render(<QaBoardCard />);

    expect(screen.getByText('QA feedback')).toBeTruthy();
    expect(screen.getByText('Notices')).toBeTruthy();
    expect(screen.queryByText('Bugs · improvements')).toBeNull();
    expect(screen.queryByText('Update notes')).toBeNull();

    expect(screen.getByTestId('qa-board-feedback').props.accessibilityLabel).toBe(
      'QA feedback — Bugs · improvements',
    );
    expect(screen.getByTestId('qa-board-notice').props.accessibilityLabel).toBe(
      'Notices — Update notes',
    );
  });

  it('한국어 제목은 그대로다 — 영어만 360~412dp 에서 잘리지 않게 줄였다', async () => {
    useLanguageStore.setState({ language: 'ko' });
    await render(<QaBoardCard />);

    expect(screen.getByText('QA 의견 보내기')).toBeTruthy();
    expect(screen.getByText('운영자 공지')).toBeTruthy();
    expect(screen.queryByText('Send QA feedback')).toBeNull();
  });

  it('칩 자체가 44dp 다 — 터치 타깃을 hitSlop 에 기대지 않는다', async () => {
    await render(<QaBoardCard />);

    for (const [testID, title] of [
      ['qa-board-feedback', 'QA feedback'],
      ['qa-board-notice', 'Notices'],
    ] as const) {
      const chip = screen.getByTestId(testID);
      // 부모 경계 밖으로는 hitSlop 이 안 먹어서(위는 목록 밖 헤더, 아래는 row) 없앴다.
      expect(chip.props.hitSlop).toBeUndefined();
      const { paddingVertical } = StyleSheet.flatten(chip.props.style);
      const { lineHeight } = StyleSheet.flatten(screen.getByText(title).props.style);
      expect(Number(paddingVertical) * 2 + Number(lineHeight)).toBe(44);
    }
  });

  it('열지 못하면 토스트로 알린다', async () => {
    jest.spyOn(Linking, 'openURL').mockRejectedValue(new Error('no browser'));
    const show = jest.spyOn(useToastStore.getState(), 'show');
    await render(<QaBoardCard />);
    await fireEvent.press(screen.getByTestId('qa-board-notice'));
    await waitFor(() => expect(show).toHaveBeenCalled());
  });

  it('활성 공지는 제목 한 줄·공지 표시와 상세 시트를 보여 준다', async () => {
    useLanguageStore.setState({ language: 'ko' });
    jest.mocked(useActiveNotice).mockReturnValue(NOTICE);
    const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
    await render(<QaBoardCard />);
    expect(screen.getByText('공지')).toBeTruthy();
    const title = screen.getByText(NOTICE.title);
    expect(title.props.numberOfLines).toBe(1);
    expect(title.props.ellipsizeMode).toBe('tail');
    expect(screen.getByTestId('qa-board-notice').props.accessibilityRole).toBe('button');
    expect(screen.queryByTestId('notice-sheet')).toBeNull();

    await fireEvent.press(screen.getByTestId('qa-board-notice'));
    expect(openURL).not.toHaveBeenCalled();
    expect(screen.getByTestId('notice-sheet')).toBeTruthy();
    expect(screen.getByTestId('notice-scroll')).toBeTruthy();
    expect(screen.getByTestId('notice-body').props.children).toBe(NOTICE.body);
    expect(screen.getByTestId('notice-body').props.numberOfLines).toBeUndefined();
    expect(screen.getAllByText(NOTICE.title)).toHaveLength(2);
    const range = screen.getByTestId('notice-date-range').props.children.join('');
    // "표시 기간" 같은 머리말과 시간대(GMT+9) 없이 날짜만 보인다(2026-11-10 사용자 지시).
    expect(range).not.toContain('표시 기간');
    expect(range).not.toContain('GMT');
    expect(range).toMatch(/^\d{1,2}월 \d{1,2}일 (오전|오후) \d{1,2}:\d{2} ~ /);
    expect(range.split(' ~ ')).toHaveLength(2);

    await fireEvent.press(screen.getByTestId('notice-notion'));
    expect(openURL).toHaveBeenCalledWith(QA_BOARD_LINKS.notice);
    await fireEvent.press(screen.getByTestId('notice-close'));
    await waitFor(() => expect(screen.queryByTestId('notice-sheet')).toBeNull());
  });

  it('종료 없는 공지와 영어 대체 문구를 보여 준다', async () => {
    jest.mocked(useActiveNotice).mockReturnValue({ ...NOTICE, ends_at: null });
    await render(<QaBoardCard />);
    expect(screen.getByText('Notice')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('qa-board-notice'));
    const range = screen.getByTestId('notice-date-range').props.children.join('');
    expect(range).toContain('Until removed');
    expect(screen.getByText('Notion notices')).toBeTruthy();
  });

  it('공지 만료·삭제 후 시트를 닫고 기존 노션 타일로 돌아간다', async () => {
    jest.mocked(useActiveNotice).mockReturnValue(NOTICE);
    const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
    const { rerender } = await render(<QaBoardCard />);
    await fireEvent.press(screen.getByTestId('qa-board-notice'));
    expect(screen.getByTestId('notice-sheet')).toBeTruthy();
    jest.mocked(useActiveNotice).mockReturnValue(null);
    await rerender(<QaBoardCard />);
    expect(screen.queryByTestId('notice-sheet')).toBeNull();
    expect(screen.queryByText(NOTICE.title)).toBeNull();
    expect(screen.queryByText('Notice')).toBeNull();
    expect(screen.getByText('Notices')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('qa-board-notice'));
    expect(openURL).toHaveBeenCalledWith(QA_BOARD_LINKS.notice);

    jest.mocked(useActiveNotice).mockReturnValue(NOTICE);
    await rerender(<QaBoardCard />);
    expect(screen.queryByTestId('notice-sheet')).toBeNull();
  });
});
