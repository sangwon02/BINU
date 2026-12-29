/**
 * "내 메시지 잠금"(동시 접속 요구) 설정 훅.
 *
 * ⚠️ 이 기능에서 가장 나쁜 상태는 "켠 줄 알았는데 서버엔 안 켜져 있는" 것이다. 화면이
 * 켜졌다고 말하는데 실제로는 상대가 언제든 읽을 수 있으면, 사용자는 있지도 않은
 * 방어를 믿고 대화한다. 그래서 (1) 방에 들어올 때 서버 값으로 맞추고 (2) PUT 이
 * 실패하면 낙관적 반영을 되돌린다 — 두 규율을 여기서 고정한다.
 */

import { act, renderHook, waitFor } from '@testing-library/react-native';
import { Alert } from 'react-native';

import { apiClient } from '@/api/client';
import { useCopresenceStore } from '@/features/chats/copresence-lock-store';
import { useCopresenceSetting } from '@/features/chats/use-copresence-setting';

const ROOM = 'r_aaaaaaaaaaaaaaaa';

beforeEach(() => {
  useCopresenceStore.setState({ mine: {}, peerRequires: {} });
  jest.restoreAllMocks();
  jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
});

describe('useCopresenceSetting', () => {
  it('방에 들어오면 서버 값으로 맞춘다', async () => {
    jest.spyOn(apiClient, 'request').mockResolvedValue({ copresence_required: true } as never);

    const { result } = await renderHook(() => useCopresenceSetting(ROOM));

    await waitFor(() => expect(result.current.required).toBe(true));
  });

  it('조회가 실패해도 로컬 값을 임의로 끄지 않는다', async () => {
    useCopresenceStore.getState().setMine(ROOM, true);
    jest.spyOn(apiClient, 'request').mockRejectedValue(new Error('offline'));

    const { result } = await renderHook(() => useCopresenceSetting(ROOM));

    // 서버 강제는 그대로 살아 있다 — 화면만 이전 값을 유지한다. 여기서 false 로
    // 덮으면 실제로 켜진 방이 꺼진 것처럼 보인다.
    await waitFor(() => expect(result.current.required).toBe(true));
  });

  it('토글은 낙관적으로 반영하고 PUT 실패 시 되돌린다', async () => {
    const request = jest
      .spyOn(apiClient, 'request')
      .mockResolvedValueOnce({ copresence_required: false } as never)
      .mockRejectedValueOnce(new Error('500'));

    const { result } = await renderHook(() => useCopresenceSetting(ROOM));
    await waitFor(() => expect(result.current.required).toBe(false));

    act(() => result.current.toggle());

    // 되돌아와야 한다 — 서버가 거부한 설정이 켜진 채로 남으면 안 된다.
    await waitFor(() => expect(useCopresenceStore.getState().mine[ROOM]).toBe(false));
    // peer 축 경로여야 한다. 방 축은 P2-CD 이후 410 Gone 이라 이 토글이 항상
    // 실패했다 — "내 메시지 잠금" 을 켤 방법 자체가 없었다 (2026-08-06).
    expect(request).toHaveBeenCalledWith(
      `/peers/${ROOM}/copresence`,
      expect.objectContaining({ method: 'PUT', body: { required: true } }),
    );
  });
});
