/**
 * `useKeyboardFieldScroll` — 자판이 입력칸을 가리지 않게 하는 공용 훅(두 브랜치를 합친 판).
 *
 * 이 앱은 자판이 올라와도 창이 줄지 않는다(iOS 는 원래, 안드로이드는 edge-to-edge 라
 * `adjustResize` 가 먹지 않는다 — `useKeyboardLift` 주석). 그래서 훅이 영역을 줄이고 포커스된
 * 칸을 끌어올린다.
 *
 * 고정하는 것:
 *   - 자판이 뜨면 여백이 "자판 − 하단 안전영역" 이고, 칸 묶음 바닥(+24)이 영역 안에 오게 스크롤한다.
 *   - 입력 직후 누를 버튼(`actionLayout`)까지 올리되 칸 윗변은 넘기지 않는다.
 *   - 화면 단위 안내(`alsoReveal`)는 높이가 있을 때만 함께 올린다 — 높이 0 이면 없는 것으로 친다
 *     (안내가 없는데 번호 칸을 누를 때마다 제목이 밀려 올라가던 리뷰 지적).
 *   - 자판이 내려가면 훅이 한 스크롤을 되돌린다(iOS Fabric 은 영역이 커져도 위치를 자르지 않아
 *     아래가 빈 채 제목이 잘려 있었다). 내용이 영역에 들어가면 맨 위(0), 긴 화면이면 닫힌 영역으로
 *     다시 계산한 자리까지만. 훅이 스크롤하지 않았으면 건드리지 않는다.
 *   - 자판이 떠 있는 동안 사용자가 직접 끌었으면 그 자리로 되돌리지 않되, 닫힌 영역의 내용 범위
 *     (내용 높이 − 닫힌 영역)를 넘는 만큼만 당긴다 — 짧은 화면은 맨 위(0)가 유일한 자리라 안 당기면
 *     iOS 에서 제목이 잘린 채 남았다(리뷰 S3-3). 멈춘 자리(끌기 끝 · 관성 끝)를 모르고 끌기 시작
 *     자리만 알면 짧은 화면에서만 당긴다. 내용 높이를 모르면(이벤트 없이 불리면) 예전처럼 둔다.
 *   - 휴대폰 인증 화면: 확인 중 인증번호 칸이 잠기며 생긴 blur(안드로이드)는 포커스를 놓지 않는다.
 */

import { act, fireEvent, render, renderHook } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import { Dimensions, Keyboard, ScrollView } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';

import {
  useKeyboardFieldScroll,
  type KeyboardFieldScrollOptions,
} from '@/features/auth/components/use-keyboard-field-scroll';
import {
  VerifyPhoneView,
  type VerifyPhoneViewProps,
} from '@/features/auth/components/verify-phone-view';

const SAFE_BOTTOM = 34;
const KEYBOARD = 336;
/** 자판 336 − 하단 안전영역 34. 루트가 SafeAreaView(bottom) 라 안전영역은 이미 비워져 있다. */
const LIFT = KEYBOARD - SAFE_BOTTOM;

type Handler = (event?: unknown) => void;

/** 등록된 키보드 리스너를 잡아 두고 직접 발화시킨다(use-composer-bottom-inset 테스트와 같은 방식). */
function captureKeyboardListeners() {
  const handlers: Record<string, Handler> = {};
  jest.spyOn(Keyboard, 'addListener').mockImplementation(((event: string, cb: Handler) => {
    handlers[event] = cb;
    return { remove: jest.fn() };
  }) as unknown as typeof Keyboard.addListener);
  return {
    show: () =>
      act(async () =>
        (handlers.keyboardWillShow ?? handlers.keyboardDidShow)?.({
          endCoordinates: { screenY: Dimensions.get('screen').height - KEYBOARD, height: KEYBOARD },
        }),
      ),
    hide: () => act(async () => (handlers.keyboardWillHide ?? handlers.keyboardDidHide)?.()),
  };
}

function Insets({ children }: { children: ReactNode }) {
  return (
    <SafeAreaInsetsContext.Provider value={{ top: 47, right: 0, bottom: SAFE_BOTTOM, left: 0 }}>
      {children}
    </SafeAreaInsetsContext.Provider>
  );
}

const ev = (y: number, height: number) =>
  ({ nativeEvent: { layout: { x: 0, y, width: 312, height } } }) as never;

/** 스크롤 이벤트(끌기 시작 · 끝 · 관성 끝) — 위치와 그때의 내용 높이가 실린다. */
const scrollEv = (y: number, contentHeight: number) =>
  ({
    nativeEvent: {
      contentOffset: { x: 0, y },
      contentSize: { width: 312, height: contentHeight },
      layoutMeasurement: { width: 312, height: 300 },
    },
  }) as never;

afterEach(() => jest.restoreAllMocks());

type Key = 'a' | 'b' | 'notice';

async function mountHook(options?: KeyboardFieldScrollOptions<Key>) {
  const fakeScroll = { scrollTo: jest.fn() };
  const ref = { current: fakeScroll as unknown as ScrollView };
  const hook = await renderHook(() => useKeyboardFieldScroll<Key>(ref, options), {
    wrapper: Insets,
  });
  // 렌더마다 새 객체라 늘 마지막 결과로 부른다.
  const api = () => hook.result.current;
  return { ...hook, api, scrollTo: fakeScroll.scrollTo };
}

describe('useKeyboardFieldScroll · 끌어올리기', () => {
  it('자판이 닫혀 있으면 여백 0 · 스크롤 없음', async () => {
    const hook = await mountHook();
    await act(async () => {
      hook.api().onViewportLayout(ev(0, 200));
      hook.api().fieldLayout('a')(ev(300, 80));
      hook.api().fieldFocus('a')();
    });
    expect(hook.api().bottomPadding).toBe(0);
    expect(hook.scrollTo).not.toHaveBeenCalled();
  });

  it('칸 바닥(+24)이 영역 밖이면 그만큼만 스크롤한다', async () => {
    const keyboard = captureKeyboardListeners();
    const hook = await mountHook();
    await act(async () => {
      hook.api().fieldLayout('a')(ev(300, 80));
      hook.api().fieldFocus('a')();
    });
    await keyboard.show();
    expect(hook.api().bottomPadding).toBe(LIFT);
    await act(async () => hook.api().onViewportLayout(ev(0, 300)));
    expect(hook.scrollTo).toHaveBeenLastCalledWith({ y: 380 + 24 - 300, animated: true });
  });

  it('입력 직후 누를 버튼(actionLayout)을 등록하면 버튼 바닥까지 올린다', async () => {
    const keyboard = captureKeyboardListeners();
    const hook = await mountHook();
    await act(async () => {
      hook.api().fieldLayout('a')(ev(300, 80));
      hook.api().actionLayout('a')(ev(420, 56));
      hook.api().fieldFocus('a')();
    });
    await keyboard.show();
    await act(async () => hook.api().onViewportLayout(ev(0, 300)));
    expect(hook.scrollTo).toHaveBeenLastCalledWith({ y: 476 + 24 - 300, animated: true });
  });

  it('버튼은 포커스된 칸 것만 본다 — 다른 칸의 버튼으로는 올리지 않는다', async () => {
    const keyboard = captureKeyboardListeners();
    const hook = await mountHook();
    await act(async () => {
      hook.api().fieldLayout('a')(ev(300, 80));
      hook.api().actionLayout('b')(ev(420, 56));
      hook.api().fieldFocus('a')();
    });
    await keyboard.show();
    await act(async () => hook.api().onViewportLayout(ev(0, 300)));
    expect(hook.scrollTo).toHaveBeenLastCalledWith({ y: 380 + 24 - 300, animated: true });
  });

  it('버튼이 멀어도 칸 윗변은 넘기지 않는다 — 좁은 영역에선 칸이 우선', async () => {
    const keyboard = captureKeyboardListeners();
    const hook = await mountHook();
    await act(async () => {
      hook.api().fieldLayout('a')(ev(300, 80));
      hook.api().actionLayout('a')(ev(900, 56));
      hook.api().fieldFocus('a')();
    });
    await keyboard.show();
    await act(async () => hook.api().onViewportLayout(ev(0, 200)));
    expect(hook.scrollTo).toHaveBeenLastCalledWith({ y: 300, animated: true });
  });

  it('alsoReveal — 높이가 있는 안내는 어느 칸에 있든 그 바닥까지 함께 올린다', async () => {
    const keyboard = captureKeyboardListeners();
    const hook = await mountHook({ alsoReveal: 'notice' });
    await act(async () => {
      hook.api().fieldLayout('a')(ev(222, 154)); // 222 ~ 376
      hook.api().fieldLayout('notice')(ev(486, 33)); // 486 ~ 519
      hook.api().fieldFocus('a')();
    });
    await keyboard.show();
    await act(async () => hook.api().onViewportLayout(ev(0, 400)));
    expect(hook.scrollTo).toHaveBeenLastCalledWith({ y: 519 + 24 - 400, animated: true });
  });

  it('alsoReveal — 높이 0 인 안내(안내 없음)는 없는 것으로 친다: 칸이 들어오면 스크롤하지 않는다', async () => {
    // 리뷰 실측(S22): 번호 묶음 222~376, 인증번호 묶음 398~482, 빈 안내 자리 482(높이 0), 영역 418.
    // 빈 안내를 셈에 넣으면 482 + 24 − 418 = 88 만큼 올라가 제목이 반쯤 밀려났다.
    const keyboard = captureKeyboardListeners();
    const hook = await mountHook({ alsoReveal: 'notice' });
    await act(async () => {
      hook.api().fieldLayout('a')(ev(222, 154));
      hook.api().fieldLayout('b')(ev(398, 84));
      hook.api().fieldLayout('notice')(ev(482, 0));
      hook.api().fieldFocus('a')();
    });
    await keyboard.show();
    await act(async () => hook.api().onViewportLayout(ev(0, 418)));
    expect(hook.scrollTo).not.toHaveBeenCalled();
  });

  it('alsoReveal — 안내가 사라져 높이 0 으로 다시 재지면 지난 안내 자리까지 올리지 않는다', async () => {
    const keyboard = captureKeyboardListeners();
    const hook = await mountHook({ alsoReveal: 'notice' });
    await act(async () => {
      hook.api().fieldLayout('a')(ev(222, 154));
      hook.api().fieldLayout('notice')(ev(486, 33));
      hook.api().fieldFocus('a')();
    });
    await keyboard.show();
    await act(async () => hook.api().onViewportLayout(ev(0, 400)));
    expect(hook.scrollTo).toHaveBeenCalledTimes(1);

    await act(async () => hook.api().fieldLayout('notice')(ev(486, 0)));
    // 안내 없이 번호 묶음(376 + 24)만 보면 영역 400 에 이미 들어온다 — 더 부르지 않는다.
    expect(hook.scrollTo).toHaveBeenCalledTimes(1);
  });
});

describe('useKeyboardFieldScroll · 자판이 내려가면 되돌리기', () => {
  it('내용이 닫힌 영역에 들어가면 맨 위(0)로 되돌린다 — 빈 곳을 눌러 blur 와 함께 닫혀도', async () => {
    const keyboard = captureKeyboardListeners();
    const hook = await mountHook();
    await act(async () => {
      hook.api().onViewportLayout(ev(0, 600)); // 자판이 닫힌 영역
      hook.api().fieldLayout('a')(ev(300, 80));
      hook.api().fieldFocus('a')();
    });
    await keyboard.show();
    await act(async () => hook.api().onViewportLayout(ev(0, 300)));
    expect(hook.scrollTo).toHaveBeenLastCalledWith({ y: 104, animated: true });

    await act(async () => hook.api().fieldBlur());
    await keyboard.hide();
    expect(hook.api().bottomPadding).toBe(0);
    expect(hook.scrollTo).toHaveBeenLastCalledWith({ y: 0, animated: true });
    expect(hook.scrollTo).toHaveBeenCalledTimes(2);

    // 한 번만 되돌린다 — 닫힌 뒤 영역 · 칸이 다시 재져도 더 부르지 않는다.
    await act(async () => {
      hook.api().onViewportLayout(ev(0, 600));
      hook.api().fieldLayout('a')(ev(300, 100));
    });
    expect(hook.scrollTo).toHaveBeenCalledTimes(2);
  });

  it('긴 화면은 맨 위로 튀지 않는다 — 닫힌 영역으로 다시 계산한 자리(칸이 바닥 근처에 남는 자리)까지만', async () => {
    const keyboard = captureKeyboardListeners();
    const hook = await mountHook();
    await act(async () => {
      hook.api().onViewportLayout(ev(0, 500));
      hook.api().fieldLayout('a')(ev(700, 80)); // 700 ~ 780
      hook.api().fieldFocus('a')();
    });
    await keyboard.show();
    await act(async () => hook.api().onViewportLayout(ev(0, 300)));
    expect(hook.scrollTo).toHaveBeenLastCalledWith({ y: 780 + 24 - 300, animated: true });

    await keyboard.hide();
    expect(hook.scrollTo).toHaveBeenLastCalledWith({ y: 780 + 24 - 500, animated: true });
  });

  it('닫힌 영역을 아직 모르면(자판이 뜬 채 열린 화면) 맨 위로 되돌린다', async () => {
    const keyboard = captureKeyboardListeners();
    const hook = await mountHook();
    await keyboard.show();
    await act(async () => {
      hook.api().onViewportLayout(ev(0, 300)); // 자판이 떠 있을 때만 재짐
      hook.api().fieldLayout('a')(ev(300, 80));
      hook.api().fieldFocus('a')();
    });
    expect(hook.scrollTo).toHaveBeenLastCalledWith({ y: 104, animated: true });

    await keyboard.hide();
    expect(hook.scrollTo).toHaveBeenLastCalledWith({ y: 0, animated: true });
  });

  it('훅이 스크롤하지 않았으면 건드리지 않는다', async () => {
    const keyboard = captureKeyboardListeners();
    const hook = await mountHook();
    await act(async () => {
      hook.api().onViewportLayout(ev(0, 600));
      hook.api().fieldLayout('a')(ev(32, 84));
      hook.api().fieldFocus('a')();
    });
    await keyboard.show();
    await act(async () => hook.api().onViewportLayout(ev(0, 300)));
    await keyboard.hide();
    expect(hook.scrollTo).not.toHaveBeenCalled();
  });

  it('자판이 떠 있는 동안 사용자가 직접 끌었으면 되돌리지 않는다 — 옮겨 놓은 자리를 빼앗지 않는다(이벤트 없이 불리면 내용 높이를 몰라 그대로 둔다)', async () => {
    const keyboard = captureKeyboardListeners();
    const hook = await mountHook();
    await act(async () => {
      hook.api().onViewportLayout(ev(0, 600));
      hook.api().fieldLayout('a')(ev(300, 80));
      hook.api().fieldFocus('a')();
    });
    await keyboard.show();
    await act(async () => hook.api().onViewportLayout(ev(0, 300)));
    expect(hook.scrollTo).toHaveBeenCalledTimes(1);

    await act(async () => hook.api().onScrollBeginDrag());
    await keyboard.hide();
    expect(hook.scrollTo).toHaveBeenCalledTimes(1);
  });

  it('끈 뒤에 훅이 다시 올렸으면(다른 칸으로 포커스) 그 스크롤은 되돌린다', async () => {
    const keyboard = captureKeyboardListeners();
    const hook = await mountHook();
    await act(async () => {
      hook.api().onViewportLayout(ev(0, 600));
      hook.api().fieldLayout('a')(ev(300, 80));
      hook.api().fieldLayout('b')(ev(400, 80));
      hook.api().fieldFocus('a')();
    });
    await keyboard.show();
    await act(async () => hook.api().onViewportLayout(ev(0, 300)));
    await act(async () => hook.api().onScrollBeginDrag());
    await act(async () => hook.api().fieldFocus('b')());
    expect(hook.scrollTo).toHaveBeenLastCalledWith({ y: 480 + 24 - 300, animated: true });

    await keyboard.hide();
    expect(hook.scrollTo).toHaveBeenLastCalledWith({ y: 0, animated: true });
  });
});

describe('useKeyboardFieldScroll · 끈 뒤 자판이 내려가면 내용 범위로 자르기', () => {
  /** 닫힌 영역 600 · 칸 300~380 · 자판이 뜬 영역 300 → 훅이 104 로 올린 상태까지. */
  async function shortScreenRaised() {
    const keyboard = captureKeyboardListeners();
    const hook = await mountHook();
    await act(async () => {
      hook.api().onViewportLayout(ev(0, 600));
      hook.api().fieldLayout('a')(ev(300, 80));
      hook.api().fieldFocus('a')();
    });
    await keyboard.show();
    await act(async () => hook.api().onViewportLayout(ev(0, 300)));
    expect(hook.scrollTo).toHaveBeenLastCalledWith({ y: 104, animated: true });
    return { hook, keyboard };
  }

  /** 닫힌 영역 500 · 칸 700~780 · 자판이 뜬 영역 300 → 훅이 504 로 올린 상태까지. */
  async function longScreenRaised() {
    const keyboard = captureKeyboardListeners();
    const hook = await mountHook();
    await act(async () => {
      hook.api().onViewportLayout(ev(0, 500));
      hook.api().fieldLayout('a')(ev(700, 80));
      hook.api().fieldFocus('a')();
    });
    await keyboard.show();
    await act(async () => hook.api().onViewportLayout(ev(0, 300)));
    expect(hook.scrollTo).toHaveBeenLastCalledWith({ y: 504, animated: true });
    // 영역이 다시 재지기 전(500)에 한 번 더 올린 호출까지 센다 — 이 뒤로 더 부르는지만 본다.
    return { hook, keyboard, raisedCalls: hook.scrollTo.mock.calls.length };
  }

  it('짧은 화면 — 끈 자리(160)는 닫힌 영역에서 범위 밖이라 맨 위(0)로 당긴다', async () => {
    // 내용 520 < 닫힌 영역 600 — 닫히면 0 만 올바른 자리다. 안 당기면 iOS 는 제목이 잘린 채 남는다.
    const { hook, keyboard } = await shortScreenRaised();
    await act(async () => {
      hook.api().onScrollBeginDrag(scrollEv(104, 520));
      hook.api().onScrollEndDrag(scrollEv(160, 520));
    });
    await keyboard.hide();
    expect(hook.scrollTo).toHaveBeenCalledTimes(2);
    expect(hook.scrollTo).toHaveBeenLastCalledWith({ y: 0, animated: true });
  });

  it('긴 화면 — 끈 자리가 범위 안이면 그대로 둔다(닫힌 영역으로 계산한 자리로도 돌아가지 않는다)', async () => {
    // 내용 1200 − 닫힌 영역 500 = 700 까지 올바르다. 끈 자리 420 은 그 안이다.
    const { hook, keyboard, raisedCalls } = await longScreenRaised();
    await act(async () => {
      hook.api().onScrollBeginDrag(scrollEv(504, 1200));
      hook.api().onScrollEndDrag(scrollEv(420, 1200));
    });
    await keyboard.hide();
    expect(hook.scrollTo).toHaveBeenCalledTimes(raisedCalls);
  });

  it('긴 화면 — 끈 자리가 범위를 넘으면 범위 끝까지만 당긴다', async () => {
    // 내용 900 − 닫힌 영역 500 = 400. 끈 자리 580 은 넘는다 → 400.
    const { hook, keyboard } = await longScreenRaised();
    await act(async () => {
      hook.api().onScrollBeginDrag(scrollEv(504, 900));
      hook.api().onScrollEndDrag(scrollEv(580, 900));
    });
    await keyboard.hide();
    expect(hook.scrollTo).toHaveBeenLastCalledWith({ y: 400, animated: true });
  });

  it('관성 끝 자리가 끌기 끝 자리보다 나중이다 — 손을 뗀 뒤 미끄러진 자리로 판단한다', async () => {
    const { hook, keyboard } = await longScreenRaised();
    await act(async () => {
      hook.api().onScrollBeginDrag(scrollEv(504, 900));
      hook.api().onScrollEndDrag(scrollEv(380, 900)); // 손을 뗀 자리는 범위 안
      hook.api().onMomentumScrollEnd(scrollEv(590, 900)); // 미끄러져 범위 밖에서 멈췄다
    });
    await keyboard.hide();
    expect(hook.scrollTo).toHaveBeenLastCalledWith({ y: 400, animated: true });
  });

  it('끌기 끝 · 관성 끝을 안 물린 화면 — 짧은 화면(맨 위만 올바른 자리)이면 맨 위로 당긴다', async () => {
    const { hook, keyboard } = await shortScreenRaised();
    await act(async () => hook.api().onScrollBeginDrag(scrollEv(104, 520)));
    await keyboard.hide();
    expect(hook.scrollTo).toHaveBeenLastCalledWith({ y: 0, animated: true });
  });

  it('끌기 끝 · 관성 끝을 안 물린 화면 — 긴 화면이면 어디서 멈췄는지 몰라 그대로 둔다', async () => {
    const { hook, keyboard, raisedCalls } = await longScreenRaised();
    await act(async () => hook.api().onScrollBeginDrag(scrollEv(504, 900)));
    await keyboard.hide();
    expect(hook.scrollTo).toHaveBeenCalledTimes(raisedCalls);
  });

  it('onContentSizeChange 가 알려 준 내용 높이가 끌기 이벤트의 높이보다 나중이다', async () => {
    // 끌 때 내용 900(범위 끝 300 · 끈 자리 300 은 안) → 그 뒤 내용이 560 으로 줄어 범위 끝 0.
    const { hook, keyboard } = await shortScreenRaised();
    await act(async () => {
      hook.api().onScrollBeginDrag(scrollEv(104, 900));
      hook.api().onScrollEndDrag(scrollEv(300, 900));
      hook.api().onContentSizeChange(312, 560);
    });
    await keyboard.hide();
    expect(hook.scrollTo).toHaveBeenLastCalledWith({ y: 0, animated: true });
  });

  it('닫힌 영역을 아직 모르면(자판이 뜬 채 열린 화면) 자판이 내려가 영역이 다시 재질 때 당긴다', async () => {
    const keyboard = captureKeyboardListeners();
    const hook = await mountHook();
    await keyboard.show();
    await act(async () => {
      hook.api().onViewportLayout(ev(0, 300)); // 자판이 떠 있을 때만 재짐
      hook.api().fieldLayout('a')(ev(300, 80));
      hook.api().fieldFocus('a')();
    });
    await act(async () => {
      hook.api().onScrollBeginDrag(scrollEv(104, 520));
      hook.api().onScrollEndDrag(scrollEv(150, 520));
    });
    await keyboard.hide();
    expect(hook.scrollTo).toHaveBeenCalledTimes(1);

    await act(async () => hook.api().onViewportLayout(ev(0, 600)));
    expect(hook.scrollTo).toHaveBeenCalledTimes(2);
    expect(hook.scrollTo).toHaveBeenLastCalledWith({ y: 0, animated: true });

    // 한 번만 — 다시 재져도 더 부르지 않는다.
    await act(async () => hook.api().onViewportLayout(ev(0, 600)));
    expect(hook.scrollTo).toHaveBeenCalledTimes(2);
  });

  it('자판이 닫혀 있을 때 끈 것은 셈에 넣지 않는다 — 그 뒤 자판을 여닫아도 건드리지 않는다', async () => {
    const keyboard = captureKeyboardListeners();
    const hook = await mountHook();
    await act(async () => {
      hook.api().onViewportLayout(ev(0, 600));
      hook.api().fieldLayout('a')(ev(32, 84));
      hook.api().onScrollBeginDrag(scrollEv(0, 520));
      hook.api().onScrollEndDrag(scrollEv(40, 520));
      hook.api().fieldFocus('a')();
    });
    await keyboard.show();
    await act(async () => hook.api().onViewportLayout(ev(0, 300)));
    await keyboard.hide();
    expect(hook.scrollTo).not.toHaveBeenCalled();
  });
});

describe('VerifyPhoneView · 확인 중 blur', () => {
  const props: VerifyPhoneViewProps = {
    phone: '01012345678',
    country: 'KR',
    code: '12345',
    codeRequested: true,
    phoneVerified: false,
    isRequestingCode: false,
    isVerifyingCode: false,
    phoneErrorMessage: null,
    codeErrorMessage: null,
    onPhoneChange: jest.fn(),
    onCountryChange: jest.fn(),
    onCodeChange: jest.fn(),
    onSendCode: jest.fn(),
    onResendCode: jest.fn(),
    onVerifyCode: jest.fn(),
    onPrevious: jest.fn(),
  };

  type Rendered = Awaited<ReturnType<typeof render>>;

  async function layout(view: Rendered, testID: string, y: number, height: number) {
    await fireEvent(view.getByTestId(testID), 'layout', ev(y, height));
  }

  let scrollTo: jest.SpyInstance;
  beforeEach(() => {
    // ScrollView 목의 scrollTo 는 공유 jest.fn 일 수 있다 — 앞 테스트의 호출 기록을 비운다.
    scrollTo = jest.spyOn(ScrollView.prototype, 'scrollTo').mockImplementation(() => undefined);
    scrollTo.mockClear();
  });

  /** 인증번호 칸에 포커스 + 자판 + 줄어든 영역(400)까지. 묶음 398~482 → 482 + 24 − 400 = 106. */
  async function focusCodeWithKeyboard() {
    const keyboard = captureKeyboardListeners();
    const view = await render(
      <Insets>
        <VerifyPhoneView {...props} />
      </Insets>,
    );
    await layout(view, 'verify-phone-scroll', 0, 712);
    await layout(view, 'verify-phone-code-block', 398, 84);
    await fireEvent(view.getByTestId('verify-phone-code'), 'focus');
    await keyboard.show();
    await layout(view, 'verify-phone-scroll', 0, 400);
    expect(scrollTo).toHaveBeenLastCalledWith({ y: 106, animated: true });
    return { view, keyboard };
  }

  it('확인 중 칸이 잠기며 생긴 blur(안드로이드)는 포커스를 놓지 않는다 — 묶음이 바뀌어도(오류 등) 자판 위에 보이게 계속 올린다', async () => {
    const { view } = await focusCodeWithKeyboard();
    try {
      await view.rerender(
        <Insets>
          <VerifyPhoneView {...props} code="123456" isVerifyingCode />
        </Insets>,
      );
      const codeInput = view.getByTestId('verify-phone-code');
      expect(codeInput.props.editable).toBe(false);
      // 안드로이드: 포커스된 EditText 가 잠기면 clearFocus → blur. 자판은 남는다.
      // (RNTL fireEvent 는 잠긴 TextInput 의 이벤트를 막아서, 네이티브가 보내는 blur 를 직접 부른다.)
      await act(async () => codeInput.props.onBlur?.({ nativeEvent: { target: 1 } }));
      // 확인 중에 묶음 높이가 바뀌어도 새 바닥까지 올린다 — 포커스를 놓지 않았다.
      // ('확인 중…' 은 이제 묶음 밖 '확인' 버튼 글자로 보인다.)
      await layout(view, 'verify-phone-code-block', 398, 118);
      expect(scrollTo).toHaveBeenLastCalledWith({ y: 398 + 118 + 24 - 400, animated: true });

      // 틀렸다는 결과(두 줄 오류)로 묶음이 다시 커져도 따라간다.
      await view.rerender(
        <Insets>
          <VerifyPhoneView
            {...props}
            code="123456"
            codeErrorMessage="Verification code has expired. Please request a new one."
          />
        </Insets>,
      );
      await layout(view, 'verify-phone-code-block', 398, 130);
      expect(scrollTo).toHaveBeenLastCalledWith({ y: 398 + 130 + 24 - 400, animated: true });
    } finally {
      await view.unmount();
    }
  });

  it('확인 중이 아닐 때 blur 는 그대로 포커스를 놓는다 — 그 뒤 묶음이 커져도 따라 올리지 않는다', async () => {
    const { view } = await focusCodeWithKeyboard();
    try {
      await fireEvent(view.getByTestId('verify-phone-code'), 'blur');
      const calls = scrollTo.mock.calls.length;
      await layout(view, 'verify-phone-code-block', 398, 130);
      expect(scrollTo).toHaveBeenCalledTimes(calls);
    } finally {
      await view.unmount();
    }
  });

  it('자판이 내려가면 맨 위로 되돌린다 — 닫힌 화면은 영역에 다 들어간다', async () => {
    const { view, keyboard } = await focusCodeWithKeyboard();
    try {
      await keyboard.hide();
      expect(scrollTo).toHaveBeenLastCalledWith({ y: 0, animated: true });
    } finally {
      await view.unmount();
    }
  });

  it('자판이 떠 있는 동안 직접 끌었으면 되돌리지 않는다 — 스크롤 영역이 끌기를 훅에 알린다', async () => {
    const { view, keyboard } = await focusCodeWithKeyboard();
    try {
      await fireEvent(view.getByTestId('verify-phone-scroll'), 'scrollBeginDrag');
      const calls = scrollTo.mock.calls.length;
      await keyboard.hide();
      expect(scrollTo).toHaveBeenCalledTimes(calls);
    } finally {
      await view.unmount();
    }
  });

  it('끈 뒤 자판이 내려가면 맨 위로 당긴다 — 스크롤 영역이 끌기 끝 · 관성 끝 · 내용 높이를 훅에 알린다', async () => {
    // 닫힌 영역 712 에 내용(자판이 뜬 동안 620)이 다 들어간다 — 끈 자리가 어디든 닫히면 0 이다.
    const { view, keyboard } = await focusCodeWithKeyboard();
    try {
      const scroll = view.getByTestId('verify-phone-scroll');
      await fireEvent(scroll, 'contentSizeChange', 312, 620);
      await fireEvent(scroll, 'scrollBeginDrag', scrollEv(106, 620));
      await fireEvent(scroll, 'scrollEndDrag', scrollEv(150, 620));
      await fireEvent(scroll, 'momentumScrollEnd', scrollEv(170, 620));
      const calls = scrollTo.mock.calls.length;
      await keyboard.hide();
      expect(scrollTo).toHaveBeenCalledTimes(calls + 1);
      expect(scrollTo).toHaveBeenLastCalledWith({ y: 0, animated: true });
    } finally {
      await view.unmount();
    }
  });
});
