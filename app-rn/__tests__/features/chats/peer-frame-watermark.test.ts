/**
 * 옛 세션의 잔재 프레임이 **멀쩡한 1:1 세션을 부수지 않는다** (2026-10-21 · 에뮬 오프라인 수신 실측).
 *
 * 아이폰17 → 안드로이드 쪽에 10/20 의 SKDM 두 개가 NO-ACK 로 남아 있었다. 안드로이드가
 * 오프라인에서 돌아올 때마다 그 둘이 먼저 와서 "세션이 깨졌다" 로 양쪽 세션을 버리게 했고,
 * 바로 뒤의 1:1 메시지는 세션이 없어 영구 복호 불가가 됐다.
 */

const mockSecure = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: async (k: string) => mockSecure.get(k) ?? null,
  setItemAsync: async (k: string, v: string) => {
    mockSecure.set(k, v);
  },
}));

import {
  __resetPeerFrameWatermark,
  isOlderThanOpened,
  noteFrameOpened,
} from '@/features/chats/peer-frame-watermark';

beforeEach(() => {
  mockSecure.clear();
  __resetPeerFrameWatermark();
});

describe('peer-frame-watermark', () => {
  it('이미 연 프레임보다 먼저 봉인된 프레임만 잔재로 본다', async () => {
    noteFrameOpened('me', 'normal', 'bob', 2_000_000);
    await expect(isOlderThanOpened('me', 'normal', 'bob', 1_000_000)).resolves.toBe(true);
    await expect(isOlderThanOpened('me', 'normal', 'bob', 2_000_000)).resolves.toBe(false);
    await expect(isOlderThanOpened('me', 'normal', 'bob', 3_000_000)).resolves.toBe(false);
  });

  it('기록이 없거나 시각을 모르면 잔재로 보지 않는다 — 예전처럼 리셋한다', async () => {
    await expect(isOlderThanOpened('me', 'normal', 'bob', 1_000_000)).resolves.toBe(false);
    noteFrameOpened('me', 'normal', 'bob', 2_000_000);
    await expect(isOlderThanOpened('me', 'normal', 'bob', 0)).resolves.toBe(false);
    await expect(isOlderThanOpened('me', 'normal', 'bob', Number.NaN)).resolves.toBe(false);
  });

  it('정상 세션과 비밀 세션, 상대, 내 계정은 따로 센다', async () => {
    noteFrameOpened('me', 'normal', 'bob', 2_000_000);
    await expect(isOlderThanOpened('me', 'secret', 'bob', 1_000_000)).resolves.toBe(false);
    await expect(isOlderThanOpened('me', 'normal', 'carol', 1_000_000)).resolves.toBe(false);
    await expect(isOlderThanOpened('other', 'normal', 'bob', 1_000_000)).resolves.toBe(false);
  });

  it('앱을 다시 켜도 남는다 — 옛 프레임은 재접속 직후 맨 먼저 온다', async () => {
    noteFrameOpened('me', 'normal', 'bob', 2_000_000);
    await Promise.resolve();
    __resetPeerFrameWatermark(); // 재시작
    await expect(isOlderThanOpened('me', 'normal', 'bob', 1_000_000)).resolves.toBe(true);
  });

  it('30초 안의 작은 전진은 저장소에 쓰지 않는다 — 메시지마다 쓰지 않게', async () => {
    noteFrameOpened('me', 'normal', 'bob', 2_000_000);
    noteFrameOpened('me', 'normal', 'bob', 2_010_000);
    await Promise.resolve();
    expect(mockSecure.get('peer_last_open.me.normal.bob')).toBe('2000000');
    noteFrameOpened('me', 'normal', 'bob', 2_040_000);
    await Promise.resolve();
    expect(mockSecure.get('peer_last_open.me.normal.bob')).toBe('2040000');
  });
});
