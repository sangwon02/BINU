/**
 * 대화 목록 행의 **상대 모듈 표식** — 어느 행에 뜨는가 · 무엇으로 보이는가 · 신호가
 * 오면 바뀌는가.
 *
 * 이 레포는 컴포넌트를 렌더할 수 없다(RNTL #16). 그래서 뷰(`chats-home-view.tsx` 의
 * `RowPeerModuleFlag`)가 실제로 부르는 순수 함수 세 개를 그대로 조립해 검증한다:
 *   peerModuleRowAuthorId → readPeerModuleDeviceState → peerModuleDisplay
 */

import { peerModuleRowAuthorId, type ChatRow } from '@/features/chats/chats-model';
import {
  PEER_MODULE_DISPLAY,
  PEER_MODULE_SCOPE,
  PEER_MODULE_STATE,
  peerModuleDisplay,
  readPeerModuleDeviceState,
  usePeerModulePresenceStore,
} from '@/features/module/option-b/peer-module-presence';

type RowKey = Pick<ChatRow, 'id' | 'isSecret' | 'isSecretGroup' | 'isGroup' | 'peerUsername'>;

const row = (over: Partial<RowKey>): RowKey => ({
  id: 'bob',
  isSecret: false,
  isSecretGroup: false,
  isGroup: false,
  peerUsername: 'bob',
  ...over,
});

/** 뷰가 하는 일 그대로 — 행 → 지켜볼 상대 → 기기 판정 → 표시 분류. */
function rowDisplay(r: RowKey, peerOnline: boolean) {
  const authorId = peerModuleRowAuthorId(r);
  if (authorId === null) return null;
  const state = readPeerModuleDeviceState(usePeerModulePresenceStore.getState().presence, authorId);
  return peerModuleDisplay(state, peerOnline);
}

const detachDevice = (authorId: string) => ({
  authorId,
  peerIds: [],
  attached: false,
  scope: PEER_MODULE_SCOPE.device,
});
const attachDevice = (authorId: string) => ({
  authorId,
  peerIds: [],
  attached: true,
  scope: PEER_MODULE_SCOPE.device,
});

beforeEach(() => {
  usePeerModulePresenceStore.getState().reset();
});

describe('peerModuleRowAuthorId — 비밀 1:1 행에만 표식이 붙는다', () => {
  it('비밀 1:1 행은 상대 username 을 돌려준다', () => {
    expect(peerModuleRowAuthorId(row({ isSecret: true }))).toBe('bob');
  });

  it('일반 채팅 행에는 표식이 없다 (모듈이 관여하지 않는 대화다)', () => {
    expect(peerModuleRowAuthorId(row({ isSecret: false }))).toBeNull();
    expect(rowDisplay(row({ isSecret: false }), true)).toBeNull();
  });

  it('그룹 · 비밀 그룹 행에도 없다 ("상대 모듈" 이라는 단수가 성립하지 않는다)', () => {
    expect(peerModuleRowAuthorId(row({ isGroup: true, peerUsername: null }))).toBeNull();
    expect(
      peerModuleRowAuthorId(
        row({ id: 'sg_1', isSecret: true, isSecretGroup: true, peerUsername: null }),
      ),
    ).toBeNull();
  });

  it('peerUsername 이 없으면 conversation id 로 폴백한다 (1:1 은 id 자체가 peerUserId)', () => {
    expect(peerModuleRowAuthorId(row({ isSecret: true, peerUsername: null }))).toBe('bob');
  });

  it('빈 축이면 표식 없음 — 아무 상대나 지켜보게 두지 않는다', () => {
    expect(peerModuleRowAuthorId(row({ id: '', isSecret: true, peerUsername: null }))).toBeNull();
  });
});

describe('표시 — presence 상태별', () => {
  const secretRow = row({ isSecret: true });

  it('신호를 못 받았으면 "알 수 없음" (해제됨이라 단정하지 않는다)', () => {
    expect(rowDisplay(secretRow, true)).toBe(PEER_MODULE_DISPLAY.unknown);
  });

  it('자석을 떼면 해제됨', () => {
    usePeerModulePresenceStore.getState().apply(detachDevice('bob'));
    expect(rowDisplay(secretRow, true)).toBe(PEER_MODULE_DISPLAY.disconnected);
  });

  it('붙어 있고 상대도 접속 중이면 연결됨', () => {
    usePeerModulePresenceStore.getState().apply(attachDevice('bob'));
    expect(rowDisplay(secretRow, true)).toBe(PEER_MODULE_DISPLAY.connected);
  });

  it('붙어 있어도 상대가 오프라인이면 연결됨이 아니라 알 수 없음', () => {
    usePeerModulePresenceStore.getState().apply(attachDevice('bob'));
    expect(rowDisplay(secretRow, false)).toBe(PEER_MODULE_DISPLAY.unknown);
  });
});

describe('갱신 — 신호가 도착하면 행이 다시 그려진다', () => {
  const secretRow = row({ isSecret: true });

  it('revoke → restore 를 그대로 따라간다', () => {
    expect(rowDisplay(secretRow, true)).toBe(PEER_MODULE_DISPLAY.unknown);

    usePeerModulePresenceStore.getState().apply(detachDevice('bob'));
    expect(rowDisplay(secretRow, true)).toBe(PEER_MODULE_DISPLAY.disconnected);

    usePeerModulePresenceStore.getState().apply(attachDevice('bob'));
    expect(rowDisplay(secretRow, true)).toBe(PEER_MODULE_DISPLAY.connected);
  });

  it('신호가 오면 스토어 참조가 실제로 바뀐다 (구독자가 깨어난다)', () => {
    const before = usePeerModulePresenceStore.getState().presence;
    usePeerModulePresenceStore.getState().apply(detachDevice('bob'));
    expect(usePeerModulePresenceStore.getState().presence).not.toBe(before);
  });

  it('같은 신호가 또 와도 참조가 그대로다 (신호 폭주에 목록이 안 흔들린다)', () => {
    usePeerModulePresenceStore.getState().apply(detachDevice('bob'));
    const after = usePeerModulePresenceStore.getState().presence;
    usePeerModulePresenceStore.getState().apply(detachDevice('bob'));
    expect(usePeerModulePresenceStore.getState().presence).toBe(after);
  });

  it('다른 상대의 신호는 이 행의 셀렉터 값을 바꾸지 않는다 (행 단위 구독 범위)', () => {
    // 뷰는 행마다 usePeerModuleDeviceState(authorId) 로 문자열 하나만 고른다. 캐럴의
    // 자석 사건에 밥의 행까지 다시 그려지면 목록 전체 리렌더로 번진다.
    const bobBefore = readPeerModuleDeviceState(
      usePeerModulePresenceStore.getState().presence,
      'bob',
    );
    usePeerModulePresenceStore.getState().apply(detachDevice('carol'));
    const bobAfter = readPeerModuleDeviceState(
      usePeerModulePresenceStore.getState().presence,
      'bob',
    );
    expect(bobAfter).toBe(bobBefore);
    expect(bobAfter).toBe(PEER_MODULE_STATE.unknown);
  });

  it('동시 접속(peer 범위) 신호는 목록 표식을 흔들지 않는다', () => {
    // 방에서 잠깐 나간 것뿐인데 목록에 "모듈 해제됨" 이 뜨면 거짓 정보다 —
    // 목록은 기기 축(readPeerModuleDeviceState)만 본다.
    usePeerModulePresenceStore.getState().apply({
      authorId: 'bob',
      peerIds: ['me'],
      attached: false,
      scope: PEER_MODULE_SCOPE.room,
    });
    expect(rowDisplay(secretRow, true)).toBe(PEER_MODULE_DISPLAY.unknown);
  });
});
