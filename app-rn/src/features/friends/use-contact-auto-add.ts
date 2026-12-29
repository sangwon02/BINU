import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { Alert, AppState, Linking } from 'react-native';

import { TOAST_VARIANT, useToastStore } from '@/components/toast';
import { translate } from '@/features/i18n/language-store';
import { AUTH_STATUS } from '@/store/auth';
import { useAuthStore } from '@/store/auth-store';

import {
  CONTACT_SYNC_INTERVAL_MS,
  CONTACTS_PERMISSION,
  hydrateContactAutoAdd,
  requestContactsPermission,
  syncContactsNow,
  useContactAutoAddStore,
} from './contact-sync';
import { useContactSyncCapability } from './use-social-capability';

/** 로그인 직후 다른 창(알림 권한 등)과 겹치지 않게 처음 묻기를 이만큼 미룬다. */
const FIRST_ASK_DELAY_MS = 4_000;
/**
 * 처음 묻기가 그때 앱이 앞에 없어서(알림 권한 창이 떠 있는 등) 건너뛰어졌으면, 다시 'active' 가 된 뒤
 * 이만큼 기다렸다가 묻는다 (2026-10-31) — 예전엔 다음 콜드 스타트까지 묻지 않았다.
 */
const RE_ASK_DELAY_MS = 1_000;

/**
 * "연락처 권한이 꺼져 있어요" 창 (2026-10-31) — OS 가 더는 권한을 묻지 않을 때 설정 앱으로 가는 길을
 * 알린다. 예전엔 "추가하기" 를 눌러도 조용히 꺼진 채로 끝났다. 설정 화면의 스위치도 쓴다.
 */
export function askToOpenContactsSettings(options: {
  onOpen?: () => void;
  onCancel?: () => void;
}): void {
  Alert.alert(
    translate('Contacts Access Needed', '연락처 권한 필요'),
    translate(
      'To add friends from your contacts, allow Contacts for BINU in Settings.',
      '연락처로 친구를 추가하려면 설정에서 BINU 의 연락처 권한을 켜 주세요.',
    ),
    [
      { text: translate('Cancel', '취소'), style: 'cancel', onPress: options.onCancel },
      {
        text: translate('Open Settings', '설정 열기'),
        onPress: () => {
          options.onOpen?.();
          void Linking.openSettings();
        },
      },
    ],
  );
}

/**
 * 연락처로 친구 자동 추가를 돌린다 (2026-10-30 · `contact-sync.ts`). 로그인 셸에 한 번 마운트한다.
 *
 * - 로그인한 계정의 동의 값을 읽는다(2026-10-31 · 계정마다 따로).
 * - 처음 한 번 묻는다(서버가 이 기능을 알 때만 — `/me` 의 `features`). "추가하기" 면 연락처 권한을 받고
 *   바로 맞춘다. "나중에" 면 다시 묻지 않는다(설정에서 켤 수 있다).
 * - 켜져 있으면 앱이 앞으로 나올 때 하루에 한 번 맞춘다(실패했으면 늘어나는 간격 뒤에). 새로 추가한
 *   사람이 있으면 토스트로 알린다 — 중간에 한도 · 실패로 멈췄어도 그 전까지 추가한 수를 알린다.
 */
export function useContactAutoAdd(): void {
  const status = useAuthStore((s) => s.status);
  const username = useAuthStore((s) => s.username);
  const owner = useContactAutoAddStore((s) => s.owner);
  const hydrated = useContactAutoAddStore((s) => s.hydrated);
  const capable = useContactSyncCapability();
  const queryClient = useQueryClient();
  const signedIn = status === AUTH_STATUS.authenticated && username !== '';

  // 로그인한 계정의 값을 읽는다 — 계정이 바뀌면(또는 전환 정리가 지웠으면) 다시 읽는다.
  useEffect(() => {
    if (signedIn && owner !== username) void hydrateContactAutoAdd(username);
  }, [signedIn, owner, username]);

  const ready = signedIn && owner === username && hydrated && capable;

  useEffect(() => {
    if (!ready) return undefined;
    let disposed = false;
    let running = false;
    let prompted = false;
    const store = useContactAutoAddStore;
    const askedOwner = store.getState().owner;
    const isMine = () => !disposed && store.getState().owner === askedOwner;

    const runSync = async (force = false) => {
      const { enabled, lastSyncAt, retryAt } = store.getState();
      if (enabled !== true || running) return;
      const now = Date.now();
      if (!force && (now - lastSyncAt < CONTACT_SYNC_INTERVAL_MS || now < retryAt)) return;
      running = true;
      try {
        const result = await syncContactsNow();
        if (disposed || result === null || result.added <= 0) return;
        void queryClient.invalidateQueries({ queryKey: ['friends'] });
        useToastStore
          .getState()
          .show(
            translate(
              `Added ${result.added} ${result.added === 1 ? 'friend' : 'friends'} from your contacts.`,
              `연락처에서 친구 ${result.added}명을 추가했어요`,
            ),
            { variant: TOAST_VARIANT.success },
          );
      } catch {
        // 다음 기회에 — 언제 다시 할지는 `syncContactsNow` 가 적어 둔다.
      } finally {
        running = false;
      }
    };

    const onAdd = async () => {
      if (!isMine()) return;
      const permission = await requestContactsPermission();
      if (!isMine()) return;
      if (permission === CONTACTS_PERMISSION.granted) {
        store.getState().setEnabled(true);
        await runSync(true);
        return;
      }
      if (permission === CONTACTS_PERMISSION.blocked) {
        // OS 가 더는 묻지 않는다 — 설정 앱으로 가는 길을 알린다. 거기서 켜고 돌아오면 'active' 에서
        // 바로 맞춘다(켜 둔 상태로 둔다). 취소하면 "나중에" 와 같다.
        askToOpenContactsSettings({
          onOpen: () => {
            if (isMine()) store.getState().setEnabled(true);
          },
          onCancel: () => {
            if (isMine()) store.getState().setEnabled(false);
          },
        });
        return;
      }
      // 방금 OS 창에서 거절했다 — 그 뜻대로 끈다(설정에서 다시 켤 수 있다).
      store.getState().setEnabled(false);
    };

    const showPrompt = () => {
      prompted = true;
      Alert.alert(
        translate('Find friends from contacts', '연락처로 친구 추가'),
        translate(
          'Automatically add people in your contacts who use BINU? They won’t be notified.',
          '연락처에 있는 BINU 사용자를 자동으로 친구로 추가할까요? 상대에게 알림은 가지 않아요.',
        ),
        [
          {
            text: translate('Not now', '나중에'),
            style: 'cancel',
            onPress: () => {
              if (isMine()) store.getState().setEnabled(false);
            },
          },
          { text: translate('Add', '추가하기'), onPress: () => void onAdd() },
        ],
      );
    };

    let askTimer: ReturnType<typeof setTimeout> | undefined;
    const scheduleAsk = (delayMs: number) => {
      if (prompted || askTimer !== undefined) return;
      askTimer = setTimeout(() => {
        askTimer = undefined;
        if (disposed || prompted || store.getState().enabled !== null) return;
        // 앱이 앞에 없으면(다른 권한 창이 떠 있는 등) 건너뛴다 — 'active' 가 되면 다시 잡는다.
        if (AppState.currentState !== 'active') return;
        showPrompt();
      }, delayMs);
    };

    if (store.getState().enabled === null) scheduleAsk(FIRST_ASK_DELAY_MS);
    else void runSync();
    const sub = AppState.addEventListener('change', (next) => {
      if (next !== 'active') return;
      if (store.getState().enabled === null) scheduleAsk(RE_ASK_DELAY_MS);
      else void runSync();
    });
    return () => {
      disposed = true;
      if (askTimer !== undefined) clearTimeout(askTimer);
      sub.remove();
    };
  }, [ready, queryClient]);
}
