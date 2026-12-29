/**
 * Option B · mock 클라이언트 · 소유권 상태 모델 (2026-09-09 · Codex C9).
 *
 * 등록·초기화 화면이 기대는 분기를 mock 이 실모듈과 같은 순서로 재현하는지 본다:
 *   unbound → enrollOwner → owner
 *   stranger → resetModule(옛 코드) → unbound → enrollOwner(새 코드) → owner
 *   틀린 코드 4회 reset_rejected → 5회째 reset_locked → 그 뒤 맞는 코드도 reset_locked
 *   초기화 뒤 K_seal 이 달라진다 (실모듈의 K_seal 회전)
 */

import { createMockSecretModuleClient } from '@/features/module/option-b/mock-secret-module-client';
import { PEER_STATE, SecretModuleRequestError } from '@/features/module/option-b/types';

const HASH = new Uint8Array(32).fill(0x11);
const SERIAL = 'DBUFWA';

function hex(b: Uint8Array): string {
  return Array.from(b)
    .map((x) => x.toString(16).padStart(2, '0'))
    .join('');
}

async function kindOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return 'ok';
  } catch (err) {
    return err instanceof SecretModuleRequestError ? err.kind : 'other';
  }
}

describe('mock · 시작 상태', () => {
  it('기본은 owner (기존 테스트 전제 유지)', async () => {
    const m = createMockSecretModuleClient({ deterministic: true, seed: 's', autoConnect: true });
    expect(m.peerState()).toBe(PEER_STATE.owner);
    expect(await m.connectForEnrollment(SERIAL)).toBe(PEER_STATE.owner);
    expect(m.unauthorizedModuleSeen()).toBe(false);
  });

  it('연결 전에는 판정이 null 이다', () => {
    const m = createMockSecretModuleClient({ deterministic: true, seed: 's' });
    expect(m.peerState()).toBeNull();
  });

  it('unbound 로 시작하면 등록 전까지 unbound · getOwnerInfo 도 bound=false', async () => {
    const m = createMockSecretModuleClient({
      deterministic: true,
      seed: 's',
      initialOwnership: 'unbound',
    });
    expect(await m.connectForEnrollment(SERIAL)).toBe(PEER_STATE.unbound);
    expect((await m.getOwnerInfo()).bound).toBe(false);
  });

  it('stranger 로 시작하면 unauthorizedModuleSeen 도 true', async () => {
    const m = createMockSecretModuleClient({
      deterministic: true,
      seed: 's',
      initialOwnership: 'stranger',
    });
    expect(await m.connectForEnrollment(SERIAL)).toBe(PEER_STATE.stranger);
    expect(m.unauthorizedModuleSeen()).toBe(true);
  });
});

describe('mock · 최초 등록 (unbound → owner)', () => {
  it('enrollOwner 는 코드를 요구하고 성공 시 owner 가 된다', async () => {
    const m = createMockSecretModuleClient({
      deterministic: true,
      seed: 's',
      initialOwnership: 'unbound',
    });
    await m.connectForEnrollment(SERIAL);
    expect(await kindOf(m.enrollOwner(HASH, 'abc'))).toBe('malformed'); // 6자 미만
    expect(m.peerState()).toBe(PEER_STATE.unbound);
    await m.enrollOwner(HASH, 'myCode1');
    expect(m.peerState()).toBe(PEER_STATE.owner);
    expect(hex((await m.getOwnerInfo()).accountHash ?? new Uint8Array())).toBe(hex(HASH));
  });

  it('이미 등록된 모듈에 다시 등록하면 already_bound', async () => {
    const m = createMockSecretModuleClient({ deterministic: true, seed: 's', autoConnect: true });
    expect(await kindOf(m.enrollOwner(HASH, 'myCode1'))).toBe('already_bound');
  });
});

describe('mock · 초기화 (코드 대조 · 5회 잠금 · K_seal 회전)', () => {
  it('폰 분실 흐름: stranger → 옛 코드로 초기화 → unbound → 새 코드로 등록 → owner', async () => {
    const m = createMockSecretModuleClient({
      deterministic: true,
      seed: 's',
      initialOwnership: 'stranger',
      initialResetCode: 'oldCode9',
    });
    expect(await m.connectForEnrollment(SERIAL)).toBe(PEER_STATE.stranger);
    const before = (await m.getOwnerInfo()).ownerEpoch;

    await m.resetModule('oldCode9');
    expect(m.peerState()).toBe(PEER_STATE.unbound);
    expect((await m.getOwnerInfo()).ownerEpoch).toBe(before + 1);

    await m.enrollOwner(HASH, 'newCode1');
    expect(m.peerState()).toBe(PEER_STATE.owner);
    // 새 코드로만 초기화된다.
    expect(await kindOf(m.resetModule('oldCode9'))).toBe('reset_rejected');
    await m.resetModule('newCode1');
    expect(m.peerState()).toBe(PEER_STATE.unbound);
  });

  it('틀린 코드는 4회까지 reset_rejected · 5회째부터 reset_locked · 맞는 코드도 잠김', async () => {
    const m = createMockSecretModuleClient({
      deterministic: true,
      seed: 's',
      autoConnect: true,
      initialResetCode: 'right1',
    });
    for (let i = 0; i < 4; i += 1) {
      expect(await kindOf(m.resetModule('wrong1'))).toBe('reset_rejected');
    }
    expect(await kindOf(m.resetModule('wrong1'))).toBe('reset_locked');
    expect(await kindOf(m.resetModule('right1'))).toBe('reset_locked');
    // 여전히 바인딩 상태 — 잠김은 초기화가 아니다.
    expect(m.peerState()).toBe(PEER_STATE.owner);
  });

  it('대소문자가 다르면 다른 코드다', async () => {
    const m = createMockSecretModuleClient({
      deterministic: true,
      seed: 's',
      autoConnect: true,
      initialResetCode: 'Right1',
    });
    expect(await kindOf(m.resetModule('right1'))).toBe('reset_rejected');
    expect(await kindOf(m.resetModule('Right1'))).toBe('ok');
  });

  it('미바인딩 모듈에 초기화를 보내면 not_bound', async () => {
    const m = createMockSecretModuleClient({
      deterministic: true,
      seed: 's',
      autoConnect: true,
      initialOwnership: 'unbound',
    });
    expect(await kindOf(m.resetModule('000000'))).toBe('not_bound');
  });

  it('초기화 뒤 K_seal 이 달라진다 (옛 데이터는 영구히 열 수 없다)', async () => {
    const m = createMockSecretModuleClient({ deterministic: true, seed: 's', autoConnect: true });
    const before = hex((await m.getKSeal()).bytes);
    await m.resetModule('000000');
    await m.enrollOwner(HASH, 'newCode1');
    const after = hex((await m.getKSeal()).bytes);
    expect(after).not.toBe(before);
  });

  it('기기 인수: stranger 는 claimOwner 로 owner 가 되고, owner 는 already_bound', async () => {
    const m = createMockSecretModuleClient({
      deterministic: true,
      seed: 's',
      autoConnect: true,
      initialOwnership: 'stranger',
    });
    await m.claimOwnerWithAuthorization(new Uint8Array(64));
    expect(m.peerState()).toBe(PEER_STATE.owner);
    expect(await kindOf(m.claimOwnerWithAuthorization(new Uint8Array(64)))).toBe('already_bound');
  });
});
