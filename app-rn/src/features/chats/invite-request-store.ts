import { create } from 'zustand';

/**
 * 참여자 화면 → `Invite Members` 화면에서 고른 사람들 → 채팅방이 실제로 초대 — 한 번 쓰고 버리는 요청.
 *
 * 초대는 **채팅방이 가진 암호 세션**으로만 할 수 있다(방 키를 새 멤버에게 봉인해 보내는
 * `inviteMember` 가 스레드 훅 안에 있다). 고르는 화면에서 같은 세션을 하나 더 열면 키 상태가
 * 두 벌이 된다. 그래서 고르는 화면은 고른 사람만 남기고 방으로 돌아가고, 방이 그 요청을 받아
 * 한 명씩 초대한다(2026-11-03 · Figma 3593:40379).
 *
 * 메모리에만 둔다 — 앱을 껐다 켜면 사라져야 맞는 요청이다.
 */
export interface InvitePerson {
  /** 멤버 식별자 — 서버 · 키 봉인 상대가 모두 username 을 쓴다(user_id 아님). */
  username: string;
  nickname: string;
}

interface InviteRequestState {
  /** 초대할 방 id. 없으면 null. */
  roomId: string | null;
  people: readonly InvitePerson[];
  request(roomId: string, people: readonly InvitePerson[]): void;
  /** 이 방의 요청이면 지우고 고른 사람들을 돌려준다. 다른 방 요청이면 null(그대로 둔다). */
  consume(roomId: string): readonly InvitePerson[] | null;
}

export const useInviteRequestStore = create<InviteRequestState>((set, get) => ({
  roomId: null,
  people: [],
  request: (roomId, people) => set({ roomId, people }),
  consume: (roomId) => {
    const state = get();
    if (state.roomId !== roomId) return null;
    set({ roomId: null, people: [] });
    return state.people;
  },
}));
