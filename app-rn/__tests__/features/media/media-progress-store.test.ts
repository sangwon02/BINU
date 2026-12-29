/**
 * media-progress-store — 말풍선 링이 구독하는 진행률 스토어.
 *
 * 여기서 고정하는 것:
 *   1. 단계 전이 (받는 중 → 푸는 중) 와 ratio 클램프
 *   2. 완료/취소/언마운트 정리 — 엔트리도 취소 콜백도 남지 않는다(누수 금지)
 *   3. 실패는 엔트리를 **남긴다** (링이 '실패 · 재시도' 를 그려야 하므로)
 *   4. 손대지 않은 키의 엔트리 **참조가 유지된다** — 이게 깨지면 사진 20장 방에서
 *      한 장의 진행률이 나머지 19장을 전부 다시 그리게 된다(성능 규율의 핵심)
 *   5. 완료 뒤 늦게 온 콜백이 엔트리를 되살리지 않는다 (유령 링)
 *   6. throttle 게이트 — 2% 단위 · 100ms · **완료(1.0)는 무조건 통과**
 */

import {
  MEDIA_PROGRESS_PHASE,
  createProgressThrottle,
  mediaBlobProgressKey,
  mediaBlobSaveProgressKey,
  mediaReceiveProgressKey,
  mediaSendProgressKey,
  newMediaSendProgressKey,
  useMediaProgressStore,
} from '@/features/media/media-progress-store';

const KEY = mediaReceiveProgressKey('a'.repeat(32));

beforeEach(() => {
  useMediaProgressStore.getState().clearAll();
});

describe('media-progress-store · 단계 전이', () => {
  it('받는 중(실측) → 푸는 중(불확정) 으로 넘어간다', () => {
    const s = useMediaProgressStore.getState();
    s.start(KEY, MEDIA_PROGRESS_PHASE.downloading, { ratio: 0, bytesTotal: 1000 });
    expect(s.progressOf(KEY)).toEqual({
      phase: 'downloading',
      ratio: 0,
      bytesDone: undefined,
      bytesTotal: 1000,
    });

    s.update(KEY, { ratio: 0.42, bytesDone: 420 });
    expect(s.progressOf(KEY)?.ratio).toBeCloseTo(0.42);
    expect(s.progressOf(KEY)?.bytesDone).toBe(420);

    // 복호는 통짜 AES-GCM 1회라 진행률이 없다 — ratio: null(불확정)이 정답이다.
    s.update(KEY, { phase: MEDIA_PROGRESS_PHASE.decrypting, ratio: null });
    expect(s.progressOf(KEY)?.phase).toBe('decrypting');
    expect(s.progressOf(KEY)?.ratio).toBeNull();
  });

  it('ratio 는 [0,1] 로 조이고, 유한하지 않으면 불확정으로 떨어진다', () => {
    const s = useMediaProgressStore.getState();
    s.start(KEY, MEDIA_PROGRESS_PHASE.downloading, { ratio: -3 });
    expect(s.progressOf(KEY)?.ratio).toBe(0);
    s.update(KEY, { ratio: 7 });
    expect(s.progressOf(KEY)?.ratio).toBe(1);
    s.update(KEY, { ratio: Number.NaN });
    expect(s.progressOf(KEY)?.ratio).toBeNull();
  });
});

describe('media-progress-store · 정리', () => {
  it('clear 로 엔트리와 취소 콜백이 함께 사라진다', () => {
    const s = useMediaProgressStore.getState();
    const cancel = jest.fn();
    s.start(KEY, MEDIA_PROGRESS_PHASE.downloading, { ratio: 0 });
    s.registerCancel(KEY, cancel);
    expect(s.progressOf(KEY)?.cancellable).toBe(true);

    s.clear(KEY);
    expect(s.progressOf(KEY)).toBeNull();
    expect(useMediaProgressStore.getState().byKey.size).toBe(0);

    // 콜백까지 버려졌는지 — 지운 키로 cancel 을 불러도 아무 일이 없어야 한다.
    s.cancel(KEY);
    expect(cancel).not.toHaveBeenCalled();
  });

  it('완료 뒤 늦게 도착한 콜백이 엔트리를 되살리지 않는다', () => {
    const s = useMediaProgressStore.getState();
    s.start(KEY, MEDIA_PROGRESS_PHASE.downloading, { ratio: 0.9 });
    s.clear(KEY);
    // 네이티브 다운로드 콜백은 취소/완료 직후에도 한 번 더 올 수 있다.
    s.update(KEY, { ratio: 1 });
    expect(s.progressOf(KEY)).toBeNull();
  });

  it('cancel 은 등록된 콜백을 부르고 엔트리를 지운다', () => {
    const s = useMediaProgressStore.getState();
    const cancel = jest.fn();
    s.start(KEY, MEDIA_PROGRESS_PHASE.downloading, { ratio: 0.3 });
    s.registerCancel(KEY, cancel);

    s.cancel(KEY);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(s.progressOf(KEY)).toBeNull();
  });

  it('registerCancel(null) 은 ✕ 를 내린다 — 복호 단계엔 중단점이 없다', () => {
    const s = useMediaProgressStore.getState();
    s.start(KEY, MEDIA_PROGRESS_PHASE.downloading, { ratio: 0.5, cancellable: true });
    s.registerCancel(KEY, jest.fn());
    s.registerCancel(KEY, null);
    expect(s.progressOf(KEY)?.cancellable).toBeUndefined();
  });
});

describe('media-progress-store · 실패', () => {
  it('fail 은 엔트리를 남기고 취소 가능을 내린다', () => {
    const s = useMediaProgressStore.getState();
    const cancel = jest.fn();
    s.start(KEY, MEDIA_PROGRESS_PHASE.downloading, { ratio: 0.7 });
    s.registerCancel(KEY, cancel);

    s.fail(KEY, '무결성 실패');
    const entry = s.progressOf(KEY);
    expect(entry?.failure).toBe('무결성 실패');
    // 링이 '받는 중 실패' 로 남아야 다시 탭할 근거가 화면에 있다.
    expect(entry?.phase).toBe('downloading');
    expect(entry?.cancellable).toBeUndefined();
    s.cancel(KEY);
    expect(cancel).not.toHaveBeenCalled();
  });

  it('재시도(start)는 실패 표시를 지운다', () => {
    const s = useMediaProgressStore.getState();
    s.start(KEY, MEDIA_PROGRESS_PHASE.downloading, { ratio: 0 });
    s.fail(KEY, '받기 실패');
    s.start(KEY, MEDIA_PROGRESS_PHASE.downloading, { ratio: 0 });
    expect(s.progressOf(KEY)?.failure).toBeUndefined();
  });

  // 회귀: 예전 `fail` 은 `cur ?? { phase: downloading }` 폴백으로 **없는 엔트리를
  // 새로 만들었다.** 말풍선/뷰어가 언마운트로 엔트리를 지운 뒤(전송은 계속 살아 있다)
  // 그 전송이 실패하면 주인 없는 '받는 중 실패' 엔트리가 스토어에 남고, 그 메시지를
  // 다시 그릴 때마다 아무도 못 지우는 유령 링이 사진을 덮었다.
  it('이미 지워진 키에 도착한 실패는 엔트리를 되살리지 않는다', () => {
    const s = useMediaProgressStore.getState();
    s.start(KEY, MEDIA_PROGRESS_PHASE.downloading, { ratio: 0.3 });
    s.clear(KEY);

    s.fail(KEY, '무결성 실패');

    expect(s.progressOf(KEY)).toBeNull();
    expect(useMediaProgressStore.getState().byKey.size).toBe(0);
  });

  it('한 번도 시작하지 않은 키에 실패가 와도 엔트리가 생기지 않는다', () => {
    const s = useMediaProgressStore.getState();
    s.fail(mediaReceiveProgressKey('c'.repeat(32)), '받기 실패');
    expect(useMediaProgressStore.getState().byKey.size).toBe(0);
  });

  // 폴백이 사라지면서 같이 없어진 문제 — 업로드 실패가 '받는 중 실패' 로 오라벨되던 것.
  it('실패는 그 시점 단계를 그대로 유지한다(업로드 실패를 받는 중으로 바꾸지 않는다)', () => {
    const s = useMediaProgressStore.getState();
    const sendKey = mediaSendProgressKey('up-1');
    s.start(sendKey, MEDIA_PROGRESS_PHASE.uploading, { ratio: null });
    s.fail(sendKey, '업로드 실패');
    expect(s.progressOf(sendKey)?.phase).toBe('uploading');
  });
});

describe('media-progress-store · 리렌더 규율', () => {
  it('다른 키를 갱신해도 내 키의 엔트리 참조가 그대로다', () => {
    const s = useMediaProgressStore.getState();
    const other = mediaReceiveProgressKey('b'.repeat(32));
    s.start(KEY, MEDIA_PROGRESS_PHASE.downloading, { ratio: 0 });
    s.start(other, MEDIA_PROGRESS_PHASE.downloading, { ratio: 0 });
    const mine = useMediaProgressStore.getState().byKey.get(KEY);

    for (let i = 1; i <= 50; i += 1) s.update(other, { ratio: i / 50 });

    // Object.is 동일 → useMediaProgress(KEY) 를 쓰는 말풍선은 리렌더되지 않는다.
    expect(useMediaProgressStore.getState().byKey.get(KEY)).toBe(mine);
  });

  it('내 키를 갱신하면 새 엔트리 참조가 나온다(구독자가 실제로 다시 그려지도록)', () => {
    const s = useMediaProgressStore.getState();
    s.start(KEY, MEDIA_PROGRESS_PHASE.downloading, { ratio: 0 });
    const before = useMediaProgressStore.getState().byKey.get(KEY);
    s.update(KEY, { ratio: 0.5 });
    expect(useMediaProgressStore.getState().byKey.get(KEY)).not.toBe(before);
  });

  // 회귀: throttle 의 100ms 규칙은 상한이 아니라 **하한**이라(OR 조건) 비율이 멈춰
  // 있어도 초당 10회가 통과한다. 그때마다 Map 을 통째로 복사하고 새 엔트리를 만들면
  // 사진 20장 방에서 값 변화 없이 초당 200회 복사 + 링 20개 리렌더가 발생했다.
  it('값이 그대로인 갱신은 Map 도 엔트리도 새로 만들지 않는다', () => {
    const s = useMediaProgressStore.getState();
    s.start(KEY, MEDIA_PROGRESS_PHASE.downloading, { ratio: 0.5, bytesDone: 50, bytesTotal: 100 });
    const mapBefore = useMediaProgressStore.getState().byKey;
    const entryBefore = mapBefore.get(KEY);

    for (let i = 0; i < 20; i += 1) {
      s.update(KEY, { phase: MEDIA_PROGRESS_PHASE.downloading, ratio: 0.5, bytesDone: 50 });
    }

    expect(useMediaProgressStore.getState().byKey).toBe(mapBefore);
    expect(useMediaProgressStore.getState().byKey.get(KEY)).toBe(entryBefore);
  });
});

describe('media-progress-store · 바이트 표시', () => {
  // 회귀: 다운로드가 끝나 '푸는 중' 으로 넘어가도 bytesDone/bytesTotal 이 그대로 남아,
  // 링 밑에 이미 끝난 다운로드 바이트가 계속 찍혔다(진행이 멈춘 것처럼 보인다).
  it('키를 명시하면 바이트를 지울 수 있다 — 단계 전환 시 보조 문구가 비워진다', () => {
    const s = useMediaProgressStore.getState();
    s.start(KEY, MEDIA_PROGRESS_PHASE.downloading, { ratio: 1, bytesDone: 900, bytesTotal: 900 });
    s.update(KEY, {
      phase: MEDIA_PROGRESS_PHASE.decrypting,
      ratio: null,
      bytesDone: undefined,
      bytesTotal: undefined,
    });
    const entry = s.progressOf(KEY);
    expect(entry?.phase).toBe('decrypting');
    expect(entry?.bytesDone).toBeUndefined();
    expect(entry?.bytesTotal).toBeUndefined();
  });

  it('키를 안 넘기면 기존 바이트는 그대로 둔다(종전 동작)', () => {
    const s = useMediaProgressStore.getState();
    s.start(KEY, MEDIA_PROGRESS_PHASE.downloading, { ratio: 0, bytesDone: 10, bytesTotal: 100 });
    s.update(KEY, { ratio: 0.5 });
    expect(s.progressOf(KEY)?.bytesTotal).toBe(100);
    expect(s.progressOf(KEY)?.bytesDone).toBe(10);
  });
});

describe('media-progress-store · key 규약', () => {
  it('받는 쪽 키는 messageId hex 로 만들어져 두 화면이 같은 링을 본다', () => {
    expect(mediaReceiveProgressKey('ff00')).toBe('recv:ff00');
    expect(mediaBlobProgressKey('m-99')).toBe('blob:m-99');
    expect(mediaSendProgressKey('x1')).toBe('send:x1');
  });

  // 회귀: 재생(LargeVideoContent)과 저장(SaveButton)은 같은 화면에 동시에 마운트되는
  // 형제다. 같은 키를 공유하던 시절엔 저장의 start 가 재생 링을 0% 로 되감고, 먼저
  // 끝난 쪽의 clear 가 아직 도는 쪽의 엔트리까지 지웠다.
  it('대용량 블롭은 재생 키와 저장 키가 분리돼 서로를 지우지 않는다', () => {
    const play = mediaBlobProgressKey('m-99');
    const save = mediaBlobSaveProgressKey('m-99');
    expect(save).toBe('blob:m-99:save');
    expect(save).not.toBe(play);

    const s = useMediaProgressStore.getState();
    s.start(play, MEDIA_PROGRESS_PHASE.decrypting, { ratio: 0.8 });
    s.start(save, MEDIA_PROGRESS_PHASE.downloading, { ratio: 0 });
    // 저장이 시작돼도 재생 링은 '푸는 중 80%' 그대로다.
    expect(s.progressOf(play)?.ratio).toBeCloseTo(0.8);

    s.clear(save);
    // 저장이 먼저 끝나도 재생 엔트리는 살아 있어야 한다.
    expect(s.progressOf(play)?.ratio).toBeCloseTo(0.8);
  });

  it('전송 키는 매번 달라 같은 방의 두 전송이 섞이지 않는다', () => {
    expect(newMediaSendProgressKey()).not.toBe(newMediaSendProgressKey());
  });
});

describe('createProgressThrottle', () => {
  it('2% 버킷이 바뀔 때만 통과시킨다', () => {
    let clock = 0;
    const gate = createProgressThrottle({ stepPct: 2, intervalMs: 10_000, now: () => clock });
    expect(gate(0)).toBe(true); // 첫 프레임은 항상
    expect(gate(0.005)).toBe(false); // 같은 버킷
    expect(gate(0.019)).toBe(false);
    expect(gate(0.02)).toBe(true); // 버킷 이동
    expect(gate(0.021)).toBe(false);
  });

  it('비율이 안 움직여도 100ms 가 지나면 한 번 통과한다', () => {
    let clock = 0;
    const gate = createProgressThrottle({ stepPct: 2, intervalMs: 100, now: () => clock });
    gate(0.5);
    expect(gate(0.5)).toBe(false);
    clock = 99;
    expect(gate(0.5)).toBe(false);
    clock = 100;
    expect(gate(0.5)).toBe(true);
  });

  it('완료(1.0)는 무조건 통과한다 — 마지막 프레임을 삼키면 링이 98% 에서 멈춘다', () => {
    let clock = 0;
    const gate = createProgressThrottle({ stepPct: 50, intervalMs: 10_000, now: () => clock });
    gate(0);
    expect(gate(0.99)).toBe(true); // 버킷 이동
    expect(gate(0.995)).toBe(false);
    expect(gate(1)).toBe(true);
  });

  it('네이티브 콜백 폭주를 실제로 줄인다', () => {
    let clock = 0;
    const gate = createProgressThrottle({ stepPct: 2, intervalMs: 100, now: () => clock });
    let passed = 0;
    // 1000 프레임(초당 수십 번 × 수십 초)을 흘려도 2% 단위 50회 남짓만 통과한다.
    for (let i = 0; i <= 1000; i += 1) if (gate(i / 1000)) passed += 1;
    expect(passed).toBeLessThanOrEqual(55);
    expect(passed).toBeGreaterThan(40);
  });
});
