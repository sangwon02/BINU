/** 비밀 1:1·그룹은 하나의 SQLCipher 파일을 공유하므로 open/close를 함께 직렬화한다. */
let lifecycleTail: Promise<void> = Promise.resolve();

export function serializeSecretMessageStoreLifecycle<T>(operation: () => Promise<T>): Promise<T> {
  const result = lifecycleTail.then(operation, operation);
  lifecycleTail = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}
