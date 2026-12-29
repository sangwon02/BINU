import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  AppState,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { useGroupInfo } from '../use-group-info';
import { redesignColors } from '@/theme/redesign';
import { getGroupEpochChat } from './use-epoch-conversation';
import { retryPendingGroupEpoch } from './group-epoch-pending';
import { useSecretGroupMessageStore } from '../secret-group-message-store-instance';

export function GroupEpochGate({
  roomId,
  children,
  onCancel,
}: {
  roomId: string;
  children: ReactNode;
  onCancel?: () => void;
}) {
  const info = useGroupInfo(roomId);
  const [phase, setPhase] = useState<'preparing' | 'setup' | 'locked' | 'open' | 'error'>(
    'preparing',
  );
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const members = useMemo(() => info.payload?.members ?? [], [info.payload?.members]);
  const membershipEpoch = info.payload?.epoch;

  useEffect(() => {
    return () => {
      useSecretGroupMessageStore.getState().lockGroup(roomId);
      getGroupEpochChat()?.leave(roomId);
    };
  }, [roomId]);

  useEffect(() => {
    // Backgrounding locks the epoch runtime. Keep the gate in sync when the
    // app returns; otherwise its stale "open" UI still allows sending into a
    // locked room. Defer the check so the layout's AppState lock has run first.
    let check: ReturnType<typeof setTimeout> | null = null;
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      if (check !== null) clearTimeout(check);
      check = setTimeout(() => {
        check = null;
        if (!getGroupEpochChat()?.isOpen(roomId)) setPhase('preparing');
      }, 0);
    });
    return () => {
      subscription.remove();
      if (check !== null) clearTimeout(check);
    };
  }, [roomId]);

  useEffect(() => {
    if (phase !== 'preparing') return;
    if (membershipEpoch === undefined || members.length === 0) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const inspect = async () => {
      const epoch = getGroupEpochChat();
      if (epoch === null) {
        timer = setTimeout(() => void inspect(), 250);
        return;
      }
      try {
        const state = await epoch.inspect(roomId);
        if (active) setPhase(state);
      } catch (cause) {
        if (active) {
          setError(cause instanceof Error ? cause.message : 'group_epoch_prepare_failed');
          setPhase('error');
        }
      }
    };
    void inspect();
    return () => {
      active = false;
      if (timer !== null) clearTimeout(timer);
    };
  }, [phase, roomId, membershipEpoch, members]);

  useEffect(() => {
    if (phase !== 'open' || membershipEpoch === undefined) return;
    let active = true;
    void Promise.resolve().then(() => {
      if (!active) return;
      try {
        getGroupEpochChat()?.updateMembership(roomId, BigInt(membershipEpoch), members);
      } catch (cause) {
        if (!active) return;
        if (cause instanceof Error && cause.message === 'group_epoch_room_locked') {
          setPhase('preparing');
          return;
        }
        setError(cause instanceof Error ? cause.message : 'group_epoch_membership_failed');
        setPhase('error');
      }
    });
    return () => {
      active = false;
    };
  }, [phase, roomId, membershipEpoch, members]);

  const submit = async () => {
    const epoch = getGroupEpochChat();
    if (epoch === null || membershipEpoch === undefined) return;
    if (!password || (phase === 'setup' && password !== confirmation)) {
      setError(phase === 'setup' ? '비밀번호 확인이 일치하지 않습니다.' : '비밀번호를 입력하세요.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await epoch.open(
        roomId,
        password,
        BigInt(membershipEpoch),
        members,
        phase === 'setup' ? confirmation : undefined,
      );
      setPassword('');
      setConfirmation('');
      setPhase('open');
      await retryPendingGroupEpoch(roomId);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '비밀번호가 올바르지 않습니다.');
    } finally {
      setBusy(false);
    }
  };

  if (phase === 'open') return <>{children}</>;
  return (
    <View style={styles.root} testID="group-epoch-gate">
      {phase === 'preparing' || info.loading ? (
        <ActivityIndicator color={redesignColors.lime} />
      ) : null}
      <Text style={styles.title}>
        {phase === 'setup'
          ? '그룹 비밀번호 설정'
          : phase === 'locked'
            ? '그룹 비밀번호 입력'
            : '비밀 그룹 준비 중'}
      </Text>
      {phase === 'setup' || phase === 'locked' ? (
        <>
          <Text style={styles.help}>
            {phase === 'setup'
              ? '이 비밀번호는 변경할 수 없으며 모듈의 방 키와 함께 메시지를 보호합니다.'
              : '이 방을 만들 때 설정한 비밀번호를 입력하세요.'}
          </Text>
          <TextInput
            value={password}
            onChangeText={setPassword}
            secureTextEntry
            autoCorrect={false}
            autoCapitalize="none"
            placeholder="비밀번호"
            placeholderTextColor={redesignColors.onDarkPlaceholder}
            style={styles.input}
          />
          {phase === 'setup' ? (
            <TextInput
              value={confirmation}
              onChangeText={setConfirmation}
              secureTextEntry
              autoCorrect={false}
              autoCapitalize="none"
              placeholder="비밀번호 확인"
              placeholderTextColor={redesignColors.onDarkPlaceholder}
              style={styles.input}
            />
          ) : null}
          <Pressable disabled={busy} onPress={() => void submit()} style={styles.button}>
            <Text style={styles.buttonText}>
              {phase === 'setup' ? '설정하고 입장' : '잠금 해제'}
            </Text>
          </Pressable>
        </>
      ) : null}
      {error ? <Text style={styles.error}>{error}</Text> : null}
      {onCancel ? (
        <Pressable onPress={onCancel}>
          <Text style={styles.cancel}>취소</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: redesignColors.background,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 14,
    padding: 24,
  },
  title: { color: redesignColors.onDarkPrimary, fontSize: 19, fontWeight: '700' },
  help: { color: redesignColors.onDarkSecondary, textAlign: 'center', lineHeight: 20 },
  input: {
    width: '100%',
    maxWidth: 360,
    color: redesignColors.onDarkPrimary,
    backgroundColor: '#2C2C2E',
    borderRadius: 12,
    padding: 14,
  },
  button: {
    backgroundColor: redesignColors.ctaBackground,
    borderRadius: 20,
    paddingHorizontal: 24,
    paddingVertical: 11,
  },
  buttonText: { color: redesignColors.ctaText, fontWeight: '700' },
  error: { color: '#FE5151', textAlign: 'center' },
  cancel: { color: redesignColors.onDarkSecondary, padding: 8 },
});
