import type { WsSignalEvent } from '@/api/ws/events';
import { dispatchSecretSignal, removeSecretFrame } from '@/features/chats/secret-signal-dispatch';

function sig(over: Partial<WsSignalEvent>): WsSignalEvent {
  return { type: 'signal', signal_type: null, ...over } as WsSignalEvent;
}

function handlers() {
  const calls = { blast: 0, delete: [] as string[], context: 0, presence: [] as string[] };
  return {
    calls,
    h: {
      onRoomBlast: () => {
        calls.blast += 1;
      },
      onMessageDelete: (id: string) => calls.delete.push(id),
      onContextSignal: () => {
        calls.context += 1;
      },
      onPresence: (a: string) => calls.presence.push(a),
    },
  };
}

describe('dispatchSecretSignal (render-free seam — the branch R-4/R-3 flagged)', () => {
  it('room_blast for THIS room → onRoomBlast only', () => {
    const { calls, h } = handlers();
    dispatchSecretSignal(sig({ signal_type: 'room_blast', conversation_id: 'r1' }), 'r1', 'me', h);
    expect(calls.blast).toBe(1);
    expect(calls.context).toBe(0);
  });

  it('room_blast for ANOTHER room → ignored', () => {
    const { calls, h } = handlers();
    dispatchSecretSignal(sig({ signal_type: 'room_blast', conversation_id: 'r2' }), 'r1', 'me', h);
    expect(calls.blast).toBe(0);
    expect(calls.context).toBe(0);
  });

  it('delete for THIS room with a message id → onMessageDelete(id)', () => {
    const { calls, h } = handlers();
    dispatchSecretSignal(
      sig({ signal_type: 'delete', conversation_id: 'r1', local_message_id: 'm9' }),
      'r1',
      'me',
      h,
    );
    expect(calls.delete).toEqual(['m9']);
    expect(calls.context).toBe(0);
  });

  it('delete for another room, or with no message id → ignored', () => {
    const { calls, h } = handlers();
    dispatchSecretSignal(
      sig({ signal_type: 'delete', conversation_id: 'r2', local_message_id: 'm9' }),
      'r1',
      'me',
      h,
    );
    dispatchSecretSignal(sig({ signal_type: 'delete', conversation_id: 'r1' }), 'r1', 'me', h);
    expect(calls.delete).toEqual([]);
  });

  it('a peer presence signal → onContextSignal AND onPresence', () => {
    const { calls, h } = handlers();
    dispatchSecretSignal(
      sig({ signal_type: 'room_active', conversation_id: 'r1', sender: 'bob' }),
      'r1',
      'me',
      h,
    );
    expect(calls.context).toBe(1); // applyContextSignal always runs for non-blast/non-delete
    expect(calls.presence).toEqual(['ACTIVE_HERE']);
  });

  it('a peer presence signal for ANOTHER room → onContextSignal but NO presence (room-scoped)', () => {
    const { calls, h } = handlers();
    dispatchSecretSignal(
      sig({ signal_type: 'room_active', conversation_id: 'r2', sender: 'bob' }),
      'r1',
      'me',
      h,
    );
    expect(calls.context).toBe(1);
    expect(calls.presence).toEqual([]);
  });

  it('OUR OWN signal → onContextSignal (it filters own internally) but NO presence', () => {
    const { calls, h } = handlers();
    dispatchSecretSignal(sig({ signal_type: 'module_off', sender: 'me' }), 'r1', 'me', h);
    expect(calls.context).toBe(1);
    expect(calls.presence).toEqual([]);
  });

  it("a peer's module_off → context + presence INACTIVE (global, no room filter)", () => {
    const { calls, h } = handlers();
    dispatchSecretSignal(sig({ signal_type: 'module_off', sender: 'bob' }), 'r1', 'me', h);
    expect(calls.context).toBe(1);
    expect(calls.presence).toEqual(['INACTIVE']);
  });
});

describe('removeSecretFrame', () => {
  it('drops the frame from store, live state, and cache in order', () => {
    const order: string[] = [];
    removeSecretFrame({
      fromStore: () => order.push('store'),
      fromLiveInbound: () => order.push('live'),
      fromPersistedCache: () => order.push('cache'),
    });
    expect(order).toEqual(['store', 'live', 'cache']);
  });
});
