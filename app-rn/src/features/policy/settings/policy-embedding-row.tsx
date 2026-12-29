import { useCallback, useEffect, useRef, useState } from 'react';

import { useT, type Translate } from '@/features/i18n/language-store';
import { SettingsLinkRow } from '@/features/settings/components/settings-subpage';

import { policyEmbeddingService } from '../embedding/embedding-service';
import { ensurePolicyVectorsIfReady } from '../policy-vectors';

/**
 * 설정 › 보안 파일 › 보안 파일 검색 모델 — 받기는 사용자가 누를 때만(모바일 데이터). 받을 수 없거나 쓸 곳이 없는 판
 * (레지스트리 자리표시 · 판정 모델이 `pol` 을 배우기 전)에는 줄 자체를 보이지 않는다. 다 받으면 항목 벡터를 바로
 * 채워 둔다. 받는 중에 나갔다 들어와도 같은 받기를 이어서 보인다.
 */

type EmbeddingRowState =
  | { kind: 'checking' }
  | { kind: 'absent' }
  | { kind: 'downloading'; percent: number }
  | { kind: 'ready' }
  | { kind: 'error' };

function percentOf(received: number, total: number): number {
  return Math.floor((received / Math.max(1, total)) * 100);
}

export function PolicyEmbeddingRow() {
  const t = useT();
  const available = policyEmbeddingService.isAvailable();
  // 받는 중이면 받은 만큼부터 — 나갔다 들어와도 '받지 않았어요' 로 돌아가지 않는다.
  const [state, setState] = useState<EmbeddingRowState>(() => {
    const progress = policyEmbeddingService.downloadProgress();
    return progress === null
      ? { kind: 'checking' }
      : { kind: 'downloading', percent: percentOf(progress.received, progress.total) };
  });
  const mounted = useRef(true);

  /** 받기를 시작하거나(이미 받는 중이면) 따라간다. */
  const follow = useCallback(
    () =>
      policyEmbeddingService
        .download((received, total) => {
          if (mounted.current)
            setState({ kind: 'downloading', percent: percentOf(received, total) });
        })
        .then(
          () => {
            if (mounted.current) setState({ kind: 'ready' });
            void ensurePolicyVectorsIfReady();
          },
          () => {
            if (mounted.current) setState({ kind: 'error' });
          },
        ),
    [],
  );

  useEffect(() => {
    mounted.current = true;
    if (!available) return;
    if (policyEmbeddingService.downloadProgress() !== null) {
      // 받는 중인 것을 따라간다(다시 받지 않는다).
      void follow();
    } else {
      void policyEmbeddingService
        .isReady()
        .catch(() => false)
        .then((ready) => {
          if (mounted.current) setState({ kind: ready ? 'ready' : 'absent' });
        });
    }
    return () => {
      mounted.current = false;
    };
  }, [available, follow]);

  const onPress = useCallback(() => {
    if (state.kind !== 'absent' && state.kind !== 'error') return;
    setState({ kind: 'downloading', percent: 0 });
    void follow();
  }, [state.kind, follow]);

  if (!available) return null;
  return (
    <SettingsLinkRow
      testID="policy-embedding-model"
      icon="textSearch"
      label={t('Security file search model', '보안 파일 검색 모델')}
      value={rowValue(state, policyEmbeddingService.spec.bytes, t)}
      onPress={onPress}
    />
  );
}

function rowValue(state: EmbeddingRowState, bytes: number, t: Translate): string {
  const mb = Math.max(1, Math.round(bytes / 1e6));
  switch (state.kind) {
    case 'checking':
      return t('Checking…', '확인 중…');
    case 'downloading':
      return t(`Downloading ${state.percent}%`, `받는 중 ${state.percent}%`);
    case 'ready':
      return t('Ready', '받았어요');
    case 'error':
      return t("Couldn't download. Tap to retry", '받지 못했어요. 눌러서 다시 받기');
    default:
      return t(
        `Not downloaded · ${mb}MB · tap to download`,
        `받지 않았어요 · ${mb}MB · 눌러서 받기`,
      );
  }
}
