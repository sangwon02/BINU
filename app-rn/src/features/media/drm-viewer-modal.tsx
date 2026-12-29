import { File } from 'expo-file-system';
import { allowScreenCaptureAsync, preventScreenCaptureAsync } from 'expo-screen-capture';
import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import {
  ActivityIndicator,
  AppState,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';

import { isSameLoginSession } from '@/api/jwt-claims';
import { toBase64 } from '@/crypto/encoding';
import type { SecretDrmContext } from '@/crypto/secret-drm-file';
import { ViewerScreenLockCover } from '@/features/chats/components/screen-lock-cover';
import { translate, useT } from '@/features/i18n/language-store';
import { useAuthStore } from '@/store/auth-store';
import { fontFamily } from '@/theme';
import { redesignColors, redesignRadius, redesignSurfaces } from '@/theme/redesign';
import { dsColor } from '@/theme/design-system';
import { useSafeInsets } from '@/theme/use-safe-insets';

import { albumPageStep } from './album-paging';
import { ViewerHeader } from './components/viewer-header';
import { closeDrmViewer, openDrmViewer, renderDrmPage, type DrmViewer } from './drm-client';
import { DRM_MAX_BYTES } from './drm-policy';
import {
  beginDrmPageSession,
  displayDrmPage,
  DrmNativePage,
  endDrmPageSession,
} from './drm-native-page';
import { assertSecretDrmAccess, openSecretDrmBytes } from './secret-drm-access';

const CAPTURE_TAG = 'drm-native-viewer';
let nextCaptureId = 0;
/** iOS 에서 onDismiss 가 끝내 오지 않을 때의 상한. slide 애니메이션(약 0.3초)보다 넉넉하게 잡는다. */
const DISMISS_FALLBACK_MS = 700;

export interface DrmViewerModalProps {
  localUri: string | null;
  error?: string | undefined;
  onClose(): void;
  onRetry?(): void;
  secret?: { context: SecretDrmContext; messageId: Uint8Array };
  /**
   * 사진으로 볼 때의 제목. 주면 일반방 사진 뷰어와 **같은 상단 줄**(제목 · ✕)로 그리고
   * 아래 [닫기] 줄은 없앤다. 문서(PDF · Office)는 넘기지 않는다 — 페이지 넘김과 아래
   * [닫기] 가 그대로다.
   */
  title?: string;
  subtitle?: string;
  /**
   * 여러 장 묶음을 한 뷰어에서 넘겨 볼 때(비밀방 사진 묶음). 부모가 지금 장의
   * `localUri`·`secret` 을 바꿔 넣으면 모달은 그대로 두고 안쪽 내용만 새로 연다 —
   * 모달을 갈아끼우면 닫은 뒤 검은 화면이 남는다(아래 `DrmViewerModal` 주석).
   * 버튼 없이 옆으로 밀어서만 넘긴다(일반방 묶음 뷰어와 같은 규칙 · `albumPageStep`).
   */
  nav?: DrmViewerNav;
}

export interface DrmViewerNav {
  /** 지금 보는 장(0부터). */
  index: number;
  count: number;
  onPrev(): void;
  onNext(): void;
}

/**
 * <Modal> 은 뷰어가 떠 있는 동안 하나만 둔다. 파일이 준비되면(localUri: null → 경로) 안쪽
 * 내용만 key 로 새로 만든다.
 *
 * 예전에는 내용 컴포넌트가 각자 <Modal> 을 가져서, 다운로드가 끝나는 순간 "받는 중" 모달을
 * 내리고 새 모달을 띄우는 교체가 일어났다(비밀방은 열 때마다 받으므로 매번). 전체 화면 모달
 * 두 개가 맞바뀌면 닫기를 누른 뒤 검은 화면만 남는다. 그 순간 캡처 차단도 꺼졌다 켜졌다.
 *
 * 캡처 차단은 모달을 띄우기 **전에** 켠다. Android 의 RN 모달은 별도 Dialog 창이라, 창을 만드는
 * 순간 Activity 창에 FLAG_SECURE 가 있어야 그걸 복사해 간다(ReactModalHostView.showOrUpdate).
 * 그 전까지는 아무것도 그리지 않으므로 "보호가 켜지기 전에는 파일을 열지 않는다"도 그대로다.
 *
 * 닫을 때는 모달을 먼저 내리고, 다 내려간 뒤에 부모에게 알린다(iOS 는 onDismiss). 화면이
 * 사라지는 도중에 언마운트하지 않기 위해서다. 캡처 차단 해제는 언마운트 때 한 번만 한다.
 */
export function DrmViewerModal(props: DrmViewerModalProps) {
  const { onClose } = props;
  const [captureTag] = useState(() => `${CAPTURE_TAG}-${++nextCaptureId}`);
  // 'pending' = 캡처 차단을 켜는 중, 'on' = 켜짐, 그 밖의 문자열 = 켜지 못한 이유
  const [guard, setGuard] = useState<string>('pending');
  const [visible, setVisible] = useState(true);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  const dismissTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const finish = useCallback(() => {
    if (dismissTimer.current) clearTimeout(dismissTimer.current);
    dismissTimer.current = null;
    onCloseRef.current();
  }, []);
  const hide = useCallback(() => {
    setVisible(false);
    // Android 는 언마운트 때 Dialog 를 바로 dismiss 하고 onDismiss 도 없다 — 곧바로 알린다.
    if (Platform.OS !== 'ios') {
      finish();
      return;
    }
    dismissTimer.current ??= setTimeout(finish, DISMISS_FALLBACK_MS);
  }, [finish]);
  // 안쪽 내용이 자기 닫기(서버 뷰어·페이지 키 정리 포함)를 여기에 등록한다. 등록 전에는 숨기기만.
  const closeRef = useRef<() => void>(hide);
  // ⚠️ 모달 안에서는 `<SafeAreaView>` 를 쓰지 않는다 — RN `Modal` 은 별도 창이라 네이티브
  // SafeAreaView 가 인셋을 0 으로 재고, 그래서 닫기 버튼이 상태바 밑으로 들어가 가려졌다.
  // 컨텍스트 인셋은 앱 창 기준이라 정확하므로 패딩으로 직접 얹는다(`media-preview-viewer` 와
  // 같은 방식). 아래쪽은 페이지 넘김 버튼이 내비게이션 바에 가리지 않게 한다.
  const insets = useSafeInsets();

  useEffect(() => {
    let active = true;
    // 미루지 않고 바로 부른다. expo-screen-capture 는 호출 즉시 태그를 등록하므로, 곧바로
    // 언마운트돼도 아래 해제가 그 태그를 찾는다(미루면 해제가 먼저 돌고 차단만 남는다).
    let request: Promise<void>;
    try {
      request = Promise.resolve(preventScreenCaptureAsync(captureTag));
    } catch (caught) {
      request = Promise.reject(caught);
    }
    request.then(
      () => {
        if (active) setGuard('on');
      },
      (caught: unknown) => {
        if (active)
          setGuard(
            caught instanceof Error
              ? caught.message
              : translate('Couldn’t turn on screen protection.', '화면 보호를 켤 수 없습니다.'),
          );
      },
    );
    return () => {
      active = false;
      if (dismissTimer.current) clearTimeout(dismissTimer.current);
      void allowScreenCaptureAsync(captureTag).catch(() => {});
    };
  }, [captureTag]);

  if (guard === 'pending') return null;
  return (
    <Modal
      testID="drm-viewer-modal"
      visible={visible}
      animationType="slide"
      onRequestClose={() => closeRef.current()}
      onDismiss={finish}
    >
      {/* 가림막은 인셋 패딩 바깥에 둔다 — 안쪽이면 상태바 영역이 가려지지 않는다. */}
      <ViewerScreenLockCover>
        <View
          style={[
            styles.root,
            {
              paddingTop: insets.top,
              paddingBottom: insets.bottom,
              paddingLeft: insets.left,
              paddingRight: insets.right,
            },
          ]}
        >
          {guard === 'on' ? (
            <DrmViewerContent
              key={props.localUri ?? 'pending'}
              {...props}
              onHide={hide}
              closeRef={closeRef}
            />
          ) : (
            <>
              {props.title !== undefined ? (
                <ViewerHeader
                  title={props.title}
                  {...(props.subtitle !== undefined && { subtitle: props.subtitle })}
                  onClose={() => closeRef.current()}
                  testID="drm-viewer"
                />
              ) : null}
              <View style={styles.loading}>
                <Text style={styles.text}>{guard}</Text>
              </View>
              {props.title === undefined ? (
                <ViewerCloseBar onClose={() => closeRef.current()} />
              ) : null}
            </>
          )}
        </View>
      </ViewerScreenLockCover>
    </Modal>
  );
}

/**
 * 닫기 — 화면 **하단 중앙**의 버튼. 페이지를 넘기는 엄지 자리에서 바로 닿고, 상태바와
 * 겹칠 일이 없다. 모양은 앱의 보조 버튼(설정의 "모듈 연결 해제")과 같다: 어두운 면 ·
 * 둥근 모서리 · 흰 글씨. 불러오는 중 · 오류 · 열람 중 어느 상태에서도 같은 자리에 있다.
 */
function ViewerCloseBar({ onClose }: { onClose(): void }) {
  const t = useT();
  return (
    <View style={styles.closeBar} testID="drm-viewer-close-bar">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t('Close viewer', '뷰어 닫기')}
        testID="drm-viewer-close"
        hitSlop={8}
        onPress={onClose}
        style={({ pressed }) => [styles.closeButton, pressed && styles.closeButtonPressed]}
      >
        <Text style={styles.closeLabel}>{t('Close', '닫기')}</Text>
      </Pressable>
    </View>
  );
}

interface DrmViewerContentProps extends DrmViewerModalProps {
  onHide(): void;
  closeRef: MutableRefObject<() => void>;
}

function DrmViewerContent({
  localUri,
  error,
  onRetry,
  secret,
  title,
  subtitle,
  nav,
  onHide,
  closeRef,
}: DrmViewerContentProps) {
  const t = useT();
  const [viewer, setViewer] = useState<DrmViewer | null>(null);
  const [page, setPage] = useState(1);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const session = useRef<string | null>(null);
  const loadPage = useRef<(next: number) => Promise<void>>(async () => {});
  const onHideRef = useRef(onHide);
  useEffect(() => {
    onHideRef.current = onHide;
  }, [onHide]);

  useEffect(() => {
    let closed = false;
    let launched: DrmViewer | null = null;
    let pending: AbortController | null = null;
    let requestNumber = 0;
    const token = useAuthStore.getState().token;
    const close = () => {
      if (!closed) {
        closed = true;
        pending?.abort();
        setViewer(null);
        if (session.current) {
          void endDrmPageSession(session.current).catch(() => {});
          session.current = null;
        }
        if (launched && token) {
          void closeDrmViewer(launched.viewer_id, token).catch(() => {});
          launched = null;
        }
      }
      // 정리는 한 번만, 닫기 요청은 매번 — 한 번 눌린 뒤 버튼이 죽지 않게.
      onHideRef.current();
    };
    closeRef.current = close;
    const background = AppState.addEventListener('change', (state) => {
      if (state !== 'active') close();
    });
    // 로그아웃 · 계정 전환이면 닫는다. 같은 로그인의 토큰 갱신(2026-10-27)은 문자열만 바뀌므로
    // 닫지 않는다 — 뷰어가 쥔 옛 토큰은 아직 유효하다.
    const unsubscribe = useAuthStore.subscribe((state) => {
      if (!isSameLoginSession(state.token, token)) close();
    });

    async function withPackage<T>(operation: (bytes: Uint8Array) => Promise<T>): Promise<T> {
      let bytes: Uint8Array | undefined;
      let unwrapped: Uint8Array | undefined;
      try {
        if (
          closed ||
          !localUri ||
          !token ||
          !isSameLoginSession(useAuthStore.getState().token, token)
        )
          throw new Error(
            translate('Your sign-in session changed.', '로그인 세션이 변경되었습니다.'),
          );
        const file = new File(localUri);
        if (!file.exists || file.size > DRM_MAX_BYTES * 2 + 16384)
          throw new Error(
            translate('Couldn’t verify the protected file.', '보호 파일을 확인할 수 없습니다.'),
          );
        bytes = await file.bytes();
        if (closed) throw new Error(translate('The viewer was closed.', '뷰어가 닫혔습니다.'));
        if (secret) unwrapped = openSecretDrmBytes(secret.context, secret.messageId, bytes);
        return await operation(unwrapped ?? bytes);
      } finally {
        bytes?.fill(0);
        unwrapped?.fill(0);
      }
    }

    loadPage.current = async (next) => {
      if (!launched || !session.current || !token || closed) return;
      const current = ++requestNumber;
      pending?.abort();
      const controller = new AbortController();
      pending = controller;
      let encrypted: Uint8Array | undefined;
      setBusy(true);
      try {
        if (launched.expires <= Date.now() / 1000) {
          throw new Error(translate('Viewing time has expired.', '열람 시간이 만료되었습니다.'));
        }
        encrypted = await withPackage((bytes) =>
          renderDrmPage(launched!.viewer_id, next, bytes, token, controller.signal),
        );
        if (closed || current !== requestNumber || controller.signal.aborted) return;
        if (secret) assertSecretDrmAccess(secret.context);
        await displayDrmPage(session.current, launched.viewer_id, next, toBase64(encrypted));
      } catch (caught) {
        if (!closed && current === requestNumber)
          setFailure(
            caught instanceof Error
              ? caught.message
              : translate('Couldn’t open the page.', '페이지 열람에 실패했습니다.'),
          );
      } finally {
        encrypted?.fill(0);
        if (!closed && current === requestNumber) setBusy(false);
      }
    };

    async function launch() {
      try {
        // Fail closed: DrmViewerModal 이 캡처 차단을 켠 뒤에야 이 내용을 그린다.
        if (!localUri) return;
        if (!token) throw new Error(translate('Please sign in.', '로그인이 필요합니다.'));
        const key = await beginDrmPageSession();
        if (closed) {
          await endDrmPageSession(key.handle);
          return;
        }
        session.current = key.handle;
        launched = await withPackage((bytes) => openDrmViewer(bytes, token, key.publicKey));
        if (closed) {
          await closeDrmViewer(launched.viewer_id, token).catch(() => {});
          return;
        }
        setViewer(launched);
      } catch (caught) {
        if (!closed)
          setFailure(
            caught instanceof Error
              ? caught.message
              : translate('Couldn’t open the file.', '파일 열람에 실패했습니다.'),
          );
      }
    }
    void launch();
    return () => {
      closed = true;
      pending?.abort();
      background.remove();
      unsubscribe();
      if (launched && token) void closeDrmViewer(launched.viewer_id, token).catch(() => {});
      if (session.current) void endDrmPageSession(session.current).catch(() => {});
      loadPage.current = async () => {};
      if (closeRef.current === close) closeRef.current = onHideRef.current;
    };
  }, [localUri, secret, closeRef]);

  useEffect(() => {
    if (viewer && ready && !failure) void loadPage.current(page);
  }, [viewer, ready, page, failure]);

  // 묶음이면 내용 영역을 좌우로 밀어 장을 넘긴다. 세로 움직임이 앞서면 잡지 않는다.
  // 넘어가는 기준은 일반방 묶음 뷰어와 같다(`albumPageStep`).
  const { width } = useWindowDimensions();
  const swipe = Gesture.Pan()
    .withTestId('drm-album-swipe')
    .enabled(nav !== undefined)
    .runOnJS(true)
    .activeOffsetX([-12, 12])
    .failOffsetY([-14, 14])
    .onEnd((event) => {
      if (nav === undefined) return;
      const step = albumPageStep(event.translationX, event.velocityX, width, nav.index, nav.count);
      if (step === 1) nav.onNext();
      else if (step === -1) nav.onPrev();
    });

  const message = error ?? failure;
  return (
    <>
      {title !== undefined ? (
        <ViewerHeader
          title={title}
          {...(subtitle !== undefined && { subtitle })}
          onClose={() => closeRef.current()}
          testID="drm-viewer"
        />
      ) : null}
      {/* RN Modal 은 별도 창이라 안드로이드에서 제스처가 닿으려면 루트를 한 번 더 둔다. */}
      <GestureHandlerRootView style={styles.body}>
        <GestureDetector gesture={swipe}>
          <View style={styles.body}>
            {viewer && !message ? (
              <>
                <DrmNativePage
                  testID="drm-native-page"
                  onLayout={() => setReady(true)}
                  style={styles.page}
                />
                {busy && <ActivityIndicator color={redesignColors.lime} style={styles.spinner} />}
                {viewer.pages > 1 && (
                  <View style={styles.pagination}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t('Previous page', '이전 페이지')}
                      disabled={busy || page <= 1}
                      onPress={() => setPage((value) => value - 1)}
                    >
                      <Text style={styles.link}>{t('← Previous', '← 이전')}</Text>
                    </Pressable>
                    <Text style={styles.text}>
                      {page} / {viewer.pages}
                    </Text>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t('Next page', '다음 페이지')}
                      disabled={busy || page >= viewer.pages}
                      onPress={() => setPage((value) => value + 1)}
                    >
                      <Text style={styles.link}>{t('Next →', '다음 →')}</Text>
                    </Pressable>
                  </View>
                )}
              </>
            ) : (
              <View style={styles.loading}>
                {!message && <ActivityIndicator color={redesignColors.lime} />}
                <Text style={styles.text}>{message ?? t('Loading…', '불러오는 중…')}</Text>
                {error && onRetry && (
                  <Pressable onPress={onRetry}>
                    <Text style={styles.link}>{t('Download Again', '다시 받기')}</Text>
                  </Pressable>
                )}
              </View>
            )}
          </View>
        </GestureDetector>
      </GestureHandlerRootView>
      {/* 사진은 위 상단 줄에 ✕ 가 있다. 아래 [닫기] 는 문서 열람에만. */}
      {title === undefined ? <ViewerCloseBar onClose={() => closeRef.current()} /> : null}
    </>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: dsColor.neutral.n800 },
  body: { flex: 1 },
  closeBar: { alignItems: 'center', paddingTop: 8, paddingBottom: 12 },
  closeButton: {
    minWidth: 120,
    height: 48,
    paddingHorizontal: 28,
    borderRadius: redesignRadius.sm,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: redesignSurfaces.raised,
  },
  closeButtonPressed: { opacity: 0.7 },
  closeLabel: {
    fontFamily: fontFamily.semibold,
    fontSize: 16,
    color: redesignColors.onDarkPrimary,
  },
  page: { flex: 1, backgroundColor: dsColor.neutral.n800 },
  spinner: { position: 'absolute', top: '50%', alignSelf: 'center' },
  pagination: {
    minHeight: 70,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
  },
  text: { color: '#fff', padding: 8 },
  link: { color: redesignColors.lime, padding: 12 },
  loading: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 24 },
});
