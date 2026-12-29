/**
 * 설정 › 보안 파일(11/13 목업 01–03) — 아직 없음 · 가져옴 · 가져오지 못함. 문구는 목업 그대로이고, 사용자에게 보이는
 * 글에 "카드" 가 없다. 파일은 너그럽게 읽는다(막는 것은 종류 · 크기 · 글자 깨짐 · 규칙 없음뿐).
 */
import { fireEvent, render, waitFor, within } from '@testing-library/react-native';
import { readAsStringAsync } from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import React from 'react';
import { createMMKV } from 'react-native-mmkv';

import { useToastStore } from '@/components/toast';
import {
  embeddingModelAvailable,
  embeddingModelSpec,
  modelSpec,
  modelSupports,
} from '@/features/assistant/engine/model-registry';
import { useLanguageStore } from '@/features/i18n/language-store';
import { policyEmbeddingService } from '@/features/policy/embedding/embedding-service';
import { __resetPolicyStorageForTests, readPolicyJson } from '@/features/policy/policy-storage';
import { usePolicyStore } from '@/features/policy/policy-store';
import { PolicySettingsScreen } from '@/features/policy/settings/policy-settings-screen';
import { useAuthStore } from '@/store/auth-store';

// jest.mock 은 babel-jest 가 import 위로 끌어올린다 — 팩토리 안의 mock 접두 변수는 호출 시점에 읽힌다.
const mockSecureStore = new Map<string, string>();
const mockGetDocumentAsync = jest.fn();
/** 기본 판정 모델 대신 쓸 항목(합성 레지스트리) — null 이면 진짜 기본. */
let mockDefaultModelId: string | null = null;

jest.mock('@/features/assistant/engine/model-registry', () => {
  const actual = jest.requireActual<typeof import('@/features/assistant/engine/model-registry')>(
    '@/features/assistant/engine/model-registry',
  );
  return {
    ...actual,
    modelSpec: (id?: string) =>
      actual.modelSpec(id ?? mockDefaultModelId ?? actual.DEFAULT_MODEL_ID),
  };
});

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), replace: jest.fn() }),
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn() },
}));

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async (key: string) => mockSecureStore.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => {
    mockSecureStore.set(key, value);
  }),
  deleteItemAsync: jest.fn(async (key: string) => {
    mockSecureStore.delete(key);
  }),
}));

jest.mock('expo-document-picker', () => ({
  getDocumentAsync: (opts?: unknown) => mockGetDocumentAsync(opts),
}));

jest.mock('expo-file-system/legacy', () => ({
  cacheDirectory: 'file:///cache/',
  EncodingType: { Base64: 'base64', UTF8: 'utf8' },
  readAsStringAsync: jest.fn(),
  writeAsStringAsync: jest.fn(async () => undefined),
  deleteAsync: jest.fn(async () => undefined),
}));

jest.mock('expo-sharing', () => ({
  isAvailableAsync: jest.fn(async () => true),
  shareAsync: jest.fn(async () => undefined),
}));

jest.setTimeout(30_000);

const mockRead = jest.mocked(readAsStringAsync);
const mockShare = jest.mocked(Sharing.shareAsync);

const NO_RULE_FILE = '# 우리 팀\n## 고객 정보\n고객 명단을 회사 밖으로 보내지 않는다\n';
const GUIDE = "항목마다 '규칙:' 한 줄만 있으면 가져올 수 있어요. 나머지는 비어 있어도 괜찮아요.";

type View = Awaited<ReturnType<typeof render>>;

async function renderScreen(): Promise<View> {
  const view = await render(<PolicySettingsScreen />);
  await waitFor(() => expect(usePolicyStore.getState().hydrated).toBe(true));
  return view;
}

function pickFile(name: string, text: string): void {
  mockGetDocumentAsync.mockResolvedValue({
    canceled: false,
    assets: [{ name, size: 100, uri: `file:///cache/DocumentPicker/${name}` }],
  });
  mockRead.mockResolvedValue(text);
}

/** 화면에 그려진 글 전부 — 사용자에게 보이는 "카드" 를 찾는다. */
function screenText(view: View): string {
  return JSON.stringify(view.toJSON());
}

beforeEach(() => {
  jest.clearAllMocks();
  mockDefaultModelId = null;
  mockSecureStore.clear();
  createMMKV({ id: 'binu.policy' }).clearAll();
  usePolicyStore.getState().reset();
  __resetPolicyStorageForTests();
  useAuthStore.setState({ username: 'alice' });
  useLanguageStore.setState({ language: 'ko' });
  useToastStore.setState({ current: null });
});

describe('01 아직 없음', () => {
  it('목업 문구 그대로 — 짧은 안내 · 예시 선택 · 직접 고쳐서 올리기 · 맨 아래 한 줄', async () => {
    const view = await renderScreen();
    try {
      expect(view.getByTestId('settings-policy-screen')).toBeTruthy();
      const intro = view.getByTestId('policy-intro');
      expect(within(intro).getByText('아직 올린 파일이 없어요')).toBeTruthy();
      expect(
        within(intro).getByText('보안 수칙을 올려 두면, 채팅에서 어길 때 진동으로 알려 드려요.'),
      ).toBeTruthy();
      expect(
        within(intro).getByText('주민등록번호 · 인증번호는 파일이 없어도 알려 드려요.'),
      ).toBeTruthy();
      // 빈 안내에는 아이콘이 없다.
      expect(within(intro).queryByTestId(/^(policy-glyph|ui-icon)-/)).toBeNull();

      expect(view.getByText('예시 선택')).toBeTruthy();
      const examples = view.getByTestId('policy-examples');
      expect(within(examples).getByText('공무원')).toBeTruthy();
      expect(within(examples).getByText('회사원')).toBeTruthy();
      expect(within(examples).getByText('변호사')).toBeTruthy();
      expect(
        within(examples).getByText('직군별로 지켜야 하는 일반적인 프로토콜이 적힌 파일이에요.'),
      ).toBeTruthy();
      // 개수는 보이지 않는다.
      expect(examples).not.toHaveTextContent(/[0-9]/);

      expect(view.getByText('직접 고쳐서 올리기')).toBeTruthy();
      expect(view.getByTestId('policy-share-example')).toHaveTextContent(
        /예시 파일 받기.*예시를 받아 내 업무에 맞게 고쳐요/,
      );
      expect(view.getByTestId('policy-upload')).toHaveTextContent(
        /파일 올리기.*\.md · \.txt 파일, 200KB 이하/,
      );
      expect(view.getByTestId('policy-footnote')).toHaveTextContent(
        'AI를 켠 1:1 방에서만 검사해요. 파일 내용은 휴대폰 밖으로 나가지 않아요.',
      );
      expect(view.queryByTestId('policy-remove')).toBeNull();
      expect(screenText(view)).not.toContain('카드');
    } finally {
      await view.unmount();
    }
  });

  it('합성 레지스트리 — 기본 판정 모델이 pol 을 배웠으면(pol1) 검색 모델 줄이 보인다(받기 전, 132MB)', async () => {
    // 검색 모델 파일 정보는 진짜다. 판정 모델만 pol 을 배운 pol1 로 둔다 — 앱 기본(ep3)은 아직 pol 을 배우지 않았다.
    mockDefaultModelId = 'student-pol1-q35-0.8b-q8_0';
    expect(embeddingModelAvailable(embeddingModelSpec())).toBe(true);
    expect(modelSupports(modelSpec(), 'pol')).toBe(true);
    expect(policyEmbeddingService.isAvailable()).toBe(true);
    const view = await renderScreen();
    try {
      const row = view.getByTestId('policy-embedding-model');
      expect(row).toHaveTextContent(/보안 파일 검색 모델/);
      await waitFor(() =>
        expect(view.getByTestId('policy-embedding-model')).toHaveTextContent(/132MB/),
      );
      expect(screenText(view)).not.toContain('카드');
    } finally {
      await view.unmount();
    }
  });

  it('지금 레지스트리 — 앱 기본 판정 모델(ep3)은 pol 을 배우지 않아 검색 모델 줄이 없다(쓸 곳 없는 132MB 를 받지 않게)', async () => {
    expect(modelSpec().id).toBe('student-ep3-q35-0.8b-s1-q8_0');
    expect(modelSupports(modelSpec(), 'pol')).toBe(false);
    const view = await renderScreen();
    try {
      expect(view.queryByTestId('policy-embedding-model')).toBeNull();
      expect(policyEmbeddingService.isAvailable()).toBe(false);
    } finally {
      await view.unmount();
    }
  });

  it('예시 파일 받기 → 직군을 고르면 공유 창을 연다(새 양식 글)', async () => {
    const view = await renderScreen();
    try {
      await fireEvent.press(view.getByTestId('policy-share-example'));
      await fireEvent.press(view.getByTestId('policy-share-lawyer'));
      // iOS 는 시트가 닫힌 뒤에 실행한다(useSheetActionLaunch 안전망 700ms).
      await waitFor(() => expect(mockShare).toHaveBeenCalledTimes(1), { timeout: 3000 });
      expect(mockShare.mock.calls[0]?.[0]).toBe('file:///cache/binu-security-file-lawyer.md');
      expect(usePolicyStore.getState().policy).toBeNull();
    } finally {
      await view.unmount();
    }
  });
});

describe('02 가져옴', () => {
  it('예시 선택(변호사) → 요약 · 항목 목록 · 기본 항목 한 줄 · 다시 올리기 · 지우기', async () => {
    const view = await renderScreen();
    try {
      await fireEvent.press(view.getByTestId('policy-preset-lawyer'));
      await waitFor(() => expect(view.getByTestId('policy-summary')).toBeTruthy());
      const summary = view.getByTestId('policy-summary');
      expect(within(summary).getAllByText('변호사 예시')).toHaveLength(2);
      expect(within(summary).getByText('원본 파일은 가져온 뒤 지웠어요')).toBeTruthy();
      expect(within(summary).getByText('사용 중')).toBeTruthy();
      for (const [k, v] of [
        ['이름', '변호사 예시'],
        ['직군', '변호사'],
        ['항목', '7개'],
        ['바로 경고', '0개'],
        ['AI 확인', '1개 (사건번호 형식)'],
      ]) {
        expect(within(summary).getByText(k)).toBeTruthy();
        expect(within(summary).getAllByText(v).length).toBeGreaterThan(0);
      }
      expect(within(summary).getByText('가져온 날짜')).toBeTruthy();
      expect(summary).toHaveTextContent(/[0-9]{4}년 [0-9]{1,2}월 [0-9]{1,2}일/);

      expect(view.getByText('항목 7개')).toBeTruthy();
      const list = view.getByTestId('policy-card-list');
      expect(within(list).getByText('의뢰인 신원·수임 사실')).toBeTruthy();
      expect(within(list).getByText('가사 사건 내용')).toBeTruthy();
      expect(within(list).getByText('BINU 기본 항목 3개는 늘 함께 켜져 있어요')).toBeTruthy();

      expect(view.getByTestId('policy-upload')).toHaveTextContent('다시 올리기');
      expect(view.getByTestId('policy-remove')).toHaveTextContent('지우기');
      expect(view.queryByTestId('policy-skipped')).toBeNull();
      expect(useToastStore.getState().current).toBe('보안 파일을 가져왔어요');
      expect(screenText(view)).not.toContain('카드');
    } finally {
      await view.unmount();
    }
  });

  it('이름 줄이 없고 뺀 곳이 있는 파일 — 파일 이름으로 가져오고 "N곳은 빼고 가져왔어요" 를 펼친다', async () => {
    pickFile(
      '우리팀 수칙.md',
      [
        '## 코드명',
        '규칙: 코드명을 말하지 않는다',
        '## 메모',
        '그냥 적어 둔 말',
        '## 바로 경고',
        '- 용어: 블루문 계획',
        '- 용어: 극비',
        '- 형식: 뒤쪽 = (?<=a)b',
        '',
      ].join('\n'),
    );
    const view = await renderScreen();
    try {
      await fireEvent.press(view.getByTestId('policy-upload'));
      await waitFor(() => expect(view.getByTestId('policy-summary')).toBeTruthy());
      const summary = view.getByTestId('policy-summary');
      expect(within(summary).getAllByText('우리팀 수칙')).toHaveLength(2);
      expect(within(summary).getByText('기타')).toBeTruthy();
      // 항목 1개 · 바로 경고 1개(블루문 계획).
      expect(within(summary).getAllByText('1개')).toHaveLength(2);

      const skipped = view.getByTestId('policy-skipped');
      expect(skipped).toHaveTextContent('3곳은 빼고 가져왔어요');
      expect(view.queryByTestId('policy-skipped-list')).toBeNull();
      await fireEvent.press(view.getByTestId('policy-skipped-toggle'));
      const list = view.getByTestId('policy-skipped-list');
      expect(within(list).getByText("3번째 줄 · '규칙:' 줄이 없어요")).toBeTruthy();
      expect(
        within(list).getByText('7번째 줄 · 너무 짧아서 아무 대화에나 걸릴 단어예요'),
      ).toBeTruthy();
      expect(within(list).getByText('8번째 줄 · 쓸 수 없는 형식이에요')).toBeTruthy();
      // 뺀 곳에는 원문 글이 없다.
      expect(skipped).not.toHaveTextContent(/극비|뒤쪽/);
      expect(view.queryByTestId('policy-errors')).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it('뺀 곳이 많으면 앞 5줄 + "외 N곳"', async () => {
    const shorts = Array.from({ length: 8 }, (_, i) => `- 용어: 짧${i}`);
    pickFile('many.md', ['## 가', '규칙: ㄱ', '## 바로 경고', ...shorts].join('\n'));
    const view = await renderScreen();
    try {
      await fireEvent.press(view.getByTestId('policy-upload'));
      await waitFor(() =>
        expect(view.getByTestId('policy-skipped')).toHaveTextContent('8곳은 빼고 가져왔어요'),
      );
      await fireEvent.press(view.getByTestId('policy-skipped-toggle'));
      const list = view.getByTestId('policy-skipped-list');
      expect(within(list).getAllByText(/번째 줄/)).toHaveLength(5);
      expect(within(list).getByText('외 3곳')).toBeTruthy();
    } finally {
      await view.unmount();
    }
  });

  it('이미 파일이 있으면 다시 올리기 전에 묻는다', async () => {
    const view = await renderScreen();
    try {
      await fireEvent.press(view.getByTestId('policy-preset-office-worker'));
      await waitFor(() => expect(usePolicyStore.getState().policy?.job).toBe('회사원'));

      pickFile('mine.md', '이름: 내 파일\n\n## 코드명\n규칙: 말하지 않는다\n');
      await fireEvent.press(view.getByTestId('policy-upload'));
      await waitFor(() =>
        expect(view.getByTestId('policy-replace-dialog')).toHaveTextContent(
          /지금 보안 파일을 바꿀까요\?/,
        ),
      );
      expect(usePolicyStore.getState().policy?.job).toBe('회사원');

      await fireEvent.press(view.getByTestId('policy-replace-confirm'));
      await waitFor(() => expect(usePolicyStore.getState().policy?.name).toBe('내 파일'));
      expect(view.getByText('항목 1개')).toBeTruthy();
    } finally {
      await view.unmount();
    }
  });

  it('지우기 → 확인하면 아직 없음으로 돌아간다', async () => {
    const view = await renderScreen();
    try {
      await fireEvent.press(view.getByTestId('policy-preset-lawyer'));
      await waitFor(() => expect(view.getByTestId('policy-remove')).toBeTruthy());

      await fireEvent.press(view.getByTestId('policy-remove'));
      expect(view.getByTestId('policy-remove-dialog')).toHaveTextContent(
        /지우면 BINU 기본 항목만 켜져요\./,
      );
      await fireEvent.press(view.getByTestId('policy-remove-confirm'));

      await waitFor(() =>
        expect(view.getByTestId('policy-intro')).toHaveTextContent(/아직 올린 파일이 없어요/),
      );
      expect(view.queryByTestId('policy-remove')).toBeNull();
      expect(await readPolicyJson('alice')).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it('가져온 뒤에도 예시 파일을 받을 수 있다(고쳐 올리려고)', async () => {
    const view = await renderScreen();
    try {
      await fireEvent.press(view.getByTestId('policy-preset-public-servant'));
      await waitFor(() => expect(view.getByTestId('policy-summary')).toBeTruthy());
      await fireEvent.press(view.getByTestId('policy-share-example'));
      await fireEvent.press(view.getByTestId('policy-share-public-servant'));
      await waitFor(() => expect(mockShare).toHaveBeenCalledTimes(1), { timeout: 3000 });
    } finally {
      await view.unmount();
    }
  });
});

describe('03 가져오지 못함', () => {
  it("규칙 줄이 없으면 이유 하나 + '규칙:' 안내, 아무것도 가져오지 않는다", async () => {
    pickFile('보안파일_우리팀.md', NO_RULE_FILE);
    const view = await renderScreen();
    try {
      await fireEvent.press(view.getByTestId('policy-upload'));
      await waitFor(() => expect(view.getByTestId('policy-errors')).toBeTruthy());
      const card = view.getByTestId('policy-errors');
      expect(within(card).getByText('가져오지 못했어요')).toBeTruthy();
      expect(within(card).getByText('보안파일_우리팀.md')).toBeTruthy();
      expect(within(card).getByText('지킬 내용이 적힌 줄이 없어요.')).toBeTruthy();
      expect(within(card).getByText(GUIDE)).toBeTruthy();
      expect(view.getByTestId('policy-upload')).toHaveTextContent('다시 올리기');
      expect(view.getByTestId('policy-share-example')).toHaveTextContent('예시 파일 받기');
      const now = view.getByTestId('policy-now');
      expect(within(now).getByText('지금은 올린 파일이 없어요')).toBeTruthy();
      expect(within(now).getByText('주민등록번호 · 인증번호만 알려 드려요.')).toBeTruthy();
      expect(view.getByTestId('policy-footnote')).toBeTruthy();
      expect(usePolicyStore.getState().policy).toBeNull();
      expect(await readPolicyJson('alice')).toBeNull();
      expect(screenText(view)).not.toContain('카드');
    } finally {
      await view.unmount();
    }
  });

  it('쓰던 파일이 있으면 그대로 쓰고, 화면이 그렇다고 알린다', async () => {
    const view = await renderScreen();
    try {
      await fireEvent.press(view.getByTestId('policy-preset-lawyer'));
      await waitFor(() => expect(usePolicyStore.getState().policy?.job).toBe('변호사'));
      const before = usePolicyStore.getState().policy;

      pickFile('bad.md', NO_RULE_FILE);
      await fireEvent.press(view.getByTestId('policy-upload'));
      await waitFor(() => expect(view.getByTestId('policy-errors')).toBeTruthy());
      expect(view.queryByTestId('policy-replace-dialog')).toBeNull();
      const now = view.getByTestId('policy-now');
      expect(within(now).getByText('전에 올린 파일을 그대로 써요')).toBeTruthy();
      expect(within(now).getByText('변호사 예시 · 항목 7개')).toBeTruthy();
      expect(usePolicyStore.getState().policy).toBe(before);
    } finally {
      await view.unmount();
    }
  });

  it('.md · .txt 가 아니면 그 이유만(규칙 안내 없이) — 읽지도 않는다', async () => {
    pickFile('policy.pdf', 'x');
    const view = await renderScreen();
    try {
      await fireEvent.press(view.getByTestId('policy-upload'));
      await waitFor(() => expect(view.getByText('.md · .txt 파일만 올릴 수 있어요.')).toBeTruthy());
      expect(view.getByText('policy.pdf')).toBeTruthy();
      expect(view.queryByText(GUIDE)).toBeNull();
      expect(mockRead).not.toHaveBeenCalled();
    } finally {
      await view.unmount();
    }
  });

  it('다시 올려서 맞으면 가져옴으로 바뀐다', async () => {
    pickFile('bad.txt', NO_RULE_FILE);
    const view = await renderScreen();
    try {
      await fireEvent.press(view.getByTestId('policy-upload'));
      await waitFor(() => expect(view.getByTestId('policy-errors')).toBeTruthy());

      pickFile('mine.md', '## 코드명\n규칙: 말하지 않는다\n\n## 바로 경고\n- 용어: 블루문 계획\n');
      await fireEvent.press(view.getByTestId('policy-upload'));
      await waitFor(() => expect(view.getByTestId('policy-summary')).toBeTruthy());
      expect(within(view.getByTestId('policy-summary')).getAllByText('mine')).toHaveLength(2);
      expect(view.queryByTestId('policy-errors')).toBeNull();
    } finally {
      await view.unmount();
    }
  });
});

describe('영어', () => {
  it('영어로도 그린다(형식 이름은 파일 글 그대로)', async () => {
    useLanguageStore.setState({ language: 'en' });
    const view = await renderScreen();
    try {
      expect(view.getByText('No file uploaded yet')).toBeTruthy();
      expect(view.getByText('Pick an example')).toBeTruthy();
      await fireEvent.press(view.getByTestId('policy-preset-lawyer'));
      await waitFor(() => expect(view.getByText('7 items')).toBeTruthy());
      expect(view.getByText('1 (사건번호 format)')).toBeTruthy();
    } finally {
      await view.unmount();
    }
  });
});
