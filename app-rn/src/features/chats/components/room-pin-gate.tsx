import { useRouter } from 'expo-router';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useT } from '@/features/i18n/language-store';
import { leaveShareRoom, pendingShareTarget } from '@/features/share/use-share-intake';
import { redesignColors } from '@/theme/redesign';

import { reconcileRoomLock, useRoomLockStore } from '../room-lock-store';
import { verifyPin } from '../secret-pin-lock';

import {
  PasswordKeypadForm,
  passwordScreenStyles,
  removePasswordRoute,
} from './password-keypad-form';

type GateState = { kind: 'checking' } | { kind: 'locked' } | { kind: 'open' };

/**
 * 방 비밀번호 게이트 — 잠긴 방은 비밀번호를 맞춰야 내용이 렌더된다.
 *
 * ## 왜 스레드를 감싸는가
 *
 * 라우팅 단계에서 막으려면 "잠겼는지" 를 이동 전에 알아야 하는데, 그건 SecureStore
 * 비동기 조회다. 화면을 먼저 띄우고 뒤늦게 잠그면 그 사이 대화가 보인다. 스레드를
 * 감싸면 **잠금 판정이 끝나기 전에는 자식을 아예 렌더하지 않는다** — 한 프레임도 새지
 * 않는다.
 *
 * ## 매번 묻는다
 *
 * 방을 나갔다 들어오면 다시 묻는다. "들어올 때 확인받겠다" 가 이 잠금의 목적이라,
 * 세션 동안 기억해 두면 잠근 이유가 사라진다.
 *
 * ## 방 안에서 비밀번호를 걸면 그 자리에서는 다시 묻지 않는다 (2026-09-29)
 *
 * 설정은 방 **안** 에서 하고(설정 시트 → 비밀번호 화면), 그 화면은 스레드 위에 쌓이므로
 * 돌아와도 스레드는 언마운트되지 않는다. 한때(2026-07-28) 여기서 즉시 게이트를 되살려
 * 다시 물었는데, 방금 두 번 입력해 비밀번호를 건 사람에게 곧바로 또 묻는 꼴이라 걷어
 * 냈다(사용자 결정). 잠금은 그 순간 걸려 있고, 방을 나갔다 들어오면 그때부터 묻는다.
 *
 * 비밀방의 모듈 게이트(`SecretModuleGate`)와는 층이 다르다 — 그쪽은 하드웨어 모듈,
 * 이쪽은 사용자가 건 로컬 비밀번호다. 둘 다 걸린 방은 둘 다 통과해야 한다.
 */
export function RoomPinGate({
  conversationId,
  children,
}: {
  conversationId: string;
  children: ReactNode;
}) {
  const router = useRouter();
  const t = useT();
  // 상태를 **방 id 와 함께** 들고 있는다. 방이 바뀔 때 effect 안에서 초기화(setState)
  // 하면 렌더 → effect → 렌더가 한 번 더 돌고(cascading render), 그 한 프레임 동안 이전
  // 방의 판정이 새 방에 적용된다. 값에 방 id 를 묶으면 읽는 쪽에서 바로 걸러진다.
  const [stored, setStored] = useState<{ roomId: string; state: GateState }>({
    roomId: conversationId,
    state: { kind: 'checking' },
  });
  const state: GateState = stored.roomId === conversationId ? stored.state : { kind: 'checking' };
  const setState = (next: GateState) => setStored({ roomId: conversationId, state: next });
  // 이번 마운트에서 이미 통과한 방. 라우트 파라미터가 늦게 채워지거나 부모가 다시
  // 렌더되면 이 effect 가 한 번 더 도는데, 그때 다시 잠그면 방금 맞춘 비밀번호를
  // 또 묻게 된다. "나갔다 들어오면 다시 묻는다" 는 규율은 언마운트로 지켜진다.
  const verifiedFor = useRef<string | null>(null);

  useEffect(() => {
    // 라우트 파라미터가 아직 안 채워진 상태. 빈 id 로 조회하면 "잠기지 않음" 이 나와
    // 실제 방이 열려 버린다 — 파생 상태가 이미 checking 이라 여기서는 아무것도 안 한다.
    if (!conversationId) return;
    // 이번 마운트에서 이미 통과한 방이면 다시 확인하지 않는다. 저장된 상태가 그대로
    // 'open' 이므로 여기서 setState 를 부를 필요도 없다.
    if (verifiedFor.current === conversationId) return;

    let cancelled = false;
    void reconcileRoomLock(conversationId)
      .then((locked) => {
        if (cancelled) return;
        if (!locked) verifiedFor.current = conversationId;
        setState(locked ? { kind: 'locked' } : { kind: 'open' });
      })
      .catch(() => {
        // 조회 자체가 실패하면 잠긴 것으로 본다(fail-closed) — 잠금 여부를 모를 때
        // 열어 주면 잠금이 아니다.
        if (!cancelled) setState({ kind: 'locked' });
      });
    return () => {
      cancelled = true;
    };
  }, [conversationId]);

  // 입장 화면의 "Remove password" 로 해제하고 돌아오면(= 잠금이 사라지면) 바로 연다.
  // 해제 화면도 지금 비밀번호가 맞아야만 푼다 — 여기서 여는 건 그 결과를 따르는 것뿐이다.
  const lockedNow = useRoomLockStore((s) => s.locked[conversationId] === true);
  const waitingForPin = state.kind === 'locked';
  useEffect(() => {
    if (!conversationId || lockedNow || !waitingForPin) return;
    let cancelled = false;
    void reconcileRoomLock(conversationId).then((locked) => {
      if (cancelled || locked) return;
      verifiedFor.current = conversationId;
      setState({ kind: 'open' });
    });
    return () => {
      cancelled = true;
    };
    // setState 는 방 id 를 함께 저장하는 래퍼라 매 렌더 새 함수다 — 의존성에 넣으면 매 렌더 돈다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId, lockedNow, waitingForPin]);

  // 공유 사진을 보내려고 들어온 방에서 전송이 시작되기 전에 나가면(비밀번호를 안 풀었거나 아직
  // 준비 중이면) 그 공유를 취소한다. 들어올 때 **이미** 기다리던 공유만 본다 — 공유하기 전부터 떠
  // 있던 게이트는 방을 여는 길(`openChatRoom`)이 스택을 정리하면서 사라질 뿐, 사람이 나간 게 아니다.
  // 일반방은 모두 이 게이트를 지나므로 잠기지 않은 방도 여기서 함께 처리된다.
  useEffect(() => {
    if (!conversationId) return undefined;
    const target = pendingShareTarget(conversationId);
    if (target === null) return undefined;
    return () => leaveShareRoom(target);
  }, [conversationId]);

  if (state.kind === 'open') return <>{children}</>;

  return (
    <SafeAreaView style={styles.root} edges={['top']} testID="room-pin-gate">
      {state.kind === 'checking' ? (
        <View style={styles.center}>
          <ActivityIndicator color={redesignColors.lime} />
        </View>
      ) : (
        <PasswordKeypadForm
          title={'Enter Chat\nPassword'}
          onSubmit={async (pin) => {
            const ok = await verifyPin(conversationId, pin);
            if (ok) {
              verifiedFor.current = conversationId;
              setState({ kind: 'open' });
            }
            return ok;
          }}
          backLabel={t('Back', '뒤로')}
          onBack={() => router.back()}
          // 해제 화면(Remove Password)으로 보낸다. 거기서도 지금 비밀번호가 맞아야 풀린다 —
          // 정말 잊었으면 그 화면의 안내(앱 재설치)를 따른다.
          onForgot={() => router.push(removePasswordRoute(conversationId))}
        />
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  // 게이트 뒤에 렌더될 스레드가 리디자인 배경(#000000)이다 — 게이트만 #111111 이면
  // 통과하는 순간 배경이 한 번 번쩍인다. 같은 토큰으로 맞춘다.
  root: passwordScreenStyles.root,
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
});
