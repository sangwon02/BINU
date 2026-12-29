/**
 * MediaProgressRing — 말풍선 안 원형 진행률 링.
 *
 * 여기서 고정하는 것:
 *   1. 실측 단계 → 퍼센트 + 단계 라벨을 **같이** 보여 준다
 *   2. 불확정 단계(봉인·복호처럼 진행률을 낼 수 없는 곳) → 퍼센트를 **안 지어낸다**
 *   3. 실패 → 사유 + [다시 시도]
 *   4. 취소 ✕ 는 `cancellable` 이고 콜백이 있을 때만 뜬다 (못 끊는 단계에 ✕ 를
 *      그려 놓고 아무 일도 안 하는 것이 가장 나쁘다)
 *   5. 접근성 라벨 문구(순수 함수) — 스크린리더가 읽는 한 줄
 */

import { fireEvent, render } from '@testing-library/react-native';
import React from 'react';

import {
  MEDIA_PROGRESS_PHASE_LABEL,
  MediaProgressRing,
  mediaProgressByteLabel,
  mediaProgressLabel,
} from '@/features/media/components/media-progress-ring';
import { useLanguageStore } from '@/features/i18n/language-store';
import { MEDIA_PROGRESS_PHASE } from '@/features/media/media-progress-store';

describe('MediaProgressRing · 렌더', () => {
  it('실측 단계 — 퍼센트와 단계 라벨을 같이 그린다', async () => {
    const view = await render(
      <MediaProgressRing progress={{ phase: MEDIA_PROGRESS_PHASE.downloading, ratio: 0.42 }} />,
    );
    expect(view.getByTestId('media-progress-ring-percent').props.children).toEqual([42, '%']);
    expect(view.getByTestId('media-progress-ring-label').props.children).toBe('Downloading');
  });

  it('불확정 단계 — 퍼센트를 지어내지 않는다', async () => {
    const view = await render(
      <MediaProgressRing progress={{ phase: MEDIA_PROGRESS_PHASE.decrypting, ratio: null }} />,
    );
    expect(view.queryByTestId('media-progress-ring-percent')).toBeNull();
    expect(view.getByTestId('media-progress-ring-label').props.children).toBe('Decrypting');
  });

  it('네 단계 라벨 — 영어 모드', () => {
    expect(MEDIA_PROGRESS_PHASE_LABEL.encrypting).toBe('Encrypting');
    expect(MEDIA_PROGRESS_PHASE_LABEL.uploading).toBe('Uploading');
    expect(MEDIA_PROGRESS_PHASE_LABEL.downloading).toBe('Downloading');
    expect(MEDIA_PROGRESS_PHASE_LABEL.decrypting).toBe('Decrypting');
  });

  it('네 단계 라벨이 요구 문구 그대로다 (한국어 모드)', () => {
    useLanguageStore.setState({ language: 'ko' });
    expect(MEDIA_PROGRESS_PHASE_LABEL.encrypting).toBe('암호화 중');
    expect(MEDIA_PROGRESS_PHASE_LABEL.uploading).toBe('올리는 중');
    expect(MEDIA_PROGRESS_PHASE_LABEL.downloading).toBe('받는 중');
    expect(MEDIA_PROGRESS_PHASE_LABEL.decrypting).toBe('푸는 중');
  });

  it('실패 — 사유와 [다시 시도] 를 보여 주고, 누르면 콜백이 온다', async () => {
    const onRetry = jest.fn();
    const view = await render(
      <MediaProgressRing
        progress={{ phase: MEDIA_PROGRESS_PHASE.downloading, ratio: 0.7, failure: '무결성 실패' }}
        onRetry={onRetry}
      />,
    );
    expect(view.getByTestId('media-progress-ring-label').props.children).toBe('Downloading failed');
    expect(view.getByText('무결성 실패')).toBeTruthy();
    fireEvent.press(view.getByTestId('media-progress-ring-retry'));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('취소 ✕ — cancellable + 콜백이 둘 다 있을 때만 뜬다', async () => {
    const onCancel = jest.fn();
    const notCancellable = await render(
      <MediaProgressRing
        progress={{ phase: MEDIA_PROGRESS_PHASE.decrypting, ratio: null }}
        onCancel={onCancel}
      />,
    );
    expect(notCancellable.queryByTestId('media-progress-ring-cancel')).toBeNull();

    const view = await render(
      <MediaProgressRing
        progress={{ phase: MEDIA_PROGRESS_PHASE.downloading, ratio: 0.3, cancellable: true }}
        onCancel={onCancel}
        testID="ring2"
      />,
    );
    fireEvent.press(view.getByTestId('ring2-cancel'));
    expect(onCancel).toHaveBeenCalledTimes(1);
    // ✕ 가 가운데를 차지하므로 퍼센트는 라벨 줄로 옮겨 간다 — 숫자를 잃지 않는다.
    expect(view.getByTestId('ring2-label').props.children).toBe('Downloading 30%');
  });

  it('바이트를 알면 보조 문구가 붙는다', async () => {
    const view = await render(
      <MediaProgressRing
        progress={{
          phase: MEDIA_PROGRESS_PHASE.downloading,
          ratio: 0.5,
          bytesDone: 6 * 1024 * 1024,
          bytesTotal: 12 * 1024 * 1024,
        }}
      />,
    );
    expect(view.getByText('6.0MB / 12MB')).toBeTruthy();
  });

  it('hideLabel 이면 라벨 줄이 사라진다(작은 카드 자리)', async () => {
    const view = await render(
      <MediaProgressRing
        progress={{ phase: MEDIA_PROGRESS_PHASE.uploading, ratio: 0.5 }}
        hideLabel
      />,
    );
    expect(view.queryByTestId('media-progress-ring-label')).toBeNull();
  });
});

describe('mediaProgressLabel · 접근성 문구', () => {
  it('실측은 퍼센트까지, 불확정은 단계까지만 읽는다', () => {
    expect(mediaProgressLabel({ phase: MEDIA_PROGRESS_PHASE.uploading, ratio: 0.335 })).toBe(
      'Uploading 34 percent',
    );
    expect(mediaProgressLabel({ phase: MEDIA_PROGRESS_PHASE.encrypting, ratio: null })).toBe(
      'Encrypting',
    );
  });

  it('한국어 모드 문구는 그대로다', () => {
    useLanguageStore.setState({ language: 'ko' });
    expect(mediaProgressLabel({ phase: MEDIA_PROGRESS_PHASE.uploading, ratio: 0.335 })).toBe(
      '올리는 중 34퍼센트',
    );
    expect(
      mediaProgressLabel({
        phase: MEDIA_PROGRESS_PHASE.downloading,
        ratio: 0.2,
        failure: '복호 실패',
      }),
    ).toBe('받는 중 실패 · 복호 실패');
  });

  it('실패는 사유까지 읽는다', () => {
    expect(
      mediaProgressLabel({
        phase: MEDIA_PROGRESS_PHASE.downloading,
        ratio: 0.2,
        failure: '복호 실패',
      }),
    ).toBe('Downloading failed · 복호 실패');
  });
});

describe('mediaProgressByteLabel', () => {
  it('바이트를 모르면 빈 문자열 — 없는 숫자를 만들지 않는다', () => {
    expect(mediaProgressByteLabel({ phase: MEDIA_PROGRESS_PHASE.downloading, ratio: 0.5 })).toBe(
      '',
    );
    expect(
      mediaProgressByteLabel({
        phase: MEDIA_PROGRESS_PHASE.downloading,
        ratio: 0.5,
        bytesDone: 10,
        bytesTotal: 0,
      }),
    ).toBe('');
  });

  it('KB/MB 로 줄여 쓴다', () => {
    expect(
      mediaProgressByteLabel({
        phase: MEDIA_PROGRESS_PHASE.downloading,
        ratio: 0.5,
        bytesDone: 2048,
        bytesTotal: 4096,
      }),
    ).toBe('2KB / 4KB');
  });
});
