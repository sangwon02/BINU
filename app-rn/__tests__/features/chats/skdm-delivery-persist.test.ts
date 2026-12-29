/**
 * 내 sender key 를 받은 사람 기록은 **앱을 다시 켜도 남는다** (2026-10-21 · 실기기 S22).
 *
 * 예전엔 메모리에만 있어, 재시작하면 "지금 멤버는 다 받았다" 고 가정했다. 그 사이 남이 초대한
 * 사람도 섞여 있어서 그 사람은 내 키를 영영 못 받았고, 내 메시지는 키 없이 쌓였다가 영구 복호
 * 불가가 됐다.
 */

const mockSecure = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: async (k: string) => mockSecure.get(k) ?? null,
  setItemAsync: async (k: string, v: string) => {
    mockSecure.set(k, v);
  },
  deleteItemAsync: async (k: string) => {
    mockSecure.delete(k);
  },
}));

import {
  __resetSkdmDeliveryTracking,
  clearSkdmDeliveryRecords,
  createSkdmDelivered,
  forgetSkdmDelivery,
  loadSkdmDelivered,
  persistSkdmDelivered,
  seedSkdmDelivered,
} from '@/features/chats/skdm-delivery-tracker';

const G = 'g_' + 'a'.repeat(64);
const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  mockSecure.clear();
  __resetSkdmDeliveryTracking();
});

it('재시작(메모리 초기화) 뒤에도 기록을 되살린다', async () => {
  const set = createSkdmDelivered(G);
  set.add('bob');
  set.add('carol');
  persistSkdmDelivered(G);
  await flush();

  __resetSkdmDeliveryTracking(); // 앱 재시작
  const loaded = await loadSkdmDelivered(G);
  expect([...(loaded ?? [])].sort()).toEqual(['bob', 'carol']);
});

it('기록이 없으면 undefined — 이 버전 이전 설치는 예전 가정으로 시작한다', async () => {
  await expect(loadSkdmDelivered(G)).resolves.toBeUndefined();
});

it('메모리에 안 올라온 상태에서 나간 사람도 저장 기록에서 지운다 (재초대 때 다시 받도록)', async () => {
  const set = createSkdmDelivered(G);
  set.add('bob');
  set.add('carol');
  persistSkdmDelivered(G);
  await flush();
  __resetSkdmDeliveryTracking();

  forgetSkdmDelivery(G, 'bob');
  await flush();
  await flush();

  expect(JSON.parse(mockSecure.get(`skdm_delivered.${G}`) ?? '[]')).toEqual(['carol']);
});

/**
 * 회귀 (2026-10-21 · 에뮬 실측): 오프라인에서 돌아오면 밀린 나감 신호가 한꺼번에 재생된다. 같은 방의
 * 두 번째 나감이 첫 번째의 저장소 읽기가 끝나기 전에 와서 "기록 없음" 으로 넘어갔고, 그 사람은 받은
 * 사람으로 남아 다시 초대된 뒤 내 메시지를 못 열었다.
 */
it('같은 순간에 두 사람이 나가도(읽는 중) 둘 다 기록에서 지운다', async () => {
  const set = createSkdmDelivered(G);
  for (const id of ['bob', 'carol', 'dave']) set.add(id);
  persistSkdmDelivered(G);
  await flush();
  __resetSkdmDeliveryTracking(); // 오프라인 중 재시작

  forgetSkdmDelivery(G, 'bob');
  forgetSkdmDelivery(G, 'carol');
  await flush();
  await flush();

  expect([...((await loadSkdmDelivered(G)) ?? [])]).toEqual(['dave']);
  __resetSkdmDeliveryTracking();
  expect([...((await loadSkdmDelivered(G)) ?? [])]).toEqual(['dave']);
});

it('기록이 없던 동안 나간 사람은 나중에 "이미 받았다" 로 시드하지 않는다 (재시작해도)', async () => {
  forgetSkdmDelivery(G, 'bob');
  await flush();
  await flush();
  __resetSkdmDeliveryTracking(); // 그 사이 재시작

  const known = await seedSkdmDelivered(G, ['bob', 'carol']);
  expect([...known]).toEqual(['carol']);
  // 시드한 뒤에는 남겨 둔 목록을 비운다 — 그 다음 나감은 기록에서 직접 지운다.
  __resetSkdmDeliveryTracking();
  expect([...((await loadSkdmDelivered(G)) ?? [])]).toEqual(['carol']);
  expect(mockSecure.get('skdm_left.' + G)).toBe('[]');
});

/** 다른 계정 로그인 (2026-10-21): 이전 계정의 단톡 id · 멤버 이름이 보안 저장소에 남지 않게. */
it('계정 전환 정리는 메모리에 안 올라온 그룹의 기록까지 지운다', async () => {
  const OTHER = 'sg_' + 'b'.repeat(64);
  createSkdmDelivered(G).add('bob');
  persistSkdmDelivered(G);
  mockSecure.set(`skdm_delivered.${OTHER}`, JSON.stringify(['carol']));
  mockSecure.set(`skdm_left.${OTHER}`, JSON.stringify(['dave']));
  await flush();

  await clearSkdmDeliveryRecords([OTHER]);

  expect(mockSecure.size).toBe(0);
  expect(await loadSkdmDelivered(G)).toBeUndefined();
});
