/**
 * Prekey 생명주기 · rotation · batch generation · server API · store 테스트.
 * PROTOCOL_SPEC § 4 · § 13.1.
 *
 * 커버리지 (task spec 12개):
 *   1. generateSignedPrekey · 32B pub/priv · Ed25519 서명 검증 통과
 *   2. generateOneTimePrekeyBatch(1, 100) · 100개 유일 · id 1..100
 *   3. generateOneTimePrekeyBatch(101, 50) · 연속 id 101..150
 *   4. shouldRotateSignedPrekey · now-1h false · now-49h true
 *   5. shouldReplenishOneTimePrekeys · 19 true · 20 false
 *   6. PrekeyStore round-trip · save · load
 *   7. rotateSignedPrekey · current→previous · new→current
 *   8. popOneTimePrekey · atomic · 재pop null
 *   9. countAvailableOneTimePrekeys · pop 후 감소
 *  10. Wire encode/decode · lossless base64 round-trip
 *  11. buildPrekeyUploadRequest · from PrekeyInventory
 *  12. parsePrekeyBundleResponse · X3DH 소비 가능
 *
 * 추가:
 *   - shouldRotateSignedPrekey · 90일 넘으면 throw
 *   - saveOneTimePrekeys · 중복 id · throw
 *   - getNextOneTimePrekeyId · 재고 없을 때 1 · 최대 id + 1
 */

import { ed25519GenerateKeyPair, ed25519Verify } from '@/crypto/normal/primitives';
import {
  InMemoryPrekeyStore,
  ONE_TIME_PREKEY_BATCH_SIZE,
  ONE_TIME_PREKEY_REFILL_THRESHOLD,
  SIGNED_PREKEY_ROTATION_MS,
  base64ToBytes,
  buildPrekeyReplenishRequest,
  buildPrekeyUploadRequest,
  bytesToBase64,
  encodeOneTimePrekey,
  encodeSignedPrekey,
  generateOneTimePrekeyBatch,
  generateSignedPrekey,
  parsePrekeyBundleResponse,
  shouldReplenishOneTimePrekeys,
  shouldRotateSignedPrekey,
  type PrekeyBundleResponse,
  type PrekeyInventory,
  type SignedPrekey,
} from '@/crypto/normal/prekeys';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

function makeIdentity(): { priv: Uint8Array; pub: Uint8Array } {
  return ed25519GenerateKeyPair();
}

/** signed_prekey signature 검증 대상 = 0x05 || publicKey */
function signingInput(pub: Uint8Array): Uint8Array {
  const out = new Uint8Array(1 + pub.length);
  out[0] = 0x05;
  out.set(pub, 1);
  return out;
}

describe('prekeys · § 4 · § 13.1', () => {
  describe('generateSignedPrekey', () => {
    it('반환 · 32B publicKey · 32B privateKey · Ed25519 서명 유효', () => {
      const id = makeIdentity();
      const now = 1_700_000_000_000;
      const sp = generateSignedPrekey(1, id.priv, now);

      expect(sp.id).toBe(1);
      expect(sp.publicKey.length).toBe(32);
      expect(sp.privateKey.length).toBe(32);
      expect(sp.signature.length).toBe(64);
      expect(sp.timestamp).toBe(now);

      // signature over 0x05 || publicKey · Ed25519 verify with identity_pub
      const ok = ed25519Verify(id.pub, signingInput(sp.publicKey), sp.signature);
      expect(ok).toBe(true);
    });

    it('id 매번 다르게 · pub 매번 다름 (X25519 랜덤 keypair)', () => {
      const id = makeIdentity();
      const a = generateSignedPrekey(1, id.priv, 1);
      const b = generateSignedPrekey(2, id.priv, 2);
      expect(Array.from(a.publicKey)).not.toEqual(Array.from(b.publicKey));
    });

    it('음수 · 비정수 id · throw', () => {
      const id = makeIdentity();
      expect(() => generateSignedPrekey(-1, id.priv, 0)).toThrow();
      expect(() => generateSignedPrekey(1.5, id.priv, 0)).toThrow();
    });

    it('음수 · Infinity now · throw', () => {
      const id = makeIdentity();
      expect(() => generateSignedPrekey(1, id.priv, -1)).toThrow();
      expect(() => generateSignedPrekey(1, id.priv, Number.POSITIVE_INFINITY)).toThrow();
    });
  });

  describe('generateOneTimePrekeyBatch', () => {
    it('startId=1 · count=100 · id 1..100 · 100개 유일 pub', () => {
      const batch = generateOneTimePrekeyBatch(1, ONE_TIME_PREKEY_BATCH_SIZE);
      expect(batch.length).toBe(100);
      const ids = batch.map((b) => b.id);
      expect(ids[0]).toBe(1);
      expect(ids[99]).toBe(100);

      // id 연속성
      for (let i = 0; i < 100; i++) {
        expect(ids[i]).toBe(i + 1);
        expect(batch[i]!.publicKey.length).toBe(32);
        expect(batch[i]!.privateKey.length).toBe(32);
      }

      // pub 유일성 (배치 안 중복 없음)
      const seen = new Set<string>();
      for (const otp of batch) {
        seen.add(bytesToBase64(otp.publicKey));
      }
      expect(seen.size).toBe(100);
    });

    it('startId=101 · count=50 · id 101..150 (연속 배치 연속성)', () => {
      const batch = generateOneTimePrekeyBatch(101, 50);
      expect(batch.length).toBe(50);
      expect(batch[0]!.id).toBe(101);
      expect(batch[49]!.id).toBe(150);
    });

    it('음수 · 비정수 startId · count 0 · throw', () => {
      expect(() => generateOneTimePrekeyBatch(-1, 10)).toThrow();
      expect(() => generateOneTimePrekeyBatch(1.5, 10)).toThrow();
      expect(() => generateOneTimePrekeyBatch(1, 0)).toThrow();
      expect(() => generateOneTimePrekeyBatch(1, -5)).toThrow();
    });
  });

  describe('shouldRotateSignedPrekey', () => {
    function fake(timestamp: number): SignedPrekey {
      return {
        id: 1,
        publicKey: new Uint8Array(32),
        privateKey: new Uint8Array(32),
        signature: new Uint8Array(64),
        timestamp,
      };
    }

    it('now - timestamp = 1h · false', () => {
      const t0 = 1_700_000_000_000;
      const current = fake(t0);
      expect(shouldRotateSignedPrekey(current, t0 + HOUR_MS)).toBe(false);
    });

    it('now - timestamp = 47h · false (경계 · < 48h)', () => {
      const t0 = 1_700_000_000_000;
      const current = fake(t0);
      expect(shouldRotateSignedPrekey(current, t0 + 47 * HOUR_MS)).toBe(false);
    });

    it('now - timestamp = 48h · true (경계 · >= 48h)', () => {
      const t0 = 1_700_000_000_000;
      const current = fake(t0);
      expect(shouldRotateSignedPrekey(current, t0 + SIGNED_PREKEY_ROTATION_MS)).toBe(true);
    });

    it('now - timestamp = 49h · true', () => {
      const t0 = 1_700_000_000_000;
      const current = fake(t0);
      expect(shouldRotateSignedPrekey(current, t0 + 49 * HOUR_MS)).toBe(true);
    });

    it('now - timestamp = 90d · throw (hard max)', () => {
      const t0 = 1_700_000_000_000;
      const current = fake(t0);
      expect(() => shouldRotateSignedPrekey(current, t0 + 90 * DAY_MS)).toThrow(/hard max/);
    });

    it('now < timestamp (시계 뒤로) · throw', () => {
      const t0 = 1_700_000_000_000;
      const current = fake(t0);
      expect(() => shouldRotateSignedPrekey(current, t0 - 1)).toThrow();
    });
  });

  describe('shouldReplenishOneTimePrekeys', () => {
    it('remaining=19 · true (< 20)', () => {
      expect(shouldReplenishOneTimePrekeys(19)).toBe(true);
    });

    it('remaining=20 · false (>= threshold)', () => {
      expect(shouldReplenishOneTimePrekeys(ONE_TIME_PREKEY_REFILL_THRESHOLD)).toBe(false);
    });

    it('remaining=0 · true', () => {
      expect(shouldReplenishOneTimePrekeys(0)).toBe(true);
    });

    it('remaining=100 · false', () => {
      expect(shouldReplenishOneTimePrekeys(100)).toBe(false);
    });

    it('음수 · throw', () => {
      expect(() => shouldReplenishOneTimePrekeys(-1)).toThrow();
    });
  });

  describe('InMemoryPrekeyStore · signed prekey', () => {
    it('round-trip · save · load 동일 참조', async () => {
      const store = new InMemoryPrekeyStore();
      const id = makeIdentity();
      const sp = generateSignedPrekey(1, id.priv, 1000);
      await store.saveSignedPrekey(sp);

      const loaded = await store.loadCurrentSignedPrekey();
      expect(loaded).not.toBeNull();
      expect(loaded!.id).toBe(1);
      expect(Array.from(loaded!.publicKey)).toEqual(Array.from(sp.publicKey));
      expect(Array.from(loaded!.signature)).toEqual(Array.from(sp.signature));
      expect(loaded!.timestamp).toBe(1000);

      const prev = await store.loadPreviousSignedPrekey();
      expect(prev).toBeNull();
    });

    it('rotateSignedPrekey · current→previous · new→current · 두 번째 회전 시 previous 갱신', async () => {
      const store = new InMemoryPrekeyStore();
      const id = makeIdentity();
      const sp1 = generateSignedPrekey(1, id.priv, 1000);
      const sp2 = generateSignedPrekey(2, id.priv, 2000);
      const sp3 = generateSignedPrekey(3, id.priv, 3000);

      await store.saveSignedPrekey(sp1);
      await store.rotateSignedPrekey(sp2);

      const cur = await store.loadCurrentSignedPrekey();
      const prev = await store.loadPreviousSignedPrekey();
      expect(cur!.id).toBe(2);
      expect(prev!.id).toBe(1);

      // 두 번째 회전 · sp3 → current · sp2 → previous · sp1 축출
      await store.rotateSignedPrekey(sp3);
      const cur2 = await store.loadCurrentSignedPrekey();
      const prev2 = await store.loadPreviousSignedPrekey();
      expect(cur2!.id).toBe(3);
      expect(prev2!.id).toBe(2);
    });

    it('save 새 signed → previous 안 건드림', async () => {
      const store = new InMemoryPrekeyStore();
      const id = makeIdentity();
      const sp1 = generateSignedPrekey(1, id.priv, 1000);
      const sp2 = generateSignedPrekey(2, id.priv, 2000);
      await store.saveSignedPrekey(sp1);
      await store.saveSignedPrekey(sp2);
      const cur = await store.loadCurrentSignedPrekey();
      const prev = await store.loadPreviousSignedPrekey();
      expect(cur!.id).toBe(2);
      expect(prev).toBeNull();
    });
  });

  describe('InMemoryPrekeyStore · one-time prekeys', () => {
    it('popOneTimePrekey · 반환 · 재pop null (atomic)', async () => {
      const store = new InMemoryPrekeyStore();
      const batch = generateOneTimePrekeyBatch(1, 5);
      await store.saveOneTimePrekeys(batch);

      const popped = await store.popOneTimePrekey(3);
      expect(popped).not.toBeNull();
      expect(popped!.id).toBe(3);

      // 같은 id 재pop · null (atomic delete)
      const again = await store.popOneTimePrekey(3);
      expect(again).toBeNull();

      // 존재 안 하는 id · null
      const notFound = await store.popOneTimePrekey(999);
      expect(notFound).toBeNull();
    });

    it('countAvailableOneTimePrekeys · pop 후 감소', async () => {
      const store = new InMemoryPrekeyStore();
      const batch = generateOneTimePrekeyBatch(1, 10);
      await store.saveOneTimePrekeys(batch);

      expect(await store.countAvailableOneTimePrekeys()).toBe(10);
      await store.popOneTimePrekey(1);
      expect(await store.countAvailableOneTimePrekeys()).toBe(9);
      await store.popOneTimePrekey(5);
      expect(await store.countAvailableOneTimePrekeys()).toBe(8);
      // 없는 id · pop · count 안 감소
      await store.popOneTimePrekey(999);
      expect(await store.countAvailableOneTimePrekeys()).toBe(8);
    });

    it('getNextOneTimePrekeyId · 재고 없을 때 1 · 있을 때 최대 id + 1', async () => {
      const store = new InMemoryPrekeyStore();
      expect(await store.getNextOneTimePrekeyId()).toBe(1);

      await store.saveOneTimePrekeys(generateOneTimePrekeyBatch(1, 5));
      expect(await store.getNextOneTimePrekeyId()).toBe(6);

      // pop 후에도 · max id 기준 (id 재사용 금지)
      await store.popOneTimePrekey(5);
      expect(await store.getNextOneTimePrekeyId()).toBe(5);

      // 새 배치 (연속) · max id 이어짐
      await store.saveOneTimePrekeys(generateOneTimePrekeyBatch(6, 3));
      expect(await store.getNextOneTimePrekeyId()).toBe(9);
    });

    it('saveOneTimePrekeys · 중복 id · throw', async () => {
      const store = new InMemoryPrekeyStore();
      const batch1 = generateOneTimePrekeyBatch(1, 3);
      await store.saveOneTimePrekeys(batch1);

      const batch2 = generateOneTimePrekeyBatch(2, 3); // id 2,3,4 → 2,3 중복
      await expect(store.saveOneTimePrekeys(batch2)).rejects.toThrow(/duplicate/);
    });
  });

  describe('Wire · base64 encode/decode', () => {
    it('bytesToBase64 · base64ToBytes · lossless round-trip', () => {
      const cases: Uint8Array[] = [
        new Uint8Array(0),
        new Uint8Array([0]),
        new Uint8Array([0xff]),
        new Uint8Array([0, 1, 2, 3, 4, 5]),
        new Uint8Array(32).fill(0xaa),
        new Uint8Array(64).map((_, i) => (i * 7) & 0xff),
      ];
      for (const bytes of cases) {
        const b64 = bytesToBase64(bytes);
        expect(typeof b64).toBe('string');
        const decoded = base64ToBytes(b64);
        expect(Array.from(decoded)).toEqual(Array.from(bytes));
      }
    });

    it('base64ToBytes · non-string · throw', () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect(() => base64ToBytes(null as any)).toThrow();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect(() => base64ToBytes(123 as any)).toThrow();
    });
  });

  describe('buildPrekeyUploadRequest · encodeSignedPrekey · encodeOneTimePrekey', () => {
    it('from PrekeyInventory · 올바른 base64 필드 · id 보존', () => {
      const identity = makeIdentity();
      const sp = generateSignedPrekey(42, identity.priv, 1_700_000_000_000);
      const otps = generateOneTimePrekeyBatch(1, 3);

      const inventory: PrekeyInventory = {
        currentSignedPrekey: sp,
        previousSignedPrekey: null,
        oneTimePrekeys: otps,
      };

      const req = buildPrekeyUploadRequest(identity.pub, inventory);

      // identity_pub base64 lossless
      expect(Array.from(base64ToBytes(req.identityPub))).toEqual(Array.from(identity.pub));

      // signed prekey 필드 매핑
      expect(req.signedPrekey.id).toBe(42);
      expect(req.signedPrekey.timestamp).toBe(1_700_000_000_000);
      expect(Array.from(base64ToBytes(req.signedPrekey.publicKey))).toEqual(
        Array.from(sp.publicKey),
      );
      expect(Array.from(base64ToBytes(req.signedPrekey.signature))).toEqual(
        Array.from(sp.signature),
      );

      // one-time prekeys · id 순서 · pub base64
      expect(req.oneTimePrekeys.length).toBe(3);
      for (let i = 0; i < 3; i++) {
        expect(req.oneTimePrekeys[i]!.id).toBe(otps[i]!.id);
        expect(Array.from(base64ToBytes(req.oneTimePrekeys[i]!.publicKey))).toEqual(
          Array.from(otps[i]!.publicKey),
        );
      }
    });

    it('encodeSignedPrekey · encodeOneTimePrekey · 개별 조각 encode', () => {
      const identity = makeIdentity();
      const sp = generateSignedPrekey(7, identity.priv, 9999);
      const wireSp = encodeSignedPrekey(sp);
      expect(wireSp.id).toBe(7);
      expect(wireSp.timestamp).toBe(9999);
      expect(Array.from(base64ToBytes(wireSp.publicKey))).toEqual(Array.from(sp.publicKey));

      const [otp] = generateOneTimePrekeyBatch(200, 1);
      const wireOtp = encodeOneTimePrekey(otp!);
      expect(wireOtp.id).toBe(200);
      expect(Array.from(base64ToBytes(wireOtp.publicKey))).toEqual(Array.from(otp!.publicKey));
    });

    it('buildPrekeyReplenishRequest · 배치 encode', () => {
      const otps = generateOneTimePrekeyBatch(1000, 4);
      const req = buildPrekeyReplenishRequest(otps);
      expect(req.oneTimePrekeys.length).toBe(4);
      expect(req.oneTimePrekeys[0]!.id).toBe(1000);
      expect(req.oneTimePrekeys[3]!.id).toBe(1003);
      expect(Array.from(base64ToBytes(req.oneTimePrekeys[0]!.publicKey))).toEqual(
        Array.from(otps[0]!.publicKey),
      );
    });
  });

  describe('parsePrekeyBundleResponse · X3DH 소비 가능', () => {
    function makeBundleResponse(withOtp: boolean): {
      resp: PrekeyBundleResponse;
      identityPub: Uint8Array;
      spPub: Uint8Array;
      spSig: Uint8Array;
      otpPub: Uint8Array | null;
    } {
      const identity = makeIdentity();
      const sp = generateSignedPrekey(1, identity.priv, 1234567890);
      const [otp] = generateOneTimePrekeyBatch(500, 1);
      const otpPub = withOtp ? otp!.publicKey : null;

      const resp: PrekeyBundleResponse = {
        userId: 'bob',
        identityPub: bytesToBase64(identity.pub),
        signedPrekey: {
          id: sp.id,
          publicKey: bytesToBase64(sp.publicKey),
          signature: bytesToBase64(sp.signature),
          timestamp: sp.timestamp,
        },
        oneTimePrekey: withOtp ? { id: otp!.id, publicKey: bytesToBase64(otp!.publicKey) } : null,
      };

      return {
        resp,
        identityPub: identity.pub,
        spPub: sp.publicKey,
        spSig: sp.signature,
        otpPub,
      };
    }

    it('OTP 포함 · 32B/64B decode · id 보존', () => {
      const { resp, identityPub, spPub, spSig, otpPub } = makeBundleResponse(true);
      const decoded = parsePrekeyBundleResponse(resp);

      expect(decoded.userId).toBe('bob');
      expect(decoded.identityPub.length).toBe(32);
      expect(Array.from(decoded.identityPub)).toEqual(Array.from(identityPub));
      expect(decoded.signedPrekeyId).toBe(1);
      expect(decoded.signedPrekeyPub.length).toBe(32);
      expect(Array.from(decoded.signedPrekeyPub)).toEqual(Array.from(spPub));
      expect(decoded.signedPrekeySignature.length).toBe(64);
      expect(Array.from(decoded.signedPrekeySignature)).toEqual(Array.from(spSig));
      expect(decoded.signedPrekeyTimestamp).toBe(1234567890);
      expect(decoded.oneTimePrekeyPub).not.toBeNull();
      expect(decoded.oneTimePrekeyPub!.length).toBe(32);
      expect(Array.from(decoded.oneTimePrekeyPub!)).toEqual(Array.from(otpPub!));
      expect(decoded.oneTimePrekeyId).toBe(500);
    });

    it('OTP null · 재고 소진 · oneTimePrekeyPub null · id null', () => {
      const { resp } = makeBundleResponse(false);
      const decoded = parsePrekeyBundleResponse(resp);
      expect(decoded.oneTimePrekeyPub).toBeNull();
      expect(decoded.oneTimePrekeyId).toBeNull();
    });

    it('잘못된 크기 · identityPub 31B · throw (fail-closed)', () => {
      const { resp } = makeBundleResponse(true);
      const bad = { ...resp, identityPub: bytesToBase64(new Uint8Array(31)) };
      expect(() => parsePrekeyBundleResponse(bad)).toThrow(/identityPub must be 32B/);
    });

    it('잘못된 크기 · signedPrekey.signature 63B · throw', () => {
      const { resp } = makeBundleResponse(true);
      const bad: PrekeyBundleResponse = {
        ...resp,
        signedPrekey: {
          ...resp.signedPrekey,
          signature: bytesToBase64(new Uint8Array(63)),
        },
      };
      expect(() => parsePrekeyBundleResponse(bad)).toThrow(/signature must be 64B/);
    });

    it('decoded bundle · signed prekey 서명 검증 통과 (X3DH 가 소비할 형태)', () => {
      // Alice 가 서버에서 받아 · X3DH 시작 전 · signature 검증하는 흐름 재현
      const { resp } = makeBundleResponse(true);
      const decoded = parsePrekeyBundleResponse(resp);
      const ok = ed25519Verify(
        decoded.identityPub,
        signingInput(decoded.signedPrekeyPub),
        decoded.signedPrekeySignature,
      );
      expect(ok).toBe(true);
    });
  });
});
