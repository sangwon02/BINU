import { createModuleStore, gateStageFor, senderKeyId } from '@/store/module-store';
import { GATE_STAGE, MODULE_STATUS } from '@/features/module/types';

const CONV = 'conv-1';

describe('module-store: sender room keys (memory-only, zeroized on wipe)', () => {
  it('keys are addressed by conversation + lowercased sender', () => {
    expect(senderKeyId(CONV, 'Alice')).toBe(senderKeyId(CONV, 'alice'));
    expect(senderKeyId(CONV, 'alice')).not.toBe(senderKeyId(CONV, 'bob'));
  });

  it('stores and retrieves a key by (conversation, sender)', () => {
    const store = createModuleStore();
    const key = new Uint8Array(32).fill(0x0a);
    store.getState().putSenderRoomKey(CONV, 'alice', key);
    expect(store.getState().getSenderRoomKey(CONV, 'alice')).toBe(key);
    expect(store.getState().getSenderRoomKey(CONV, 'bob')).toBeNull();
  });

  it('zeroizes the previous slot when a key is replaced', () => {
    const store = createModuleStore();
    const first = new Uint8Array(32).fill(0x0a);
    store.getState().putSenderRoomKey(CONV, 'alice', first);
    store.getState().putSenderRoomKey(CONV, 'alice', new Uint8Array(32).fill(0x0b));
    expect(Array.from(first).every((b) => b === 0)).toBe(true);
  });

  it('wipeSenderRoomKey zeroizes in place and removes only that sender', () => {
    const store = createModuleStore();
    const a = new Uint8Array(32).fill(0x0a);
    const b = new Uint8Array(32).fill(0x0b);
    store.getState().putSenderRoomKey(CONV, 'alice', a);
    store.getState().putSenderRoomKey(CONV, 'bob', b);

    store.getState().wipeSenderRoomKey(CONV, 'bob');

    expect(Array.from(b).every((x) => x === 0)).toBe(true);
    expect(store.getState().getSenderRoomKey(CONV, 'bob')).toBeNull();
    expect(store.getState().getSenderRoomKey(CONV, 'alice')).toBe(a);
    expect(Array.from(a).every((x) => x === 0)).toBe(false);
  });

  it('wipeConversationKeys zeroizes every sender slot of one room', () => {
    const store = createModuleStore();
    const a = new Uint8Array(32).fill(0x0a);
    const b = new Uint8Array(32).fill(0x0b);
    const other = new Uint8Array(32).fill(0x0c);
    store.getState().putSenderRoomKey(CONV, 'alice', a);
    store.getState().putSenderRoomKey(CONV, 'bob', b);
    store.getState().putSenderRoomKey('conv-2', 'alice', other);

    store.getState().wipeConversationKeys(CONV);

    expect(Array.from(a).every((x) => x === 0)).toBe(true);
    expect(Array.from(b).every((x) => x === 0)).toBe(true);
    expect(store.getState().getSenderRoomKey('conv-2', 'alice')).toBe(other);
  });

  it('wipeAllRoomKeys zeroizes everything', () => {
    const store = createModuleStore();
    const a = new Uint8Array(32).fill(0x0a);
    const b = new Uint8Array(32).fill(0x0b);
    store.getState().putSenderRoomKey(CONV, 'alice', a);
    store.getState().putSenderRoomKey('conv-2', 'bob', b);

    store.getState().wipeAllRoomKeys();

    expect(Array.from(a).every((x) => x === 0)).toBe(true);
    expect(Array.from(b).every((x) => x === 0)).toBe(true);
    expect(store.getState().senderRoomKeys.size).toBe(0);
  });
});

describe('module-store: status / gate slice', () => {
  it('gateStageFor reports MODULE_OFF whenever the module is off', () => {
    const store = createModuleStore();
    store.getState().setStatus(MODULE_STATUS.off);
    store.getState().setGateStage(CONV, GATE_STAGE.ready);
    expect(gateStageFor(store.getState(), CONV)).toBe(GATE_STAGE.moduleOff);
  });

  it('gateStageFor defaults to CONNECTING when ready but no override', () => {
    const store = createModuleStore();
    store.getState().setStatus(MODULE_STATUS.ready);
    expect(gateStageFor(store.getState(), CONV)).toBe(GATE_STAGE.connecting);
  });

  it('gateStageFor honors a per-conversation override when not off', () => {
    const store = createModuleStore();
    store.getState().setStatus(MODULE_STATUS.ready);
    store.getState().setGateStage(CONV, GATE_STAGE.authenticating);
    expect(gateStageFor(store.getState(), CONV)).toBe(GATE_STAGE.authenticating);
  });
});
