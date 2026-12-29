import { applyContextSignal } from '@/features/chats/secret-room-model';
import type { ModuleSession } from '@/features/module/types';

const ROOM = 'r_1a2b3c4d';

/** A ModuleSession spy — only the context-gate methods are exercised here. */
function sessionSpy() {
  return {
    connect: jest.fn(),
    disconnect: jest.fn(),
    unlockConversation: jest.fn(),
    lockConversation: jest.fn(),
    lockAllRooms: jest.fn(),
    isConversationUnlocked: jest.fn(),
    getSenderRoomKey: jest.fn(),
    lockSenderRoomKey: jest.fn(),
    refillSenderRoomKey: jest.fn(),
    resetSession: jest.fn(),
  } satisfies ModuleSession & Record<string, jest.Mock>;
}

describe('applyContextSignal (fail-closed context gate)', () => {
  it('module_off from a PEER wipes that peer key (zeroize)', () => {
    const session = sessionSpy();
    applyContextSignal({
      session,
      conversationId: ROOM,
      signalType: 'module_off',
      sender: 'bob',
      currentUser: 'alice',
    });
    expect(session.lockSenderRoomKey).toHaveBeenCalledWith(ROOM, 'bob');
    expect(session.refillSenderRoomKey).not.toHaveBeenCalled();
  });

  it('module_heartbeat from a PEER refills that peer key', () => {
    const session = sessionSpy();
    applyContextSignal({
      session,
      conversationId: ROOM,
      signalType: 'module_heartbeat',
      sender: 'bob',
      currentUser: 'alice',
    });
    expect(session.refillSenderRoomKey).toHaveBeenCalledWith(ROOM, 'bob');
    expect(session.lockSenderRoomKey).not.toHaveBeenCalled();
  });

  it('ignores my OWN signals (never wipe my own key)', () => {
    const session = sessionSpy();
    applyContextSignal({
      session,
      conversationId: ROOM,
      signalType: 'module_off',
      sender: 'Alice',
      currentUser: 'alice',
    });
    expect(session.lockSenderRoomKey).not.toHaveBeenCalled();
  });

  it('ignores unrelated signal types and absent senders', () => {
    const session = sessionSpy();
    applyContextSignal({
      session,
      conversationId: ROOM,
      signalType: 'room_active',
      sender: 'bob',
      currentUser: 'alice',
    });
    applyContextSignal({
      session,
      conversationId: ROOM,
      signalType: 'module_off',
      sender: null,
      currentUser: 'alice',
    });
    expect(session.lockSenderRoomKey).not.toHaveBeenCalled();
    expect(session.refillSenderRoomKey).not.toHaveBeenCalled();
  });
});
