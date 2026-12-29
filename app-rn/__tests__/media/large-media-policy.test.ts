import { chunkCount, encryptedSize, PLAIN_CHUNK_SIZE } from '@/crypto/chunked-file-crypto';
import {
  DISK_HEADROOM_BYTES,
  JS_CRYPTO_MAX_PLAIN_BYTES,
  LARGE_VIDEO_MAX_PLAIN_BYTES,
  SINGLE_PUT_MAX_BYTES,
  diskSpaceBlocker,
  largeMediaReceiveBlocker,
  largeMediaSendBlocker,
  largeVideoSizeBlocker,
  maxChunkCount,
  nativeCryptoBlocker,
  requiredFreeBytes,
} from '@/features/media/large-media-policy';
import { useLanguageStore } from '@/features/i18n/language-store';

/**
 * 2GB 상한의 **산술적 안전성**을 고정한다.
 *
 * 여기서 지키려는 실패 모드는 하나같이 조용하다:
 *   - 평문 상한만 올리고 암호문(태그 오버헤드 포함)이 S3 단일 PUT 5GiB 를 넘는 것
 *     → 파일을 다 암호화·업로드한 **마지막 순간에** S3 가 거절한다.
 *   - 청크 인덱스가 nonce 범위를 넘는 것 → 프레이밍이 깨진다.
 *   - 순수 JS AES 로 GB급을 돌리는 것 → "느림"이 아니라 사실상 정지.
 */

describe('2GB 상한의 산술', () => {
  it('평문 상한은 2GiB 다 — 사용자에게는 2GB', () => {
    expect(LARGE_VIDEO_MAX_PLAIN_BYTES).toBe(2 * 1024 ** 3);
    expect(largeVideoSizeBlocker(LARGE_VIDEO_MAX_PLAIN_BYTES)).toBeNull();
    expect(largeVideoSizeBlocker(LARGE_VIDEO_MAX_PLAIN_BYTES + 1)).toMatch(/max 2GB/);
  });

  it('⚠️ 상한 평문의 **암호문**이 S3 단일 PUT 천장 안에 들어온다', () => {
    // 상한을 2GiB 로 낮춘 뒤로 이 단언은 천장(5GiB)에서 두 배 넘게 떨어져 있어 여유롭게
    // 통과한다. 그래도 지우지 않는 이유는 안전망이라서다 — 나중에 상한을 다시 올리는
    // 사람이 청크마다 붙는 16바이트 태그를 빼먹으면, 그 실수는 업로드를 다 끝낸
    // 마지막 순간에 S3 가 거절하는 방식으로만 드러난다.
    expect(encryptedSize(LARGE_VIDEO_MAX_PLAIN_BYTES)).toBeLessThanOrEqual(SINGLE_PUT_MAX_BYTES);
    // 천장을 넘기는 경계가 여전히 5GiB 근처라는 사실 자체는 그대로 고정해 둔다:
    // 평문을 정확히 천장 크기로 두면 암호문은 태그 5,120B 만큼 더 커서 천장을 넘는다.
    expect(encryptedSize(SINGLE_PUT_MAX_BYTES)).toBeGreaterThan(SINGLE_PUT_MAX_BYTES);
  });

  it('상한에서도 청크 수가 nonce 범위(2^32) 안이고 Number 정밀도 안이다', () => {
    expect(maxChunkCount()).toBe(chunkCount(LARGE_VIDEO_MAX_PLAIN_BYTES, PLAIN_CHUNK_SIZE));
    expect(maxChunkCount()).toBe(128); // 2GiB ÷ 16MiB
    expect(maxChunkCount()).toBeLessThan(0xffffffff);
    // 2GB 대의 바이트 수는 2^53 한참 아래 — 정수 연산이 정확하다.
    expect(Number.isSafeInteger(encryptedSize(LARGE_VIDEO_MAX_PLAIN_BYTES))).toBe(true);
  });

  it('크기를 모르거나(0) 정수가 아니면 블롭 경로에 태우지 않는다', () => {
    // 프레이밍이 plainSize 에서 나오므로 여기서 틀리면 받는 쪽이 통째로 실패한다.
    expect(largeVideoSizeBlocker(0)).not.toBeNull();
    expect(largeVideoSizeBlocker(-1)).not.toBeNull();
    expect(largeVideoSizeBlocker(1.5)).not.toBeNull();
    expect(largeVideoSizeBlocker(Number.NaN)).not.toBeNull();
    expect(largeVideoSizeBlocker(1)).toBeNull();
  });
});

describe('디스크 여유', () => {
  it('필요 공간 = 암호문 전체 + 여유분', () => {
    const plain = 4 * 1024 ** 3;
    expect(requiredFreeBytes(plain)).toBe(encryptedSize(plain) + DISK_HEADROOM_BYTES);
  });

  it('모자라면 필요/남은 용량을 함께 알려 준다', () => {
    const reason = diskSpaceBlocker(5 * 1024 ** 3, 1024 ** 3);
    expect(reason).toMatch(/Not enough storage/);
    expect(reason).toMatch(/5GB/);
    expect(reason).toMatch(/1GB/);
  });

  it('한국어 모드 문구는 그대로다', () => {
    useLanguageStore.setState({ language: 'ko' });
    expect(diskSpaceBlocker(5 * 1024 ** 3, 1024 ** 3)).toBe(
      '저장공간이 부족해요. 약 5GB 가 필요한데 1GB 남았어요.',
    );
    expect(largeVideoSizeBlocker(LARGE_VIDEO_MAX_PLAIN_BYTES + 1)).toBe(
      '동영상이 너무 커요 (최대 2GB).',
    );
  });

  it('용량을 못 재면(0·NaN) 막지 않는다 — 못 잰다고 전송을 죽일 이유는 없다', () => {
    expect(diskSpaceBlocker(5 * 1024 ** 3, 0)).toBeNull();
    expect(diskSpaceBlocker(5 * 1024 ** 3, Number.NaN)).toBeNull();
  });

  it('충분하면 통과', () => {
    expect(diskSpaceBlocker(1024, 10 * 1024 ** 3)).toBeNull();
  });
});

describe('네이티브 AES 게이트', () => {
  // Jest 에는 Nitro 런타임이 없어 aesGcm 은 JS 폴백이다 — 그 상태를 그대로 검사한다.
  it('작은 파일은 JS 폴백이어도 통과한다 (개발 환경을 막지 않는다)', () => {
    expect(nativeCryptoBlocker(JS_CRYPTO_MAX_PLAIN_BYTES)).toBeNull();
  });

  it('GB급은 JS 폴백이면 거절한다 — 조용히 몇 분 도는 대신 이유를 말한다', () => {
    const reason = nativeCryptoBlocker(JS_CRYPTO_MAX_PLAIN_BYTES + 1);
    expect(reason).toMatch(/native encryption module/);
  });
});

describe('발신/수신 게이트 조합', () => {
  it('발신: 크기 → 크립토 → 디스크 순으로 첫 사유 하나만 돌려준다', () => {
    // 크기 위반이 있으면 크립토·디스크 사유보다 먼저 나온다.
    expect(
      largeMediaSendBlocker({ plainSize: LARGE_VIDEO_MAX_PLAIN_BYTES + 1, availableBytes: 1 }),
    ).toMatch(/max 2GB/);
    // 크기는 통과, JS 크립토라 거절.
    expect(
      largeMediaSendBlocker({ plainSize: 1024 ** 3, availableBytes: 100 * 1024 ** 3 }),
    ).toMatch(/native encryption module/);
  });

  it('발신: 작은 파일 + 넉넉한 디스크는 통과', () => {
    expect(
      largeMediaSendBlocker({ plainSize: 50 * 1024 * 1024, availableBytes: 10 * 1024 ** 3 }),
    ).toBeNull();
  });

  it('발신: 디스크 정보가 없으면 디스크 항목은 검사하지 않는다', () => {
    expect(largeMediaSendBlocker({ plainSize: 50 * 1024 * 1024 })).toBeNull();
  });

  it('수신: 크기 상한은 보지 않는다 — 상한을 나중에 낮춰도 예전 메시지는 열려야 한다', () => {
    // 상한을 넘는 크기여도 "너무 커요" 가 아니라 (JS 폴백 사유만) 나와야 한다.
    const reason = largeMediaReceiveBlocker({ plainSize: LARGE_VIDEO_MAX_PLAIN_BYTES + 1 });
    expect(reason).not.toMatch(/max 2GB/);
    expect(reason).toMatch(/can’t be opened/);
  });

  it('수신: 필요한 공간은 평문 크기다(암호문 블롭은 이미 캐시에 있다)', () => {
    // JS 크립토 게이트에 먼저 걸리지 않도록 상한 아래 크기로 잰다.
    const plain = 100 * 1024 * 1024;
    expect(largeMediaReceiveBlocker({ plainSize: plain, availableBytes: plain })).toMatch(
      /Not enough storage/,
    );
    expect(
      largeMediaReceiveBlocker({ plainSize: plain, availableBytes: plain + DISK_HEADROOM_BYTES }),
    ).toBeNull();
  });
});
