import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { AppState, Pressable, StyleSheet, Text, View } from 'react-native';

import { useT } from '@/features/i18n/language-store';
import { dsColor } from '@/theme/design-system';

/** 이 아래가 화면잠금 방인가. 뷰어마다 prop 을 잇지 않아도 되도록 Modal 안까지 컨텍스트로 전한다. */
const ScreenLockEnabledContext = createContext(false);

/**
 * 방 정책 "화면잠금" — 앱을 벗어났다 돌아오면 방 내용을 가린다.
 *
 * ## 무엇을 막는가
 *
 * 앱 전환기(최근 앱 목록)와 "폰을 잠깐 건네준 사이" 다. 방을 열어 둔 채 홈으로 나가면
 * 다음 사람이 그대로 대화를 본다. 돌아왔을 때 한 번 더 확인을 받으면 그 창이 닫힌다.
 *
 * ## 왜 커버인가
 *
 * 언마운트하지 않고 **위에 덮기만** 한다. 스레드를 통째로 내렸다 올리면 스크롤 위치와
 * 입력 중이던 문구가 날아가는데, 그건 잠금이 아니라 손실이다.
 *
 * 기기 생체인증은 쓰지 않는다 — `expo-local-authentication` 의존성이 없고, 이 단계에서
 * 네이티브 모듈을 새로 붙이는 건 빌드 리스크 대비 이득이 적다. 방 비밀번호가 걸려
 * 있으면 그쪽(`RoomPinGate`)이 더 강한 잠금을 이미 담당한다.
 */
export function ScreenLockCover({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  const t = useT();
  const [covered, setCovered] = useState(false);

  useEffect(() => {
    // 꺼져 있으면 구독하지 않는다. 렌더가 `enabled && covered` 로 파생하므로 여기서
    // 상태를 되돌릴 필요가 없다(effect 안 setState 는 렌더를 한 번 더 돌린다).
    if (!enabled) return;
    const sub = AppState.addEventListener('change', (state) => {
      // 활성 상태를 벗어나는 순간 덮는다. 돌아온 뒤에 덮으면 그 사이 한 프레임이
      // 스크린샷/앱 전환기에 남는다.
      if (state !== 'active') setCovered(true);
    });
    return () => sub.remove();
  }, [enabled]);

  return (
    <ScreenLockEnabledContext.Provider value={enabled}>
      <View style={styles.root}>
        {children}
        {enabled && covered ? (
          <Pressable
            style={styles.cover}
            onPress={() => setCovered(false)}
            accessibilityRole="button"
            accessibilityLabel={t('Tap to show the chat again', '탭해서 대화 다시 보기')}
            testID="screen-lock-cover"
          >
            <Text style={styles.lock}>🔒</Text>
            <Text style={styles.title}>{t('Screen Locked', '화면 잠금')}</Text>
            <Text style={styles.hint}>
              {t('Tap to show the chat again.', '탭하면 대화가 다시 보여요.')}
            </Text>
          </Pressable>
        ) : null}
      </View>
    </ScreenLockEnabledContext.Provider>
  );
}

/**
 * 뷰어 Modal 안쪽용 가림막. Modal 은 별도 창이라 스레드의 가림막이 닿지 않아, 보던 사진·문서가
 * 앱 전환기와 복귀 화면에 그대로 남았다. 잠금 방 밖에서는 컨텍스트가 false 라 아무것도 하지 않는다.
 *
 * 뿌리는 배경 없는 `flex: 1` 이라 투명 모달의 배경과 뷰어 레이아웃을 바꾸지 않는다.
 */
export function ViewerScreenLockCover({ children }: { children: ReactNode }) {
  const enabled = useContext(ScreenLockEnabledContext);
  return <ScreenLockCover enabled={enabled}>{children}</ScreenLockCover>;
}

const NO_NATIVE_FULLSCREEN = { fullscreenOptions: { enable: false } };
const KEEP_NATIVE_FULLSCREEN = {};

/**
 * 뷰어의 `VideoView` 에 펼쳐 넣는 props. 네이티브 전체화면은 뷰어 Modal 밖의 별도 화면이라 가림막이
 * 닿지 않고, Android 는 들어가는 것만으로 앱이 background 로 잡혀 돌아오면 뷰어가 가려져 있다.
 * 그래서 잠금 방에서만 끈다.
 */
export function useViewerVideoProps(): { fullscreenOptions?: { enable: boolean } } {
  return useContext(ScreenLockEnabledContext) ? NO_NATIVE_FULLSCREEN : KEEP_NATIVE_FULLSCREEN;
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  cover: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
    backgroundColor: dsColor.neutral.n800,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  lock: { fontSize: 40 },
  title: { color: '#FFFFFF', fontSize: 18, fontWeight: '700' },
  hint: { color: dsColor.neutral.n300, fontSize: 13 },
});
