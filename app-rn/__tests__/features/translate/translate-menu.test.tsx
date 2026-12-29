import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { useLanguageStore } from '@/features/i18n/language-store';
import { TranslateMenu } from '@/features/translate/translate-menu';

jest.mock('../../../modules/binu-translate', () => ({
  TRANSLATE_LANGS: ['ko', 'en', 'ja', 'zh', 'ar'],
}));

async function renderMenu(props: Partial<Parameters<typeof TranslateMenu>[0]> = {}) {
  const onToggle = jest.fn();
  const onChooseLang = jest.fn();
  const view = await render(
    <TranslateMenu
      visible
      target={null}
      lang="en"
      preparing={false}
      onToggle={onToggle}
      onChooseLang={onChooseLang}
      onClose={jest.fn()}
      {...props}
    />,
  );
  return { view, onToggle, onChooseLang };
}

beforeEach(() => useLanguageStore.setState({ language: 'ko' }));

describe('TranslateMenu', () => {
  it('토글 + 언어 다섯 가지 — 꺼져 있으면 토글은 꺼짐, 원문 보기 상태', async () => {
    await renderMenu();
    for (const lang of ['ko', 'en', 'ja', 'zh', 'ar']) {
      expect(screen.getByTestId(`chat-translate-${lang}`)).toBeTruthy();
    }
    expect(screen.getByTestId('chat-translate-toggle').props.accessibilityState.checked).toBe(
      false,
    );
    expect(screen.getByTestId('chat-translate-state').props.children).toBe('꺼짐 · 원문 보기');
  });

  it('켜져 있으면 토글이 켜지고 보는 언어를 알려 준다', async () => {
    await renderMenu({ target: 'ja', lang: 'ja' });
    expect(screen.getByTestId('chat-translate-toggle').props.accessibilityState.checked).toBe(true);
    expect(screen.getByTestId('chat-translate-state').props.children).toBe('켜짐 · 일본어');
  });

  it('언어팩을 받는 중이면 토글 대신 도는 표시', async () => {
    await renderMenu({ preparing: true });
    expect(screen.queryByTestId('chat-translate-toggle')).toBeNull();
    expect(screen.getByTestId('chat-translate-preparing')).toBeTruthy();
  });
  it('토글을 누르면 켜기/끄기, 언어 줄을 누르면 그 언어를 고른다', async () => {
    const { onToggle, onChooseLang } = await renderMenu();
    fireEvent.press(screen.getByTestId('chat-translate-toggle'));
    expect(onToggle).toHaveBeenCalledWith(true);
    fireEvent.press(screen.getByTestId('chat-translate-zh'));
    // 시트 줄 동작은 시트가 닫힌 뒤에 돈다(`useSheetActionLaunch`, 늦어도 700ms).
    await waitFor(() => expect(onChooseLang).toHaveBeenCalledWith('zh'), { timeout: 1500 });
  });
});
