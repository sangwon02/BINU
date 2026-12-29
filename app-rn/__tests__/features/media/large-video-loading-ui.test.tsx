/**
 * 대용량 동영상 로딩 표시 (2026-09-09).
 *
 * 두 자리를 못 박는다. 둘 다 "기다리는 동안 화면이 아무 말도 안 해서" 나온 제보에서 왔다.
 *
 *  1. 진행률에 **실제 용량**이 같이 뜬다. 800MB 짜리에서 "39%" 만으로는 얼마나 남았는지
 *     감이 안 온다 — 기다릴지 말지를 정할 정보가 못 된다.
 *  2. 뷰어가 뜨기 전 화면이 **무엇을 기다리는지 말한다.** 예전엔 맨 스피너뿐이었고, debug
 *     빌드에서 Metro 가 뷰어 모듈을 번들하느라 9분이 걸리자 그대로 "무한 로딩" 으로 보였다.
 */

import { fireEvent, render, screen, within } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';

import {
  LargeVideoBubble,
  VideoSkeletonTile,
  ViewerLoading,
  formatSize,
} from '@/features/chats/components/large-video-bubble';
import { MEDIA_PROGRESS_PHASE } from '@/features/media/media-progress-store';

describe('VideoSkeletonTile · 진행률 표시', () => {
  it('좁은 말풍선 폭을 받으면 16:9 비율로 타일을 줄인다', async () => {
    await render(<VideoSkeletonTile progress={null} width={160} />);
    const style = StyleSheet.flatten(screen.getByTestId('video-skeleton-tile').props.style);
    expect(style.width).toBe(160);
    expect(style.height).toBe(90);
  });

  it('바이트가 있으면 받은 양 / 전체 를 함께 보여 준다', async () => {
    await render(
      <VideoSkeletonTile
        progress={{
          phase: MEDIA_PROGRESS_PHASE.downloading,
          ratio: 0.39,
          bytesDone: 312_000_000,
          bytesTotal: 798_000_000,
        }}
      />,
    );

    expect(
      screen.getByText(`${formatSize(312_000_000)} / ${formatSize(798_000_000)}`),
    ).toBeTruthy();
  });

  it('바이트를 모르면 용량 줄을 만들지 않는다', async () => {
    // 단계 전환 중에는 bytesDone/bytesTotal 이 지워질 수 있다 — 그때 "0B / 0B" 같은
    // 엉뚱한 문구가 뜨면 안 된다.
    await render(
      <VideoSkeletonTile progress={{ phase: MEDIA_PROGRESS_PHASE.decrypting, ratio: null }} />,
    );

    expect(screen.queryByText(/\//)).toBeNull();
  });

  it('진행 중이 아니면 재생 버튼만 그린다', async () => {
    await render(<VideoSkeletonTile progress={null} />);

    expect(screen.getByText('▶')).toBeTruthy();
  });
});

describe('뷰어 준비 화면', () => {
  const payload = {
    v: 2,
    kind: 'media_ref',
    media_id: 'abc123',
    name: '여행영상.mp4',
    mime: 'video/mp4',
    size: 798_000_000,
    chunk_size: 16 * 1024 * 1024,
    chunk_count: 48,
    file_key: 'AAAA',
  } as unknown as Parameters<typeof LargeVideoBubble>[0]['payload'];

  it('무엇을 여는 중인지 · 얼마나 큰지 함께 보여 준다', async () => {
    // 검은 화면에 스피너만 있으면 무엇을 눌렀는지조차 사라져, 기다리는 사람은
    // 잘못 눌렀는지부터 의심하게 된다. 이름과 용량이 그 기다림의 근거다.
    // 말풍선을 통해 열면 jest 에서는 동적 import 가 곧바로 실패해 실패 화면으로
    // 넘어가 버린다(아래 테스트가 그 경로를 따로 덮는다). 로딩 화면 자체의 내용은
    // 컴포넌트를 직접 그려서 본다.
    await render(<ViewerLoading payload={payload} />);

    const loading = within(screen.getByTestId('large-video-viewer-loading'));
    expect(loading.getByText('Opening video')).toBeTruthy();
    expect(loading.getByText('여행영상.mp4')).toBeTruthy();
    expect(loading.getByText(formatSize(798_000_000))).toBeTruthy();
  });

  it('뷰어를 못 불러오면 막다른 길 대신 다시 시도를 준다', async () => {
    // jest 환경에서는 동적 import 가 항상 실패한다(--experimental-vm-modules 없음).
    // 덕분에 실패 경로를 실제로 태울 수 있다 — 예전엔 `.catch()` 가 없어 이 실패가
    // 아무 데도 안 잡히고 스피너만 영원히 남았다.
    await render(<LargeVideoBubble payload={payload} mine={false} />);

    fireEvent.press(screen.getByTestId('large-video-bubble'));

    const failed = within(await screen.findByTestId('large-video-viewer-failed'));
    expect(failed.getByText("Couldn't open the video")).toBeTruthy();
    expect(screen.getByTestId('large-video-viewer-retry')).toBeTruthy();
  });
});

describe('큰 동영상 말풍선 · 미리보기 (2026-10-21 · 일반채팅)', () => {
  const base = {
    v: 2,
    kind: 'media_ref',
    media_id: 'abc124',
    name: '1000000022.mp4',
    mime: 'video/mp4',
    size: 70_600_000,
    chunk_size: 16 * 1024 * 1024,
    chunk_count: 5,
    file_key: 'AAAA',
    duration_ms: 14_000,
    preview: { thumb: 'AQID', width: 1280, height: 720 },
  } as unknown as Parameters<typeof LargeVideoBubble>[0]['payload'];

  it('일반채팅은 작은 동영상처럼 포스터 + "0:14 · 크기" 칩을 그리고 파일명 줄은 없다', async () => {
    await render(<LargeVideoBubble payload={base} mine={false} showPreview />);
    expect(screen.getByTestId('large-video-poster')).toBeTruthy();
    expect(screen.getByTestId('large-video-meta').props.children).toBe(
      `0:14 · ${formatSize(70_600_000)}`,
    );
    expect(screen.queryByText('1000000022.mp4')).toBeNull();
  });

  it('비밀채팅(showPreview 없음)은 봉투에 미리보기가 와도 예전 카드 그대로다', async () => {
    await render(<LargeVideoBubble payload={base} mine={false} />);
    expect(screen.queryByTestId('large-video-poster')).toBeNull();
    expect(screen.queryByTestId('large-video-meta')).toBeNull();
    expect(screen.getByText('1000000022.mp4')).toBeTruthy();
  });

  it('미리보기 칸이 없는 옛 봉투는 일반채팅에서도 예전 카드다', async () => {
    const { duration_ms: _d, preview: _p, ...old } = base as unknown as Record<string, unknown>;
    await render(
      <LargeVideoBubble
        payload={old as unknown as Parameters<typeof LargeVideoBubble>[0]['payload']}
        mine={false}
        showPreview
      />,
    );
    expect(screen.queryByTestId('large-video-meta')).toBeNull();
    expect(screen.getByText('1000000022.mp4')).toBeTruthy();
  });
});
