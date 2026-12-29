import { p256 } from '@noble/curves/nist.js';

import { generateRoomKey, unwrapRoomKey } from '@/crypto/secret-room-key-crypto';
import { buildPerSenderRows } from '@/features/chats/secret-room-model';

/**
 * Locks the v3 per-sender 4-wrap DIRECTIONS: each of the four wraps must unwrap
 * to the right send key with the right module's private key, so a swap goes RED.
 * This is the correctness core of real cross-device secret-room creation.
 */
describe('buildPerSenderRows (v3 4-wrap)', () => {
  const myPriv = p256.utils.randomSecretKey();
  const myPub = p256.getPublicKey(myPriv, false);
  const peerPriv = p256.utils.randomSecretKey();
  const peerPub = p256.getPublicKey(peerPriv, false);

  const kSelf = generateRoomKey(); // K_A — my send key
  const kPeer = generateRoomKey(); // K_B — the peer's send key

  const rows = buildPerSenderRows({
    me: 'alice',
    peer: 'bob',
    kSelf,
    kPeer,
    myModulePublicKey: myPub,
    peerModulePublicKey: peerPub,
  });

  it('labels the rows by sender', () => {
    expect(rows.me.sender).toBe('alice');
    expect(rows.peer.sender).toBe('bob');
  });

  it('row(me)=K_A: my chip unwraps for_sender, peer chip unwraps for_recipient', () => {
    expect(unwrapRoomKey(rows.me.wrapped_for_sender, myPriv)).toEqual(kSelf);
    expect(unwrapRoomKey(rows.me.wrapped_for_recipient, peerPriv)).toEqual(kSelf);
  });

  it('row(peer)=K_B: peer chip unwraps for_sender, my chip unwraps for_recipient', () => {
    expect(unwrapRoomKey(rows.peer.wrapped_for_sender, peerPriv)).toEqual(kPeer);
    expect(unwrapRoomKey(rows.peer.wrapped_for_recipient, myPriv)).toEqual(kPeer);
  });

  it('gate view: creator (alice) recovers K_A via row(me).for_sender + K_B via row(peer).for_recipient', () => {
    // Alice's BLE gate: self ROOM_OPEN uses get_per_sender_key(me, viewer=me)=for_sender,
    // peer ROOM_OPEN uses get_per_sender_key(peer, viewer=me)=for_recipient.
    expect(unwrapRoomKey(rows.me.wrapped_for_sender, myPriv)).toEqual(kSelf);
    expect(unwrapRoomKey(rows.peer.wrapped_for_recipient, myPriv)).toEqual(kPeer);
  });

  it('wraps to different modules differ (not the same blob)', () => {
    expect(rows.me.wrapped_for_sender).not.toEqual(rows.me.wrapped_for_recipient);
  });
});
