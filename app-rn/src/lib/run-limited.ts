/**
 * `items` 를 최대 `limit` 개씩 동시에 처리한다 — 앞에서부터 차례로 시작하고, 전부 끝나야 돌아온다.
 *
 * 단톡 발신 fan-out 용 (2026-10-22). `task` 는 스스로 실패를 처리해야 한다 — 하나가 던지면 나머지를
 * 기다리지 않고 바로 실패로 끝난다.
 */
export async function forEachLimited<T>(
  items: readonly T[],
  limit: number,
  task: (item: T, index: number) => Promise<void>,
): Promise<void> {
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const index = next;
      next += 1;
      await task(items[index] as T, index);
    }
  };
  const count = Math.max(1, Math.min(limit, items.length));
  await Promise.all(Array.from({ length: count }, worker));
}
