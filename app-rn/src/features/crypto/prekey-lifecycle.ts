/**
 * Prekey lifecycle · Phase 1 M8 (PROTOCOL_SPEC § 4)
 *
 * 클라이언트가 · 서버 재고 · 로컬 signed prekey 나이를 · 주기적으로 확인하고
 *   • 48h 지난 signed prekey → 회전 · 서명 · 저장 · 업로드
 *   • 서버 one-time 재고 < 20 → 100개 신규 배치 · 저장 · 업로드
 * 를 실행한다. `crypto/normal/prekeys` 의 순수 · 결정론적 헬퍼를 조합할 뿐 ·
 * 시간 · 네트워크 · 저장은 · 모두 · 여기서 · 주입 형태로 · 캡슐화.
 *
 * ⚠️ 백그라운드 태스크는 · RN 특성상 · 앱 foreground 에서만 안정 (iOS BG 제약).
 *   foreground timer 는 · `startPrekeyRotationTimer` 로 · 시간당 1회 확인.
 *   실제 프로덕션은 · Notifications 백그라운드 fetch · 또는 · APNs silent push
 *   로 · 보강 · Phase 2 슬라이스.
 */

import type { IdentityKeyProvider } from '@/crypto/normal/identity';
import { ed25519Verify, x25519GenerateKeyPair } from '@/crypto/normal/primitives';
import {
  ONE_TIME_PREKEY_BATCH_SIZE,
  buildPrekeyReplenishRequest,
  buildPrekeyUploadRequest,
  generateOneTimePrekeyBatch,
  shouldReplenishOneTimePrekeys,
  shouldRotateSignedPrekey,
} from '@/crypto/normal/prekeys';
import type { PrekeyStore, PrekeyUploadRequest, SignedPrekey } from '@/crypto/normal/prekeys';

import {
  getPrekeyInventory,
  isSignedPrekeyIdentityMismatch,
  replenishOneTimePrekeys,
  uploadPrekeys,
} from './prekey-api';

/** 시간당 1회 · 앱 foreground 에서 · lifecycle 점검. */
export const PREKEY_LIFECYCLE_CHECK_INTERVAL_MS = 60 * 60 * 1000;

export interface PrekeyLifecycleConfig {
  /** identity_priv 소유 · Ed25519 서명 생성 (signed prekey 서명 사용은 provider 내부에서 · sign). */
  identityProvider: IdentityKeyProvider;
  /** 로컬 · signed + one-time 저장소. */
  store: PrekeyStore;
  /** 현재 시각 · `Date.now` 대체 가능 · 테스트 결정성. */
  now: () => number;
  /**
   * 서버의 identity 를 이 기기의 현재 identity 로 맞춘다 (`POST /identity/register`).
   *
   * SPK 업로드가 "서명이 등록된 identity 로 검증되지 않는다"(400)로 거절될 때만 부른다.
   * 미주입이면 자가복구를 건너뛰고 오류를 그대로 올린다 — 테스트·부트 초기처럼 userId 를
   * 모르는 맥락에서는 재등록을 할 수 없다.
   */
  repairIdentity?: () => Promise<void>;
}

/**
 * SPK 업로드 · identity 불일치면 **한 번만** 고쳐서 재시도한다.
 *
 * 이 불일치는 한 계정을 여러 기기에서 쓸 때 생긴다. 다른 기기가 새 identity 를 등록하면
 * 서버의 identity 가 바뀌는데, 이 기기는 자기 identity 를 이미 등록했다고 여겨 재등록을
 * 건너뛴 채 옛 키로 서명한 SPK 를 올린다. 예전 서버는 그걸 그대로 저장했고, 그러면 이
 * 사용자에게 **먼저 말 거는 사람은 전부** X3dhSignatureInvalid 로 실패했다 — 받는 쪽은
 * 멀쩡해서 "상대가 먼저 보내야만 내가 보낼 수 있는" 증상이 된다(2026-09-08 실기기).
 *
 * 이제 서버가 400 으로 거절하므로, 여기서 identity 를 맞추고 한 번 다시 올린다.
 *
 * ⚠️ 재시도는 **한 번뿐**이다. 두 번째도 실패하면 그대로 던진다 — identity 재등록은
 * identity 가 실제로 바뀌었을 때 서버의 prekey 를 지우므로, 루프를 돌리면 서버 번들이
 * 비어 있는(404) 시간만 늘린다.
 */
async function uploadPrekeysRepairingIdentity(
  config: PrekeyLifecycleConfig,
  req: PrekeyUploadRequest,
): Promise<void> {
  try {
    await uploadPrekeys(req);
    return;
  } catch (err) {
    if (config.repairIdentity === undefined || !isSignedPrekeyIdentityMismatch(err)) throw err;
    console.warn(
      '[prekey-lifecycle] SPK 서명이 서버 identity 와 안 맞는다 · identity 재등록 후 1회 재시도',
    );
    await config.repairIdentity();
  }
  await uploadPrekeys(req);
}

/**
 * 최초 부팅 시 · 서버에 신규 배치를 · 올려서 · 첫 X3DH 상대가 · bundle 다운로드
 * 가능하도록 · 세팅한다. 이미 · store 에 · 현재 signed prekey 가 있으면 · 재사용 · 아니면 · 생성.
 *
 * 반환값: 서버에 실제로 · 업로드 · 수행되었는지.
 */
export async function initializeInitialPrekeys(
  config: PrekeyLifecycleConfig,
): Promise<{ uploaded: boolean; signedPrekeyId: number; oneTimeCount: number }> {
  const { identityProvider, store } = config;
  const identityPub = await identityProvider.identityPub();
  const existingCount = await store.countAvailableOneTimePrekeys();

  // ⚠️ 정합 · 규칙 · (이전 · 조기 · skip · 로직 · 을 · 대체):
  //
  // 1) 로컬 · SPK · 존재 · + · 서명 · CURRENT · identity_pub · 로 · 검증 · 통과 ·
  //    → · SPK · 재업로드 · (서버가 · 옛 · SPK · 이거나 · 없을 · 수 · 있음) · OPK
  //    는 · 있으면 · 재활용 · (재업로드 · 시 · 409 · 방지) · 없으면 · 신규 · 배치.
  // 2) 로컬 · SPK · 존재 · + · 서명 · 실패 · → · identity · 회전 · 감지. · 옛 · SPK
  //    폐기 · 새 · identity · 로 · 재서명. · OPK · 는 · identity · 무관 · 재활용.
  // 3) 로컬 · SPK · 없음 · → · 신규 · 생성 · + · OPK · 배치 · 함께 · 업로드.
  //
  // 이 · 로직 · 은 · bootstrap · 시 · 401 · 로 · 업로드 · 실패 · 했다가 · 로그인
  // 후 · registerServerSide · 재시도 · 시나리오 · 를 · 정확히 · 다룸. 서버는 · 항상
  // 로컬 · CURRENT · identity + SPK · 와 · 일치 · 하게 · 유지 · X3DH · 서명 · 검증
  // 성공 · → · SK · 일치 · → · AEAD · 성공.

  // 위 1)~3) 판정은 `resolveCurrentSignedPrekey` 하나로 통일돼 있다 —
  // `ensureFreshPrekeys` 의 복구 경로와 갈라지면 한쪽이 옛 identity 로 서명된
  // SPK 를 올려 상대의 X3DH 서명 검증이 깨진다.
  const signed = await resolveCurrentSignedPrekey(config);

  // OPK · 배치 · 정책: · 로컬에 · 이미 · 있으면 · 재업로드 · 안 함 · (key_id · 중복
  // 409 · 방지). · 없으면 · 신규 · 배치 · 생성 · + · 업로드.
  let batch: ReturnType<typeof generateOneTimePrekeyBatch>;
  if (existingCount > 0) {
    batch = [];
  } else {
    const startId = await store.getNextOneTimePrekeyId();
    batch = generateOneTimePrekeyBatch(startId, ONE_TIME_PREKEY_BATCH_SIZE);
    await store.saveOneTimePrekeys(batch);
  }

  const uploadReq: PrekeyUploadRequest = buildPrekeyUploadRequest(identityPub, {
    currentSignedPrekey: signed,
    previousSignedPrekey: null,
    oneTimePrekeys: batch,
  });
  await uploadPrekeysRepairingIdentity(config, uploadReq);
  return {
    uploaded: true,
    signedPrekeyId: signed.id,
    oneTimeCount: batch.length,
  };
}

/**
 * 정기 점검 · 필요 시 · 회전 · replenish 를 수행한다. 두 작업은 · 독립적.
 * 실패 시 · error 를 그대로 던지므로 · caller (timer) 는 · try/catch 로 감싸야 함.
 */
export async function ensureFreshPrekeys(
  config: PrekeyLifecycleConfig,
): Promise<{ rotated: boolean; replenished: number; repaired: boolean }> {
  const { store, now } = config;
  let rotated = false;
  let replenished = 0;

  // ─── 서버 재고 조회 (판정의 정본) ────────────────────────────────
  // 로컬만 보면 안 된다. 서버는 identity_pub 이 바뀌면 SPK/OPK 를 cascade wipe
  // 하는데(`normal_e2ee/identity.py:67-76`) 로컬에는 그 키들이 그대로 남는다.
  // 로컬 기준으로만 판정하면 "나는 있다"고 믿는 채로 서버는 404 를 내는 상태가
  // 영구히 유지된다.
  const inventory = await getPrekeyInventory();

  // ─── 서버에 SPK 자체가 없음 → 즉시 복구 ──────────────────────────
  // `signedPrekeyAgeDays === null` 은 서버가 "네 signed prekey 가 없다" 고
  // 말하는 유일한 신호다. 이 상태에서는 상대가 `GET /prekeys/{me}` 를 404 로
  // 받아 나에게 X3DH 세션을 못 연다 — 비밀 그룹이라면 방장이 나에게 보낼
  // 마스터키·SKDM 봉투를 아예 만들지 못해 내 발신이 MissingGroupState 로
  // 죽는다(2026-08-16 실측: test_c 가 재로그인 후 이 상태에 빠졌고, 방장 로그에는
  // `delivered=1/2` 로만 남았다).
  //
  // 재업로드는 부팅 경로(`initializeInitialPrekeys`)의 책임이지만 그 한 번이
  // 유실되면 스스로 낫지 않는다. 여기서 주기적으로 되돌린다.
  if (inventory.signedPrekeyAgeDays === null) {
    console.warn(
      '[prekey-lifecycle] 서버에 내 signed prekey 가 없다 · 재업로드로 복구 · ' +
        '(상대가 내 번들을 404 로 받는 상태였다)',
    );
    const signed = await resolveCurrentSignedPrekey(config);
    // 서버 OPK 도 함께 날아갔으면 같은 업로드에 새 배치를 실어 왕복을 줄인다.
    // 로컬 잔량은 근거가 안 된다 — 서버가 지운 id 는 아무도 쓸 수 없다.
    let batch: ReturnType<typeof generateOneTimePrekeyBatch> = [];
    if (inventory.oneTimeCount === 0) {
      const startId = await store.getNextOneTimePrekeyId();
      batch = generateOneTimePrekeyBatch(startId, ONE_TIME_PREKEY_BATCH_SIZE);
      await store.saveOneTimePrekeys(batch);
    }
    const identityPub = await config.identityProvider.identityPub();
    await uploadPrekeysRepairingIdentity(
      config,
      buildPrekeyUploadRequest(identityPub, {
        currentSignedPrekey: signed,
        previousSignedPrekey: null,
        oneTimePrekeys: batch,
      }),
    );
    return { rotated: false, replenished: batch.length, repaired: true };
  }

  // ─── Signed prekey 회전 판정 ─────────────────────────────────────
  const current = await store.loadCurrentSignedPrekey();
  if (current !== null && shouldRotateSignedPrekey(current, now())) {
    const fresh = await createAndStoreFreshSignedPrekey(config);
    // 이전 · previous 로 밀려난 것 · 48h grace 후 · 별도 태스크에서 zeroize (§ 4.2).
    // 여기서는 · 로테이션까지만 · 담당.
    rotated = true;
    // 서버에도 · 새 signed prekey 만 · 알린다 (재고는 그대로 · one_time_prekeys=[] · 서버 계약).
    const identityPub = await config.identityProvider.identityPub();
    const uploadReq = buildPrekeyUploadRequest(identityPub, {
      currentSignedPrekey: fresh,
      previousSignedPrekey: current,
      oneTimePrekeys: [],
    });
    await uploadPrekeysRepairingIdentity(config, uploadReq);
  }

  // ─── One-time replenish 판정 ─────────────────────────────────────
  // 재고 소스는 · 서버 (배포 이력 반영). 로컬은 · pop 된 것도 · 삭제 상태.
  if (shouldReplenishOneTimePrekeys(inventory.oneTimeCount)) {
    const startId = await store.getNextOneTimePrekeyId();
    const batch = generateOneTimePrekeyBatch(startId, ONE_TIME_PREKEY_BATCH_SIZE);
    await store.saveOneTimePrekeys(batch);
    await replenishOneTimePrekeys(buildPrekeyReplenishRequest(batch));
    replenished = batch.length;
  }

  return { rotated, replenished, repaired: false };
}

/**
 * 현재 identity 로 **유효한** signed prekey 를 얻는다 — 로컬 것의 서명이 현재
 * identity_pub 으로 검증되면 재사용, 아니면 identity 회전으로 보고 새로 만든다.
 *
 * `initializeInitialPrekeys` 와 `ensureFreshPrekeys` 의 복구 경로가 같은 규율을
 * 쓰도록 뽑아낸 것이다 — 둘이 갈라지면 한쪽만 옛 identity 로 서명된 SPK 를 올려
 * 상대의 X3DH 서명 검증이 실패한다.
 */
async function resolveCurrentSignedPrekey(config: PrekeyLifecycleConfig): Promise<SignedPrekey> {
  const identityPub = await config.identityProvider.identityPub();
  const currentSigned = await config.store.loadCurrentSignedPrekey();
  if (currentSigned === null) return createAndStoreFreshSignedPrekey(config);

  const sigInput = new Uint8Array(1 + currentSigned.publicKey.length);
  sigInput[0] = 0x05;
  sigInput.set(currentSigned.publicKey, 1);
  if (ed25519Verify(identityPub, sigInput, currentSigned.signature)) return currentSigned;

  // 서명 무효 = identity 회전. 옛 identity 로 서명된 SPK 는 상대가 거부한다.
  if (typeof __DEV__ !== 'undefined' && __DEV__) {
    console.warn(
      '[prekey-lifecycle] local signed_prekey signature invalid for current identity · regenerating',
    );
  }
  return createAndStoreFreshSignedPrekey(config);
}

/**
 * 신규 signed prekey · 생성 · 서명 · 저장. `crypto/normal` 이 · id 를 관리하지
 * 않으므로 · 여기서 · monotonic 결정 (기존 id + 1 · 없으면 1).
 */
async function createAndStoreFreshSignedPrekey(
  config: PrekeyLifecycleConfig,
): Promise<SignedPrekey> {
  const { identityProvider, store, now } = config;
  const previous = await store.loadCurrentSignedPrekey();
  const nextId = previous === null ? 1 : previous.id + 1;

  // identity_priv 은 provider 뒤에 있으므로 · signSignedPrekey 를 · 직접 호출할 수 없다.
  // provider.sign 을 · 사용 · 도메인 태그 `0x05` 는 · `generateSignedPrekey` 헬퍼가
  // 관리 · 그러나 그 헬퍼는 · raw priv 를 요구한다. Phase 1 M8 슬라이스는 · Mock provider
  // fallback 에 한해서 · 내부 priv 접근이 가능 (Native 는 · 실기기 QA 에서 · 별도 구현).
  //
  // 여기서는 · provider 호환 계약 유지를 위해 · signed prekey 생성을 · 두 단계로 나눈다:
  //   1. X25519 keypair 생성 (`generateSignedPrekey` 내부 로직 복제) — but 서명 부분만
  //      provider.sign 으로 대체 · 도메인 태그 `0x05 || pub` 는 · 이 계층에서 부여.
  //   2. 서명 · signature 조립.
  //
  // 이 우회는 · Phase 1 M4 (Native identity) 완성 후 · 삭제 · `signSignedPrekey`
  // 를 provider 호환 오버로드로 · 교체 예정.
  const kp = x25519GenerateKeyPair();

  // libsignal 관례 · X25519 pub 도메인 태그 `0x05` 를 · pub 앞에 붙여서 서명.
  const toSign = new Uint8Array(1 + kp.pub.length);
  toSign[0] = 0x05;
  toSign.set(kp.pub, 1);
  const signature = await identityProvider.sign(toSign);

  const record: SignedPrekey = {
    id: nextId,
    publicKey: kp.pub,
    privateKey: kp.priv,
    signature,
    timestamp: now(),
  };

  await store.rotateSignedPrekey(record);
  return record;
}

/**
 * 앱 foreground 중 · 시간당 1회 · lifecycle 점검. 반환값을 · 호출하면 · 타이머 해제.
 * 오류는 · console.warn (부트 실패로 이어지면 안 됨 · 다음 tick 에 · 자동 재시도).
 */
export function startPrekeyRotationTimer(config: PrekeyLifecycleConfig): () => void {
  const run = (): void => {
    void ensureFreshPrekeys(config).catch((err: unknown) => {
      // 백그라운드 · 실패는 · 조용히 (다음 tick 재시도) · dev 만 · 노출.
      if (typeof __DEV__ !== 'undefined' && __DEV__) {
        console.warn('[prekey-lifecycle] ensureFreshPrekeys failed:', err);
      }
    });
  };

  // ⚠️ 첫 점검을 한 시간 뒤로 미루면 안 된다. 서버 SPK 유실(identity 회전 후
  // 재업로드 유실)은 **부팅 직후에 이미 성립해 있는** 상태이고, 그 사이 상대는
  // 내 번들을 404 로 받는다. 앱을 켠 시점에 한 번 확인해야 그 창이 닫힌다.
  //
  // bootstrap 은 `initializeInitialPrekeys` 를 await 한 뒤에 이 타이머를 켜므로
  // 초기 업로드와 겹치지 않는다. 초기 업로드가 실패한 경우에는 여기서 바로
  // 복구가 돌아 주는 편이 낫다.
  run();

  const timer = setInterval(run, PREKEY_LIFECYCLE_CHECK_INTERVAL_MS);
  return () => clearInterval(timer);
}
