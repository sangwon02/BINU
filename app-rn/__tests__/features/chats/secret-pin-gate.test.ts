import { resolveGateEntry, resolveGateVerify } from '@/features/chats/secret-pin-lock';

/**
 * Guards the secret-room ACCESS BOUNDARY: a set PIN must block entry until a
 * correct PIN is verified. These pure decisions back the gate wiring so a
 * mutation that flips the gate to always-enter (bypass) goes RED here.
 */
describe('resolveGateEntry — READY decision (the lock boundary)', () => {
  it('a set PIN BLOCKS entry (require-pin), never auto-enters', () => {
    expect(resolveGateEntry({ pinSet: true })).toBe('require-pin');
  });

  it('no PIN → auto-enter', () => {
    expect(resolveGateEntry({ pinSet: false })).toBe('enter');
  });
});

describe('resolveGateVerify — post-attempt decision', () => {
  it('correct PIN (verified) → enter', () => {
    expect(resolveGateVerify(true)).toBe('enter');
  });

  it('wrong PIN (not verified) → stays blocked (reject)', () => {
    expect(resolveGateVerify(false)).toBe('reject');
  });
});
