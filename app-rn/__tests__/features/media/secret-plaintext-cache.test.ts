/**
 * 비밀방 미디어 평문의 **RAM 방-수명 캐시** — 수명과 폐기 규율.
 *
 * ⚠️ 배경 (2026-08-18): 비밀방 미디어는 뷰어를 닫을 때마다 임시 파일이 지워지고,
 * 다시 누르면 CDN 재다운로드 + 재복호가 처음부터 돌았다(사용자 제보). 복호된
 * 바이트를 방 수명만큼 RAM 에 들고 있으면 다시 열 때 즉시 뜬다.
 *
 * 이 캐시의 **존재 이유가 곧 위험**이다 — 평문이 RAM 에 더 오래 산다. 그래서
 * 이 스위트가 지키는 것은 "빠른가" 가 아니라 **제때 확실히 지워지는가** 이다.
 * 버리는 모든 경로에서 `bytes.fill(0)` 이 실제로 일어나야 한다. 참조만 끊고
 * 배열을 살려 두면 GC 전까지 평문이 힙에 그대로 남는다.
 */

import { useSecretPlaintextCache } from '@/features/media/secret-plaintext-cache';

function entry(conversationId: string, fill = 7) {
  return {
    conversationId,
    bytes: new Uint8Array([fill, fill, fill]),
    contentType: 'image/jpeg',
  };
}

beforeEach(() => {
  useSecretPlaintextCache.setState({ entries: new Map(), version: 0 });
});

describe('보관', () => {
  it('넣은 것을 그대로 돌려준다', () => {
    const store = useSecretPlaintextCache.getState();
    store.put('aa', entry('sd_room1'));

    const got = useSecretPlaintextCache.getState().get('aa');
    expect(got?.contentType).toBe('image/jpeg');
    expect(Array.from(got?.bytes ?? [])).toEqual([7, 7, 7]);
  });

  it('없는 키는 undefined — 미스는 그냥 받으면 된다', () => {
    expect(useSecretPlaintextCache.getState().get('nope')).toBeUndefined();
  });

  it('빈 키는 저장하지 않는다', () => {
    useSecretPlaintextCache.getState().put('', entry('sd_room1'));
    expect(useSecretPlaintextCache.getState().entries.size).toBe(0);
  });
});

describe('폐기 — 평문이 실제로 0 이 되는가', () => {
  it('remove 는 바이트를 0 으로 덮는다', () => {
    const e = entry('sd_room1');
    useSecretPlaintextCache.getState().put('aa', e);

    useSecretPlaintextCache.getState().remove('aa');

    expect(useSecretPlaintextCache.getState().get('aa')).toBeUndefined();
    // 회귀 지점: 참조만 끊으면 이 배열은 [7,7,7] 그대로 힙에 남는다.
    expect(Array.from(e.bytes)).toEqual([0, 0, 0]);
  });

  it('같은 키에 덮어쓰면 옛 평문부터 지운다', () => {
    const old = entry('sd_room1', 7);
    useSecretPlaintextCache.getState().put('aa', old);

    useSecretPlaintextCache.getState().put('aa', entry('sd_room1', 9));

    expect(Array.from(old.bytes)).toEqual([0, 0, 0]);
    expect(Array.from(useSecretPlaintextCache.getState().get('aa')?.bytes ?? [])).toEqual([
      9, 9, 9,
    ]);
  });

  it('clearConversation 은 그 방만 지운다 — 다른 방은 살아 있다', () => {
    const mine = entry('sd_room1');
    const other = entry('sd_room2', 3);
    const store = useSecretPlaintextCache.getState();
    store.put('aa', mine);
    store.put('bb', other);

    useSecretPlaintextCache.getState().clearConversation('sd_room1');

    expect(useSecretPlaintextCache.getState().get('aa')).toBeUndefined();
    expect(Array.from(mine.bytes)).toEqual([0, 0, 0]);
    // 다른 방까지 지우면 그 방에서 보던 미디어가 이유 없이 다시 로딩된다.
    expect(Array.from(other.bytes)).toEqual([3, 3, 3]);
    expect(useSecretPlaintextCache.getState().get('bb')).toBeDefined();
  });

  it('clearAll 은 전부 0 으로 덮는다 (로그아웃 · 모듈 분리)', () => {
    const a = entry('sd_room1');
    const b = entry('sd_room2', 3);
    const store = useSecretPlaintextCache.getState();
    store.put('aa', a);
    store.put('bb', b);

    useSecretPlaintextCache.getState().clearAll();

    expect(useSecretPlaintextCache.getState().entries.size).toBe(0);
    expect(Array.from(a.bytes)).toEqual([0, 0, 0]);
    expect(Array.from(b.bytes)).toEqual([0, 0, 0]);
  });

  it('해당 방이 없으면 상태를 건드리지 않는다 (불필요한 재렌더 방지)', () => {
    useSecretPlaintextCache.getState().put('aa', entry('sd_room1'));
    const before = useSecretPlaintextCache.getState().version;

    useSecretPlaintextCache.getState().clearConversation('sd_없는방');

    expect(useSecretPlaintextCache.getState().version).toBe(before);
  });
});

describe('버전', () => {
  it('바뀔 때마다 오른다 — 구독자가 다시 그린다', () => {
    const v0 = useSecretPlaintextCache.getState().version;
    useSecretPlaintextCache.getState().put('aa', entry('sd_room1'));
    const v1 = useSecretPlaintextCache.getState().version;
    useSecretPlaintextCache.getState().remove('aa');
    const v2 = useSecretPlaintextCache.getState().version;

    expect(v1).toBeGreaterThan(v0);
    expect(v2).toBeGreaterThan(v1);
  });
});
