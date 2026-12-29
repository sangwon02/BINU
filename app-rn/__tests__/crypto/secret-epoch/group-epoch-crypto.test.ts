import { utf8ToBytes } from '@noble/hashes/utils.js';

import {
  decodeInnerBody,
  decryptWire,
  deriveEpochKey,
  deriveMessageKey,
  encodeInnerBody,
  encryptWire,
  type GroupMessageHeader,
} from '@/crypto/secret-epoch';

const root = new Uint8Array(32).fill(7);
const common = {
  profile: 'binu-chat-epoch-v1',
  scope: 2,
  transportKind: 2,
  roomId: 'sg_0123456789abcdef0123456789abcdef',
  authorId: 'bob',
  secretVersion: 1,
  membershipEpoch: 4n,
  epochId: 5700000n,
  sentAtMs: 1710000000000n,
  messageId: new Uint8Array(16).fill(1),
  deliveryId: new Uint8Array(16).fill(2),
} as const;

function header(recipientId: string): GroupMessageHeader {
  return { ...common, recipientId };
}

function messageKey(value: GroupMessageHeader): Uint8Array {
  return deriveMessageKey(deriveEpochKey(root, value), value, value.messageId);
}

describe('group epoch cryptography', () => {
  it('uses one recipient-independent Sender Keys body and distinct recipient epoch keys', () => {
    const alice = header('alice');
    const carol = header('carol');
    const innerForAlice = encodeInnerBody(alice, utf8ToBytes('안녕'));
    const innerForCarol = encodeInnerBody(carol, utf8ToBytes('안녕'));

    expect(innerForAlice).toEqual(innerForCarol);
    expect(messageKey(alice)).not.toEqual(messageKey(carol));

    const aliceFrame = encryptWire(messageKey(alice), alice, innerForAlice);
    expect(decodeInnerBody(alice, decryptWire(messageKey(alice), aliceFrame).plaintext)).toEqual(
      utf8ToBytes('안녕'),
    );
    expect(() => decryptWire(messageKey(carol), aliceFrame)).toThrow();
  });

  it('changes K_epoch when the original membership generation changes', () => {
    const before = header('alice');
    const after = { ...before, membershipEpoch: before.membershipEpoch + 1n };
    expect(deriveEpochKey(root, before)).not.toEqual(deriveEpochKey(root, after));
  });
});
