/**
 * 친구 프로필의 모듈 배지 — **상대** 모듈 상태를 그린다.
 *
 * ⚠️ 회귀 방어: 예전엔 배지가 `secretAvailable`(= **내** 모듈이 준비됐는가)로 그려졌다.
 * 그래서 내 모듈만 붙어 있으면 상대가 자석을 떼도 프로필은 계속 "모듈 연결됨" 이었고,
 * 아무리 기다려도 바뀌지 않았다. 두 값은 서로 다른 축이다.
 */

import { peerModuleBadge } from '@/features/friends/components/friend-profile-view';
import { useLanguageStore } from '@/features/i18n/language-store';
import {
  PEER_MODULE_DISPLAY,
  PEER_MODULE_SCOPE,
  PEER_MODULE_STATE,
  readPeerModuleDeviceState,
  reducePeerModulePresence,
  type PeerModulePresenceMap,
} from '@/features/module/option-b/peer-module-presence';

const BOB = 'bob';
// P2-CD Step 6 · roomIds → peerIds 재배선: 이벤트에는 방이 아니라 상대 user id 가 실린다.
const ME = 'me';

describe('readPeerModuleDeviceState — 방 없이 기기 단위만 읽는다', () => {
  it('신호를 못 받았으면 unknown', () => {
    expect(readPeerModuleDeviceState({}, BOB)).toBe(PEER_MODULE_STATE.unknown);
  });

  it('자석을 떼면 detached, 다시 붙이면 attached', () => {
    let map: PeerModulePresenceMap = {};
    map = reducePeerModulePresence(map, {
      authorId: BOB,
      peerIds: [ME],
      attached: false,
      scope: PEER_MODULE_SCOPE.device,
    });
    expect(readPeerModuleDeviceState(map, BOB)).toBe(PEER_MODULE_STATE.detached);

    map = reducePeerModulePresence(map, {
      authorId: BOB,
      peerIds: [ME],
      attached: true,
      scope: PEER_MODULE_SCOPE.device,
    });
    expect(readPeerModuleDeviceState(map, BOB)).toBe(PEER_MODULE_STATE.attached);
  });

  it('방 단위(동시 접속) 신호는 기기 판정을 바꾸지 않는다', () => {
    const map = reducePeerModulePresence(
      {},
      {
        authorId: BOB,
        peerIds: [ME],
        attached: false,
        scope: PEER_MODULE_SCOPE.room,
      },
    );
    // 그 방에서 잠깐 나간 것뿐 — 프로필에서 "모듈 해제됨" 이라고 하면 거짓말이다.
    expect(readPeerModuleDeviceState(map, BOB)).toBe(PEER_MODULE_STATE.unknown);
  });

  it('빈 authorId 는 unknown', () => {
    expect(readPeerModuleDeviceState({}, '')).toBe(PEER_MODULE_STATE.unknown);
  });
});

describe('peerModuleBadge — 연결됨/해제됨/알 수 없음 세 가지', () => {
  const CONNECTED = { label: 'Module connected', display: PEER_MODULE_DISPLAY.connected };
  const RELEASED = { label: 'Module disconnected', display: PEER_MODULE_DISPLAY.disconnected };
  const UNKNOWN = { label: 'Module status unknown', display: PEER_MODULE_DISPLAY.unknown };

  it('한국어 모드 배지 문구는 예전 그대로다', () => {
    useLanguageStore.setState({ language: 'ko' });
    try {
      expect(peerModuleBadge(PEER_MODULE_STATE.attached, true).label).toBe('모듈 연결됨');
      expect(peerModuleBadge(PEER_MODULE_STATE.detached, true).label).toBe('모듈 해제됨');
      expect(peerModuleBadge(PEER_MODULE_STATE.unknown, true).label).toBe('모듈 상태 알 수 없음');
    } finally {
      useLanguageStore.setState({ language: 'en' });
    }
  });

  it('모듈이 붙어 있고 상대도 접속 중이면 연결됨', () => {
    expect(peerModuleBadge(PEER_MODULE_STATE.attached, true)).toEqual(CONNECTED);
  });

  it('자석을 떼면 해제됨 (오프라인이 돼도 마지막 관측 그대로)', () => {
    expect(peerModuleBadge(PEER_MODULE_STATE.detached, true)).toEqual(RELEASED);
    expect(peerModuleBadge(PEER_MODULE_STATE.detached, false)).toEqual(RELEASED);
  });

  it('상대가 앱을 끄면 마지막 신호가 attached 여도 연결됨이 아니다', () => {
    // 앱이 꺼져 있으면 모듈이 붙어 있든 그 모듈로 아무것도 못 하고, 그 사이 자석을
    // 뗐는지 알 방법도 없다 — "해제됨" 이라 단정하지 않고 "알 수 없음" 이다.
    expect(peerModuleBadge(PEER_MODULE_STATE.attached, false)).toEqual(UNKNOWN);
  });

  it('아직 신호를 못 받았으면 "알 수 없음" 이라고 말한다 (해제됨이라 단정하지 않는다)', () => {
    // 회귀 방어: 예전엔 unknown 을 "모듈 해제됨" 으로 접었다. 이 스토어는 앱을 켤 때마다
    // 비어 있어서, 앱을 막 켠 직후 모든 친구가 "상대가 방금 자석을 뗐다" 로 보였다 —
    // 우리가 관측한 적 없는 사실이다.
    expect(peerModuleBadge(PEER_MODULE_STATE.unknown, true)).toEqual(UNKNOWN);
    expect(peerModuleBadge(PEER_MODULE_STATE.unknown, false)).toEqual(UNKNOWN);
  });

  it('fail-closed 는 유지 — 확실히 붙었을 때 말고는 절대 연결됨이 아니다', () => {
    for (const state of [
      PEER_MODULE_STATE.attached,
      PEER_MODULE_STATE.detached,
      PEER_MODULE_STATE.unknown,
    ]) {
      for (const online of [true, false]) {
        const badge = peerModuleBadge(state, online);
        expect([CONNECTED, RELEASED, UNKNOWN]).toContainEqual(badge);
        if (badge.display === PEER_MODULE_DISPLAY.connected) {
          expect(state).toBe(PEER_MODULE_STATE.attached);
          expect(online).toBe(true);
        }
      }
    }
  });
});
