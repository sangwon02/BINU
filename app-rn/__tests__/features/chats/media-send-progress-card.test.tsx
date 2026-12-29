/**
 * MediaSendProgressCard — 입력창 위 전송 진행률 카드(링 버전).
 *
 * 라이브 4방이 전부 이 카드를 같은 자리에 쓴다. 여기서 고정하는 것:
 *   1. 진행률 스토어의 값으로 링·단계·퍼센트를 그린다
 *   2. 인라인(사진·문서) 전송은 **불확정**이다 — 퍼센트를 지어내지 않는다
 *      (`mediaSeal` 은 통짜 AES-GCM 1회, `putCiphertext` 는 송신 진행률이 없는 fetch PUT)
 *   3. 대용량 동영상은 실측 퍼센트가 나온다(청크 루프 + 네이티브 업로드 태스크)
 *   4. 스토어 엔트리가 없고 fallback 도 없으면 아무것도 그리지 않는다(전송이 끝났다)
 *   5. fallback — 훅의 자체 state 로도 그린다(스토어 첫 프레임 전 · 훅이 mock 된 화면)
 */

import { act, render } from '@testing-library/react-native';
import React from 'react';

import {
  ComposerSendProgressBar,
  MediaSendProgressCard,
  progressIconOf,
} from '@/features/chats/components/media-send-progress';
import {
  MEDIA_PROGRESS_PHASE,
  mediaSendProgressKey,
  useMediaProgressStore,
} from '@/features/media/media-progress-store';

const KEY = mediaSendProgressKey('t1');

beforeEach(() => {
  useMediaProgressStore.getState().clearAll();
});

describe('MediaSendProgressCard', () => {
  it('아무 전송도 없으면 그리지 않는다', async () => {
    const view = await render(<MediaSendProgressCard progressKey={null} />);
    expect(view.queryByTestId('media-send-progress-card')).toBeNull();
  });

  it('인라인 전송 — 암호화 중은 불확정(퍼센트 없음), 파일명이 그대로 뜬다', async () => {
    useMediaProgressStore
      .getState()
      .start(KEY, MEDIA_PROGRESS_PHASE.encrypting, { ratio: null, label: '계약서.pdf' });
    const view = await render(<MediaSendProgressCard progressKey={KEY} />);

    expect(view.getByTestId('media-send-progress-card')).toBeTruthy();
    expect(view.getByText(/계약서\.pdf/)).toBeTruthy();
    expect(view.getByText('Encrypting')).toBeTruthy();
    expect(view.queryByTestId('media-send-progress-ring-percent')).toBeNull();
  });

  it('업로드로 넘어가면 단계 문구가 따라 바뀐다', async () => {
    const store = useMediaProgressStore.getState();
    store.start(KEY, MEDIA_PROGRESS_PHASE.encrypting, { ratio: null, label: '사진.jpg' });
    const view = await render(<MediaSendProgressCard progressKey={KEY} />);
    await act(async () => {
      store.update(KEY, { phase: MEDIA_PROGRESS_PHASE.uploading, ratio: null });
    });
    expect(view.getByText('Uploading')).toBeTruthy();
  });

  it('대용량 동영상 — 실측 퍼센트를 그린다', async () => {
    useMediaProgressStore.getState().start(KEY, MEDIA_PROGRESS_PHASE.uploading, {
      ratio: 0.37,
      label: 'trip.mp4',
      bytesDone: 370,
      bytesTotal: 1000,
    });
    const view = await render(<MediaSendProgressCard progressKey={KEY} />);
    expect(view.getByText(/Uploading · 37%/)).toBeTruthy();
    expect(view.getByTestId('media-send-progress-ring-percent').props.children).toEqual([37, '%']);
  });

  it('fallback — 스토어가 비어 있어도 훅 state 로 그린다', async () => {
    const view = await render(
      <MediaSendProgressCard progressKey={null} fallback={{ phase: 'uploading', fraction: 0.4 }} />,
    );
    expect(view.getByTestId('media-send-progress-card')).toBeTruthy();
    expect(view.getByText(/Uploading · 40%/)).toBeTruthy();
  });

  it('스토어 값이 fallback 을 이긴다', async () => {
    useMediaProgressStore
      .getState()
      .start(KEY, MEDIA_PROGRESS_PHASE.encrypting, { ratio: 0.1, label: 'a.mp4' });
    const view = await render(
      <MediaSendProgressCard progressKey={KEY} fallback={{ phase: 'uploading', fraction: 0.9 }} />,
    );
    expect(view.getByText(/Encrypting · 10%/)).toBeTruthy();
  });
});

/** 2026-10-21 · "동영상 올리는 UI 도 현재 디자인에 맞게 통일되게". */
describe('입력창 위 전송 띠 · 디자인 통일', () => {
  it('동영상은 방 안 보내는 중 타일이 보여 주므로 띠를 띄우지 않는다', async () => {
    useMediaProgressStore
      .getState()
      .start(KEY, MEDIA_PROGRESS_PHASE.uploading, { ratio: 0.3, label: 'trip.mp4', isVideo: true });
    const view = await render(<ComposerSendProgressBar progressKey={KEY} />);
    expect(view.queryByTestId('large-video-progress')).toBeNull();
  });

  it('대용량 동영상 훅의 자체 상태(fallback)만 있어도 동영상이라 띄우지 않는다', async () => {
    const view = await render(
      <ComposerSendProgressBar
        progressKey={null}
        fallback={{ phase: 'encrypting', fraction: 0 }}
      />,
    );
    expect(view.queryByTestId('large-video-progress')).toBeNull();
  });

  it('사진 · 문서는 예전처럼 띠에 보인다', async () => {
    useMediaProgressStore
      .getState()
      .start(KEY, MEDIA_PROGRESS_PHASE.uploading, { ratio: null, label: '계약서.pdf' });
    const view = await render(<ComposerSendProgressBar progressKey={KEY} />);
    expect(view.getByTestId('large-video-progress')).toBeTruthy();
    expect(view.getByTestId('media-send-progress-card')).toBeTruthy();
  });

  it('이모지 대신 종류에 맞는 앱 아이콘', () => {
    expect(progressIconOf({ isVideo: true, label: 'a.mp4' })).toBe('video');
    expect(progressIconOf({ label: '사진.JPG' })).toBe('image');
    expect(progressIconOf({ label: '계약서.pdf' })).toBe('fileText');
    expect(progressIconOf({})).toBe('fileText');
  });
});
