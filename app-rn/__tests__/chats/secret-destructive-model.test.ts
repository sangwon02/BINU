import {
  DESTRUCTIVE_KIND,
  destructiveConfirmCopy,
  destructivePurgesLocal,
  executeDestructiveAction,
  isSecretRoomOwner,
  resolveDestructiveActions,
  type DestructiveAction,
} from '@/features/chats/secret-destructive-model';

const BLAST: DestructiveAction = { kind: DESTRUCTIVE_KIND.blast, buttonLabel: 'Destroy Chat' };
const LEAVE: DestructiveAction = { kind: DESTRUCTIVE_KIND.leave, buttonLabel: 'Leave Chat' };

describe('isSecretRoomOwner', () => {
  it('is true only when created_by matches the current user (case-insensitive)', () => {
    expect(isSecretRoomOwner('alice', 'alice')).toBe(true);
    expect(isSecretRoomOwner('Alice', 'alice')).toBe(true);
    expect(isSecretRoomOwner('bob', 'alice')).toBe(false);
    expect(isSecretRoomOwner(null, 'alice')).toBe(false);
    expect(isSecretRoomOwner(undefined, 'alice')).toBe(false);
  });
});

describe('resolveDestructiveActions', () => {
  it('비밀 + 폭파 권한 → 나가기와 폭파가 둘 다 있다', () => {
    // 예전에는 둘 중 하나만 골라서, 비밀 1:1 처럼 누구나 폭파 가능한 방에서는
    // 나가기가 통째로 사라졌다. 두 액션은 결과가 달라 함께 있어야 한다.
    expect(resolveDestructiveActions({ isSecret: true, canBlast: true })).toEqual([
      { kind: DESTRUCTIVE_KIND.leave, buttonLabel: 'Leave Chat' },
      { kind: DESTRUCTIVE_KIND.blast, buttonLabel: 'Destroy Chat' },
    ]);
  });

  it('되돌릴 수 없는 폭파가 뒤에 온다 (오조작 방지)', () => {
    const actions = resolveDestructiveActions({ isSecret: true, canBlast: true });
    expect(actions[actions.length - 1]?.kind).toBe(DESTRUCTIVE_KIND.blast);
  });

  it('비밀 + 권한 없음 → 나가기만', () => {
    expect(resolveDestructiveActions({ isSecret: true, canBlast: false })).toEqual([
      { kind: DESTRUCTIVE_KIND.leave, buttonLabel: 'Leave Chat' },
    ]);
  });

  it('일반방 → 나가기만 · 폭파 권한이 있어도 새지 않는다', () => {
    expect(resolveDestructiveActions({ isSecret: false, canBlast: true })).toEqual([
      { kind: DESTRUCTIVE_KIND.leave, buttonLabel: 'Leave Chat' },
    ]);
    expect(resolveDestructiveActions({ isSecret: false, canBlast: false })).toEqual([
      { kind: DESTRUCTIVE_KIND.leave, buttonLabel: 'Leave Chat' },
    ]);
  });
});

describe('destructiveConfirmCopy (dialog copy, byte-exact)', () => {
  it('blast copy', () => {
    const copy = destructiveConfirmCopy(
      { kind: DESTRUCTIVE_KIND.blast, buttonLabel: 'Destroy Chat' },
      true,
    );
    expect(copy.title).toBe('Destroy Chat');
    expect(copy.message).toBe(
      "All messages and keys in this secret chat will be permanently deleted from the server and everyone's devices. This can't be undone.",
    );
    expect(copy.confirmLabel).toBe('Destroy');
  });

  it('secret leave copy', () => {
    const copy = destructiveConfirmCopy(
      { kind: DESTRUCTIVE_KIND.leave, buttonLabel: 'Leave Chat' },
      true,
    );
    expect(copy.title).toBe('Leave Chat');
    expect(copy.message).toBe(
      'You will leave this secret chat. Your key and the messages stored on this device will be permanently deleted. The others can keep chatting.',
    );
    expect(copy.confirmLabel).toBe('Leave');
  });

  it('normal leave copy', () => {
    const copy = destructiveConfirmCopy(
      { kind: DESTRUCTIVE_KIND.leave, buttonLabel: 'Leave Chat' },
      false,
    );
    expect(copy.title).toBe('Leave Chat');
    expect(copy.message).toBe(
      'You will leave this chat and it will disappear from your chat list. To talk again, start a new chat from Friends.',
    );
    expect(copy.confirmLabel).toBe('Leave');
  });
});

describe('destructivePurgesLocal (which actions wipe local ciphertext)', () => {
  it('blast and secret-leave purge; normal-leave does not', () => {
    expect(
      destructivePurgesLocal({ kind: DESTRUCTIVE_KIND.blast, buttonLabel: 'Destroy Chat' }, true),
    ).toBe(true);
    expect(
      destructivePurgesLocal({ kind: DESTRUCTIVE_KIND.leave, buttonLabel: 'Leave Chat' }, true),
    ).toBe(true);
    expect(
      destructivePurgesLocal({ kind: DESTRUCTIVE_KIND.leave, buttonLabel: 'Leave Chat' }, false),
    ).toBe(false);
  });
});

describe('executeDestructiveAction (purge seam — mutation-resistant wipe coverage)', () => {
  function recorder() {
    return { blast: [] as string[], leave: [] as string[], clearRoom: [] as string[], exit: 0 };
  }

  it('blast (server-confirmed): DELETE → local purge → exit', () => {
    const calls = recorder();
    executeDestructiveAction(BLAST, true, 'r1', {
      blast: (id, onConfirmed) => {
        calls.blast.push(id);
        onConfirmed(); // server confirmed the DELETE
      },
      leave: (id) => calls.leave.push(id),
      clearRoom: (id) => calls.clearRoom.push(id),
      exit: () => {
        calls.exit += 1;
      },
    });
    expect(calls.blast).toEqual(['r1']);
    expect(calls.clearRoom).toEqual(['r1']); // the wipe R-4's mutation dropped — now gated
    expect(calls.leave).toEqual([]);
    expect(calls.exit).toBe(1);
  });

  it('blast REJECTED by the server (onConfirmed never fires): NO purge, NO exit', () => {
    const calls = recorder();
    executeDestructiveAction(BLAST, true, 'r1', {
      blast: (id) => {
        calls.blast.push(id); // 403 / failure → onConfirmed never called
      },
      leave: (id) => calls.leave.push(id),
      clearRoom: (id) => calls.clearRoom.push(id),
      exit: () => {
        calls.exit += 1;
      },
    });
    expect(calls.clearRoom).toEqual([]); // no local wipe on a failed blast (safer)
    expect(calls.exit).toBe(0);
  });

  it('secret leave: WS leave → local purge → exit', () => {
    const calls = recorder();
    executeDestructiveAction(LEAVE, true, 'r2', {
      blast: (id, onConfirmed) => {
        calls.blast.push(id);
        onConfirmed();
      },
      leave: (id) => calls.leave.push(id),
      clearRoom: (id) => calls.clearRoom.push(id),
      exit: () => {
        calls.exit += 1;
      },
    });
    expect(calls.leave).toEqual(['r2']);
    expect(calls.clearRoom).toEqual(['r2']);
    expect(calls.blast).toEqual([]);
    expect(calls.exit).toBe(1);
  });

  it('normal leave: WS leave → NO purge → exit', () => {
    const calls = recorder();
    executeDestructiveAction(LEAVE, false, 'r3', {
      blast: (id, onConfirmed) => {
        calls.blast.push(id);
        onConfirmed();
      },
      leave: (id) => calls.leave.push(id),
      clearRoom: (id) => calls.clearRoom.push(id),
      exit: () => {
        calls.exit += 1;
      },
    });
    expect(calls.leave).toEqual(['r3']);
    expect(calls.clearRoom).toEqual([]); // normal room has nothing encrypted to wipe
    expect(calls.exit).toBe(1);
  });
});
