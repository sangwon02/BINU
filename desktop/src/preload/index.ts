/** 화면이 쓸 수 있는 명령은 이것뿐이다(contextIsolation · sandbox). */

import { contextBridge, ipcRenderer, webUtils } from 'electron';

import type {
  PcFriend,
  PcFriendRequest,
  PcMessage,
  PcPerson,
  PcProfile,
  PcSnapshot,
  PcTyper,
} from '../engine/engine';
import type { PcFound } from '../engine/find';
import type { TranslateLang } from '../engine/translate-lang';

const listen = (channel: string, cb: (arg: string) => void) => {
  const handler = (_e: unknown, arg: string) => cb(arg);
  ipcRenderer.on(channel, handler);
  return () => {
    ipcRenderer.removeListener(channel, handler);
  };
};

const api = {
  snapshot: (): Promise<PcSnapshot> => ipcRenderer.invoke('pc:snapshot'),
  pair: (): Promise<void> => ipcRenderer.invoke('pc:pair'),
  messages: (room: string): Promise<PcMessage[]> => ipcRenderer.invoke('pc:messages', room),
  /** 대화 찾기 — 방 이름 · 글. 방마다 하나. */
  find: (q: string): Promise<PcFound[]> => ipcRenderer.invoke('pc:find', q),
  /** ttl = 사라지는 메시지 초(0 이면 안 사라진다). */
  send: (room: string, text: string, ttl = 0): Promise<void> =>
    ipcRenderer.invoke('pc:send', room, text, ttl),
  /** 사진 · 동영상 · 파일 고르기 → 보내기. 못 보낸 것의 이유 목록 · 보낸 수. */
  pickMedia: (room: string, ttl: number): Promise<{ problems: string[]; sent: number }> =>
    ipcRenderer.invoke('pc:pick-media', room, ttl),
  dropMedia: (
    room: string,
    files: File[],
    ttl: number,
  ): Promise<{ problems: string[]; sent: number }> =>
    ipcRenderer.invoke(
      'pc:drop-media',
      room,
      files.map((f) => webUtils.getPathForFile(f)),
      ttl,
    ),
  /** 사진 · 동영상 · 파일 저장 — 저장 창을 띄운다. */
  saveMedia: (room: string, id: string): Promise<'saved' | 'canceled' | 'failed'> =>
    ipcRenderer.invoke('pc:save-media', room, id),
  react: (room: string, id: string, emoji: string): Promise<void> =>
    ipcRenderer.invoke('pc:react', room, id, emoji),
  /** 지우기 — everyone 이 아니면 이 PC 에서만. */
  remove: (room: string, id: string, from: string, everyone: boolean): Promise<void> =>
    ipcRenderer.invoke('pc:delete', room, id, from, everyone),
  /** 꾸민 아바타 조합(아이디 소문자 → 조합). 없는 사람은 빠진다. */
  recipes: (users: string[]): Promise<Record<string, unknown>> =>
    ipcRenderer.invoke('pc:recipes', users),
  /** 보고 있는 방(null = 닫았다). */
  read: (room: string | null): Promise<void> => ipcRenderer.invoke('pc:read', room),
  unlink: (): Promise<void> => ipcRenderer.invoke('pc:unlink'),
  copyQr: (): Promise<void> => ipcRenderer.invoke('pc:copy-qr'),
  friends: (): Promise<PcFriend[]> => ipcRenderer.invoke('pc:friends'),
  search: (q: string): Promise<PcPerson[]> => ipcRenderer.invoke('pc:search', q),
  requests: (): Promise<PcFriendRequest[]> => ipcRenderer.invoke('pc:requests'),
  addFriend: (username: string): Promise<boolean> => ipcRenderer.invoke('pc:add-friend', username),
  acceptFriend: (requestId: string): Promise<boolean> =>
    ipcRenderer.invoke('pc:accept-friend', requestId),
  mute: (room: string, on: boolean): Promise<void> => ipcRenderer.invoke('pc:mute', room, on),
  /** 이 PC 의 목록에서만 맨 위에 고정. */
  pin: (room: string, on: boolean): Promise<void> => ipcRenderer.invoke('pc:pin', room, on),
  /** 이 PC 의 알림(popup) · 알림 소리(sound) 켜기 · 끄기. */
  setAlerts: (kind: 'popup' | 'sound', on: boolean): Promise<void> =>
    ipcRenderer.invoke('pc:alerts', kind, on),
  /** 이 PC 에서만 대화 지우기. */
  clearRoom: (room: string): Promise<void> => ipcRenderer.invoke('pc:clear-room', room),
  leaveRoom: (room: string): Promise<void> => ipcRenderer.invoke('pc:leave-room', room),
  /** 만든 방의 id. 내 휴대폰 앱이 열리면 실제로 생긴다. */
  createGroup: (title: string, members: string[]): Promise<string | null> =>
    ipcRenderer.invoke('pc:create-group', title, members),
  invite: (room: string, members: string[]): Promise<void> =>
    ipcRenderer.invoke('pc:invite', room, members),
  /** 방 이름 · 설명(방장 · 부방장만). */
  setGroupInfo: (room: string, title: string | null, description: string): Promise<boolean> =>
    ipcRenderer.invoke('pc:group-info', room, title, description),
  /** 이 방에서 지금 쓰는 사람들 · 내가 쓰는 중인지 알리기. */
  typers: (room: string): Promise<PcTyper[]> => ipcRenderer.invoke('pc:typers', room),
  typing: (room: string, on: boolean): Promise<void> => ipcRenderer.invoke('pc:typing', room, on),
  onTyping: (cb: (room: string) => void) => listen('pc:typing-changed', cb),
  /** 콕 찌르기 — 'sent' · 이미 열린 방의 id · null(못 했다). */
  poke: (username: string): Promise<string | null> => ipcRenderer.invoke('pc:poke', username),
  /** 받은 콕에 반응(null = 되찌르기) → 열린 방의 id. */
  pokeReact: (pokeId: string, text: string | null): Promise<string | null> =>
    ipcRenderer.invoke('pc:poke-react', pokeId, text),
  pokeDismiss: (pokeId: string): Promise<void> => ipcRenderer.invoke('pc:poke-dismiss', pokeId),
  /** 콕 채팅에 한 통(null = 다시 콕). */
  pokeSend: (room: string, text: string | null): Promise<boolean> =>
    ipcRenderer.invoke('pc:poke-send', room, text),
  pokeLeave: (room: string): Promise<boolean> => ipcRenderer.invoke('pc:poke-leave', room),
  /** 라임이(일정 잡아주기) — 방마다 켜고 끈다. 카드에 답하기(null = 넣지 않는다). */
  limeTurn: (room: string, on: boolean): Promise<void> =>
    ipcRenderer.invoke('pc:lime-turn', room, on),
  limeAnswer: (
    room: string,
    id: string,
    values: { title: string; startAt: number; place: string } | null,
  ): Promise<void> => ipcRenderer.invoke('pc:lime-answer', room, id, values),
  eventRemove: (id: string): Promise<void> => ipcRenderer.invoke('pc:event-remove', id),
  block: (username: string, on: boolean): Promise<boolean> =>
    ipcRenderer.invoke('pc:block', username, on),
  profile: (): Promise<PcProfile | null> => ipcRenderer.invoke('pc:profile'),
  /** 친구 카드의 사진(data URL). 우리 서버의 프로필 사진이 아니면 null. */
  cardPhoto: (url: string): Promise<string | null> => ipcRenderer.invoke('pc:card-photo', url),
  setNickname: (name: string): Promise<boolean> => ipcRenderer.invoke('pc:set-nickname', name),
  /** JPEG · null = 지우기. */
  setPhoto: (jpeg: Uint8Array | null): Promise<boolean> => ipcRenderer.invoke('pc:set-photo', jpeg),
  /** 번역에 더 받아야 하는 언어팩 크기(바이트) · 받기 · 옮기기(입력과 같은 길이, 못 옮기면 null). */
  translateMissing: (sources: TranslateLang[], target: TranslateLang): Promise<number> =>
    ipcRenderer.invoke('pc:translate-missing', sources, target),
  translatePrepare: (sources: TranslateLang[], target: TranslateLang): Promise<boolean> =>
    ipcRenderer.invoke('pc:translate-prepare', sources, target),
  translate: (
    texts: string[],
    source: TranslateLang,
    target: TranslateLang,
  ): Promise<string[] | null> => ipcRenderer.invoke('pc:translate', texts, source, target),
  dismissNotice: (): Promise<void> => ipcRenderer.invoke('pc:dismiss-notice'),
  /** 기본 브라우저로 연다(http · https 만). */
  openLink: (url: string): Promise<void> => ipcRenderer.invoke('pc:open-link', url),
  /** 새 버전이 있으면 받는 곳. required = 이 버전은 더 못 쓴다. */
  update: (): Promise<{ url: string; required: boolean } | null> => ipcRenderer.invoke('pc:update'),
  onChanged: (cb: () => void) => listen('pc:changed', cb),
  onRoom: (cb: (room: string) => void) => listen('pc:room', cb),
  /** 친구 · 친구 요청이 바뀌었다. */
  onFriends: (cb: () => void) => listen('pc:friends-changed', cb),
  /** 알림 소리를 낸다. */
  onSound: (cb: () => void) => listen('pc:sound', cb),
  /** 알림을 눌렀다 — 그 방을 연다. '' 이면 친구 탭. */
  onOpen: (cb: (room: string) => void) => listen('pc:open', cb),
};

export type BinuApi = typeof api;

contextBridge.exposeInMainWorld('binu', api);
