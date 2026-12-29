/**
 * `useNormalSafetyNumber` · Phase 1 M9 · B4 (PROTOCOL_SPEC § 9.3/9.4).
 *
 * React 훅 · Safety Number 화면 · 스캐너에서 · 소비.
 *
 * 역할:
 *   1. 방(=peer user_id) 진입 시 · 내 identity_pub (crypto-store 캐시) · 상대
 *      identity_pub (`fetchIdentityPub`) 을 · 확보.
 *   2. `NormalSafetyNumberStore.loadForConversation` 을 · 호출 · 계산 · persist.
 *      identity 변경이 · 감지되면 · store 안에서 · 자동으로 · invalidate.
 *   3. `safetyNumber` · `qrPayload` · `isVerified` · `isChanged` · `lastVerifiedAt`
 *      을 · 컴포넌트에 노출.
 *   4. `markVerified()` 로 · 확인 표시 · `refresh()` 로 · 강제 재조회.
 *
 * ⚠️ crypto-store 가 · 아직 · bootstrap 되지 않았거나 · identityPub 이 null 이면
 *    · loading 상태를 유지 (재계산 없음). Safety Number 는 · 순수 · x25519 pub
 *    32B 두 개면 · 계산 가능하므로 · E2EE flag 상태와는 · 무관.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { fetchIdentityPub } from '@/features/chats/normal-message-api';
import { translate } from '@/features/i18n/language-store';
import { useCryptoStore } from '@/store/crypto-store';

import { useNormalSafetyNumberStore } from './normal-safety-number-store-instance';

/**
 * 훅 반환 · 컴포넌트가 · 이 형태로 · 소비.
 *
 * `safetyNumber` · `qrPayload` 는 · loading 중엔 · null (skeleton UI 용).
 * `isVerified` 는 · `lastVerifiedAt` 이 · 존재하고 · `changedAt` 이후일 때만 true.
 */
export interface UseNormalSafetyNumberResult {
  /** "12345 67890 ..." · 5자리 × 12 블록 · null · loading. */
  safetyNumber: string | null;
  /** base64 QR payload · null · loading. */
  qrPayload: string | null;
  /** 사용자가 · 확인 표시했고 · 이후 · identity 변경 없음. */
  isVerified: boolean;
  /** 상대 identity 가 · 변경돼 · 재확인 필요 (경고 배너). */
  isChanged: boolean;
  /** ms since epoch · 마지막 · 확인 표시 시각 (null · 미확인). */
  lastVerifiedAt: number | null;
  /** 로딩/에러 상태 · UI 는 · 스켈레톤 · retry 버튼에 · 사용. */
  status: 'loading' | 'ready' | 'error';
  /** null · 에러 없음. */
  error: string | null;
  /** 사용자가 · UI "확인 표시" 를 · 누른 시점 · store 갱신 · persist. */
  markVerified(): Promise<void>;
  /** 강제 재조회 (e.g. 화면 pull-to-refresh · 스캐너 실패 후 재시도). */
  refresh(): Promise<void>;
}

/**
 * 시각 소스 · 테스트 결정성 (테스트에서 `deps` 로 override). 프로덕션은 · Date.now.
 */
export interface UseNormalSafetyNumberDeps {
  now: () => number;
  fetchTheirIdentityPub: (userId: string) => Promise<Uint8Array | null>;
}

const defaultDeps: UseNormalSafetyNumberDeps = {
  now: () => Date.now(),
  fetchTheirIdentityPub: fetchIdentityPub,
};

/**
 * @param conversationId  peer user_id
 * @param deps            테스트 override · 프로덕션은 · 넘기지 않는다.
 */
export function useNormalSafetyNumber(
  conversationId: string,
  deps: Partial<UseNormalSafetyNumberDeps> = {},
): UseNormalSafetyNumberResult {
  const { now, fetchTheirIdentityPub } = { ...defaultDeps, ...deps };

  const myIdentityPub = useCryptoStore((s) => s.identityPub);
  const cryptoReady = useCryptoStore((s) => s.ready);

  const record = useNormalSafetyNumberStore((s) => s.records.get(conversationId));
  const loadForConversation = useNormalSafetyNumberStore((s) => s.loadForConversation);
  const markVerifiedStore = useNormalSafetyNumberStore((s) => s.markVerified);

  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // 진행 중 · 요청 취소 · unmount race · 방지.
  // useRef 는 · effect/handler 안에서만 · 접근한다 (렌더 중 접근 X).
  const activeRef = useRef(0);

  // load 는 · effect + 명시적 refresh() 양쪽에서 · 재사용. state setter 는 ·
  // async body 내부 (마이크로태스크 이후) 에서만 · 호출 → effect body 에서 ·
  // 동기 setState 를 · 하지 않는다 (react-hooks/set-state-in-effect 회피).
  const doLoad = useCallback(async (): Promise<void> => {
    const token = activeRef.current + 1;
    activeRef.current = token;
    try {
      if (myIdentityPub === null) {
        // crypto bootstrap 이 · 완료되기 전 · 조용히 · loading 유지.
        return;
      }
      const theirPub = await fetchTheirIdentityPub(conversationId);
      if (theirPub === null) {
        // 화면(`safety-number-screen`)이 이 문장을 그대로 띄운다 — 괄호 안 설명만 표시 언어로.
        throw new Error(
          translate(
            'safety-number: peer identity_pub not found (not registered yet)',
            'safety-number: peer identity_pub not found (아직 등록되지 않았습니다)',
          ),
        );
      }
      if (activeRef.current !== token) return; // 취소된 요청 — 상태 세팅 skip.
      await loadForConversation(conversationId, myIdentityPub, theirPub, now());
      if (activeRef.current !== token) return;
      setStatus('ready');
      setErrorMessage(null);
    } catch (err: unknown) {
      if (activeRef.current !== token) return;
      setErrorMessage((err as Error).message ?? String(err));
      setStatus('error');
    }
  }, [conversationId, myIdentityPub, fetchTheirIdentityPub, loadForConversation, now]);

  const refresh = useCallback(async (): Promise<void> => {
    // 명시적 재조회 · 즉시 · loading 표시로 · 되돌린다.
    setStatus('loading');
    setErrorMessage(null);
    await doLoad();
  }, [doLoad]);

  useEffect(() => {
    // doLoad 는 · async · setState 는 · 첫 await 이후에만 · 실행 (마이크로태스크
    // 이후) · effect body 동기 setState 아님. React Compiler eslint 는 · async
    // 호출을 · 모두 · effect body 로 · 보수적 판정하나 · 여기서는 · 안전한 로더
    // 패턴이라 · 명시적으로 · 억제한다 (`use-normal-conversation` 도 · 동일
    // 패턴 · 다만 · setState 를 · 쓰지 않아서 · 규칙에 걸리지 않음).
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void doLoad();
    return () => {
      // token 을 넘어뜨려 · 진행 중이던 setState 를 · 무효화.
      activeRef.current += 1;
    };
  }, [doLoad, cryptoReady]);

  const markVerified = useCallback(async () => {
    await markVerifiedStore(conversationId, now());
  }, [conversationId, markVerifiedStore, now]);

  // 결과 객체는 · useMemo 로 · 매 렌더 · 새 참조를 · 만들지 않도록 · 안정화.
  return useMemo<UseNormalSafetyNumberResult>(() => {
    const safetyNumber = record?.safetyNumber ?? null;
    const qrPayload = record?.qrPayloadB64 ?? null;
    const lastVerifiedAt = record?.lastVerifiedAt ?? null;
    const changedAt = record?.changedAt ?? null;

    // isVerified: 확인 표시가 있고, 그 이후에는 · 변경 감지 없음.
    //   changedAt === null · lastVerifiedAt > 0 → true
    //   changedAt !== null · lastVerifiedAt > changedAt → true (변경 이후 재확인)
    //   그 외 → false
    const isVerified =
      lastVerifiedAt !== null && (changedAt === null || lastVerifiedAt > changedAt);
    // isChanged: 변경이 감지된 뒤 · 아직 · 재확인이 · 이뤄지지 않은 상태.
    const isChanged =
      changedAt !== null && (lastVerifiedAt === null || lastVerifiedAt <= changedAt);

    return {
      safetyNumber,
      qrPayload,
      isVerified,
      isChanged,
      lastVerifiedAt,
      status,
      error: errorMessage,
      markVerified,
      refresh,
    };
  }, [record, status, errorMessage, markVerified, refresh]);
}
