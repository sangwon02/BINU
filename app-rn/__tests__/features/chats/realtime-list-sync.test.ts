/**
 * 목록 실시간 갱신 — 어떤 WS 이벤트가 대화 목록을 다시 읽게 하는가.
 *
 * ⚠️ 회귀 방어: `conversation.created` 를 놓치면 상대가 만든 방이 **첫 메시지가 올
 * 때까지** 내 목록에 없다. 만든 쪽은 방에 들어가 보내고 있는데 받는 쪽엔 방 자체가
 * 없는 상태라, 당겨서 새로고침하기 전엔 대화가 성립하지 않는다.
 */

import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react-native';
import { createElement, type ReactNode } from 'react';

import { chatSocket } from '@/api/ws/socket-client';
import {
  CONVERSATION_LIST_EVENT_TYPES,
  useRealtimeListSync,
} from '@/features/chats/use-realtime-list-sync';

function wrapper(client: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return createElement(QueryClientProvider, { client }, children);
  };
}

describe('useRealtimeListSync', () => {
  it('방 축 이벤트를 받으면 conversations 를 무효화한다', async () => {
    const handlers = new Map<string, () => void>();
    jest.spyOn(chatSocket, 'connect').mockReturnValue(true as never);
    jest.spyOn(chatSocket, 'onType').mockImplementation(((type: string, cb: () => void) => {
      handlers.set(type, cb);
      return () => handlers.delete(type);
    }) as never);

    const client = new QueryClient();
    const invalidate = jest.spyOn(client, 'invalidateQueries');
    await renderHook(() => useRealtimeListSync(), { wrapper: wrapper(client) });

    // 방이 생겼다 — 이 한 줄이 없으면 목록은 첫 메시지까지 그 방을 모른다.
    handlers.get('conversation.created')?.();

    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['conversations'] });
  });

  it('비밀 단톡 초대도 목록 축이다 (방 안 전용 훅은 목록 화면에서 안 걸린다)', async () => {
    const handlers = new Map<string, () => void>();
    jest.spyOn(chatSocket, 'connect').mockReturnValue(true as never);
    jest.spyOn(chatSocket, 'onType').mockImplementation(((type: string, cb: () => void) => {
      handlers.set(type, cb);
      return () => handlers.delete(type);
    }) as never);

    const client = new QueryClient();
    const invalidate = jest.spyOn(client, 'invalidateQueries');
    await renderHook(() => useRealtimeListSync(), { wrapper: wrapper(client) });

    handlers.get('secret_group_invited')?.();

    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['conversations'] });
  });

  it('구독 목록에 방 생성이 반드시 포함된다', () => {
    expect(CONVERSATION_LIST_EVENT_TYPES).toContain('conversation.created');
  });

  it('언마운트하면 구독을 모두 해제한다', async () => {
    const offs: string[] = [];
    jest.spyOn(chatSocket, 'connect').mockReturnValue(true as never);
    jest.spyOn(chatSocket, 'onType').mockImplementation(((type: string) => {
      return () => offs.push(type);
    }) as never);

    const client = new QueryClient();
    const view = await renderHook(() => useRealtimeListSync(), { wrapper: wrapper(client) });
    await act(async () => {
      view.unmount();
    });

    // 재연결(ws_open) 구독도 함께 해제돼야 한다.
    //
    // 2026-08-16: `secret_group_member_left` 알림 구독을 뺐다 — 서버가 그 이벤트를
    // 보낸 적이 없어(전 소스 grep 0건) 죽은 코드였다. "OOO님이 나갔습니다" 는 이제
    // `app-leave-notice-handler` 가 실재하는 signal(room_leave)로 만든다.
    expect(offs.sort()).toEqual([...CONVERSATION_LIST_EVENT_TYPES, 'ws_open'].sort());
  });

  /**
   * ⚠️ 네트워크가 돌아왔을 때 목록이 스스로 되살아나야 한다. 이 앱은 NetInfo 를 붙이지
   * 않아 React Query 의 `refetchOnReconnect` 가 영영 돌지 않는다 — 오프라인 동안 실패한
   * 목록 쿼리가 그대로 굳어, 연결이 돌아와도 저장본만 계속 보였다(2026-07-28 제보).
   * 이미 재연결 백오프를 도는 소켓의 `ws_open` 을 그 신호로 쓴다.
   */
  it('재연결(ws_open)되면 목록을 다시 읽는다', async () => {
    const handlers = new Map<string, () => void>();
    jest.spyOn(chatSocket, 'connect').mockReturnValue(true as never);
    jest.spyOn(chatSocket, 'onType').mockImplementation(((type: string, cb: () => void) => {
      handlers.set(type, cb);
      return () => handlers.delete(type);
    }) as never);

    const client = new QueryClient();
    const invalidate = jest.spyOn(client, 'invalidateQueries');
    await renderHook(() => useRealtimeListSync(), { wrapper: wrapper(client) });

    handlers.get('ws_open')?.();

    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['conversations'] });
  });

  /**
   * 단톡 멤버 명부 (2026-10-27). 명부는 이 기기의 초대 · 강퇴 · 나가기에서만 무효화돼, 방을
   * 연 사이 남이 들인 친구 아닌 멤버의 이름이 내부 아이디로 보였다. 서버는 멤버 변경 커밋 뒤
   * `conversation.created` 를 보내고(붙어 있는 소켓에만), 끊겨 있던 동안의 변경은 재연결에서
   * 따라잡는다. 열려 있는 방만 바로 다시 받는다(`refetchType: 'active'`).
   */
  describe('단톡 멤버 명부', () => {
    const MEMBERS_PREFIX = { queryKey: ['group', 'members'], refetchType: 'active' };

    async function mount() {
      const handlers = new Map<string, () => void>();
      jest.spyOn(chatSocket, 'connect').mockReturnValue(true as never);
      jest.spyOn(chatSocket, 'onType').mockImplementation(((type: string, cb: () => void) => {
        handlers.set(type, cb);
        return () => handlers.delete(type);
      }) as never);
      const client = new QueryClient();
      const invalidate = jest.spyOn(client, 'invalidateQueries');
      await renderHook(() => useRealtimeListSync(), { wrapper: wrapper(client) });
      return { handlers, invalidate };
    }

    it('멤버 변경(conversation.created)이면 열려 있는 방의 명부를 다시 받는다', async () => {
      const { handlers, invalidate } = await mount();
      handlers.get('conversation.created')?.();
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ['conversations'] });
      expect(invalidate).toHaveBeenCalledWith(MEMBERS_PREFIX);
    });

    it('재연결(ws_open)에서도 명부를 다시 받는다 — 끊긴 동안의 변경', async () => {
      const { handlers, invalidate } = await mount();
      handlers.get('ws_open')?.();
      expect(invalidate).toHaveBeenCalledWith(MEMBERS_PREFIX);
    });

    it('다른 목록 이벤트는 명부를 건드리지 않는다', async () => {
      const { handlers, invalidate } = await mount();
      handlers.get('secret_group_invited')?.();
      handlers.get('secret_group_blast')?.();
      expect(invalidate).not.toHaveBeenCalledWith(MEMBERS_PREFIX);
    });

    it('열려 있는 방의 명부만 바로 다시 받는다', async () => {
      const handlers = new Map<string, () => void>();
      jest.spyOn(chatSocket, 'connect').mockReturnValue(true as never);
      jest.spyOn(chatSocket, 'onType').mockImplementation(((type: string, cb: () => void) => {
        handlers.set(type, cb);
        return () => handlers.delete(type);
      }) as never);
      // gc 타이머가 테스트 뒤에 남지 않게 한다.
      const client = new QueryClient({
        defaultOptions: { queries: { gcTime: Infinity, retry: false } },
      });
      await renderHook(() => useRealtimeListSync(), { wrapper: wrapper(client) });

      // 열려 있는 방 = 구독 중인 명부 쿼리. 닫힌 방 = 캐시에만 남은 명부.
      const openRoom = jest.fn().mockResolvedValue([]);
      const observer = new QueryObserver(client, {
        queryKey: ['group', 'members', 'g_open'],
        queryFn: openRoom,
      });
      const off = observer.subscribe(() => undefined);
      client.setQueryData(['group', 'members', 'g_closed'], []);
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(openRoom).toHaveBeenCalledTimes(1);

      await act(async () => {
        handlers.get('ws_open')?.();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      expect(openRoom).toHaveBeenCalledTimes(2);
      expect(client.getQueryState(['group', 'members', 'g_closed'])?.isInvalidated).toBe(true);
      expect(client.getQueryState(['group', 'members', 'g_closed'])?.fetchStatus).toBe('idle');
      off();
      client.clear();
    });
  });
});
