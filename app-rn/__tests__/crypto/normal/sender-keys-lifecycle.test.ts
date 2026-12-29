/**
 * Sender Keys · Group Lifecycle tests (PROTOCOL_SPEC § 7.2 · § 7.5 · § 13.3)
 *
 * Task-spec coverage (12 items):
 *   1. createGroup — empty otherChains · distribution.senderId === ownerId
 *   2. createGroup produces valid distribution — encode/decode round-trip
 *   3. inviteMember — returns caller's current distribution · caller unchanged
 *   4. leaveGroup rekey — new state has fresh chainKey · leaver dropped
 *   5. leaveGroup · MemberNotFound — leavingMemberId not in state → throws
 *   6. receiveSeed — installs into otherChains · existing entries preserved
 *   7. receiveSeed idempotency — same seed twice → REPLACE (last-write-wins)
 *   8. Distribution encode/decode round-trip — JSON base64 conversions
 *   9. Distribution decode fail-closed — missing/wrong-length/non-base64 → throw
 *  10. Full E2E · Alice + Bob + Charlie · seed exchange · consistent state
 *  11. Server API encode/decode — round-trip for each endpoint
 *  12. CreateGroupRequest empty initialMembers — allowed
 */

import { fromBase64, toBase64 } from '@/crypto/encoding';
import {
  CreateGroupRequest,
  CreateGroupResponse,
  GroupMembersResponse,
  InvalidDistribution,
  InvalidGroupOp,
  InviteMemberRequest,
  InviteMemberResponse,
  LeaveGroupRequest,
  LeaveGroupResponse,
  LifecycleError,
  MemberNotFound,
  SenderKeyDistribution,
  SenderKeyDistributionRequest,
  SenderKeyDistributionResponse,
  createGroup,
  decodeCreateGroupRequest,
  decodeCreateGroupResponse,
  decodeGroupMembersResponse,
  decodeInviteMemberRequest,
  decodeInviteMemberResponse,
  decodeLeaveGroupRequest,
  decodeLeaveGroupResponse,
  decodeSenderKeyDistribution,
  decodeSenderKeyDistributionRequest,
  decodeSenderKeyDistributionResponse,
  encodeCreateGroupRequest,
  encodeCreateGroupResponse,
  encodeGroupMembersResponse,
  encodeInviteMemberRequest,
  encodeInviteMemberResponse,
  encodeLeaveGroupRequest,
  encodeLeaveGroupResponse,
  encodeSenderKeyDistribution,
  encodeSenderKeyDistributionRequest,
  encodeSenderKeyDistributionResponse,
  envelopeBase64ToBytes,
  envelopeBytesToBase64,
  inviteMember,
  leaveGroup,
  receiveSeed,
} from '@/crypto/normal/sender-keys';

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

describe('createGroup (§ 7.2 step 1)', () => {
  it('returns state with empty otherChains and a distribution matching ownerId', () => {
    const { ownerState, ownerDistribution } = createGroup({
      ownerId: 'alice',
      memberIds: ['bob', 'charlie'],
      groupId: 'group-1',
    });

    expect(ownerState.otherChains.size).toBe(0);
    expect(ownerState.ownChain.chainKey.length).toBe(32);
    expect(ownerState.ownChain.signingPriv.length).toBe(32);
    expect(ownerState.ownChain.signingPub.length).toBe(32);
    expect(ownerState.ownChain.messageNumber).toBe(0);

    expect(ownerDistribution.groupId).toBe('group-1');
    expect(ownerDistribution.senderId).toBe('alice');
    expect(ownerDistribution.chainKey.length).toBe(32);
    expect(ownerDistribution.signingPub.length).toBe(32);
    expect(ownerDistribution.messageNumber).toBe(0);

    // Distribution's chainKey/signingPub match owner state (same seed).
    expect(bytesEqual(ownerDistribution.chainKey, ownerState.ownChain.chainKey)).toBe(true);
    expect(bytesEqual(ownerDistribution.signingPub, ownerState.ownChain.signingPub)).toBe(true);
  });

  it('produces a distribution that survives encode/decode round-trip', () => {
    const { ownerDistribution } = createGroup({
      ownerId: 'alice',
      memberIds: [],
      groupId: 'group-empty',
    });
    const bytes = encodeSenderKeyDistribution(ownerDistribution);
    const decoded = decodeSenderKeyDistribution(bytes);

    expect(decoded.groupId).toBe(ownerDistribution.groupId);
    expect(decoded.senderId).toBe(ownerDistribution.senderId);
    expect(decoded.messageNumber).toBe(ownerDistribution.messageNumber);
    expect(bytesEqual(decoded.chainKey, ownerDistribution.chainKey)).toBe(true);
    expect(bytesEqual(decoded.signingPub, ownerDistribution.signingPub)).toBe(true);
  });

  it('rejects ownerId in memberIds', () => {
    expect(() => createGroup({ ownerId: 'alice', memberIds: ['alice'], groupId: 'g' })).toThrow(
      InvalidGroupOp,
    );
  });

  it('rejects missing groupId', () => {
    expect(() => createGroup({ ownerId: 'alice', memberIds: ['bob'], groupId: '' })).toThrow(
      InvalidGroupOp,
    );
  });
});

describe('inviteMember (§ 7.5 · caller state unchanged)', () => {
  it('returns caller distribution matching current ownChain · caller state unchanged', () => {
    const { ownerState } = createGroup({
      ownerId: 'alice',
      memberIds: ['bob'],
      groupId: 'g-1',
    });

    // Snapshot fields we care about (immutability check).
    const chainKeyBefore = new Uint8Array(ownerState.ownChain.chainKey);
    const signingPubBefore = new Uint8Array(ownerState.ownChain.signingPub);
    const msgNumBefore = ownerState.ownChain.messageNumber;

    const { distribution } = inviteMember({
      state: ownerState,
      callerId: 'alice',
      newMemberId: 'dave',
      groupId: 'g-1',
    });

    expect(distribution.groupId).toBe('g-1');
    expect(distribution.senderId).toBe('alice');
    expect(bytesEqual(distribution.chainKey, chainKeyBefore)).toBe(true);
    expect(bytesEqual(distribution.signingPub, signingPubBefore)).toBe(true);
    expect(distribution.messageNumber).toBe(msgNumBefore);

    // Caller state unchanged.
    expect(bytesEqual(ownerState.ownChain.chainKey, chainKeyBefore)).toBe(true);
    expect(bytesEqual(ownerState.ownChain.signingPub, signingPubBefore)).toBe(true);
    expect(ownerState.ownChain.messageNumber).toBe(msgNumBefore);
  });

  it('rejects newMemberId equal to callerId', () => {
    const { ownerState } = createGroup({ ownerId: 'a', memberIds: [], groupId: 'g' });
    expect(() =>
      inviteMember({ state: ownerState, callerId: 'a', newMemberId: 'a', groupId: 'g' }),
    ).toThrow(InvalidGroupOp);
  });
});

describe('leaveGroup rekey (§ 7.5 · 탈퇴)', () => {
  it('generates a fresh ownChain and drops the leaver from otherChains', () => {
    // Alice + Bob + Charlie group · everyone has seeds.
    const alice = createGroup({
      ownerId: 'alice',
      memberIds: ['bob', 'charlie'],
      groupId: 'g',
    });

    // Simulate Alice having received Bob's and Charlie's seeds.
    const bobSeed: SenderKeyDistribution = {
      groupId: 'g',
      senderId: 'bob',
      chainKey: new Uint8Array(32).fill(0xbb),
      signingPub: new Uint8Array(32).fill(0xb1),
      messageNumber: 0,
    };
    const charlieSeed: SenderKeyDistribution = {
      groupId: 'g',
      senderId: 'charlie',
      chainKey: new Uint8Array(32).fill(0xcc),
      signingPub: new Uint8Array(32).fill(0xc1),
      messageNumber: 0,
    };
    let state = receiveSeed({ state: alice.ownerState, distribution: bobSeed });
    state = receiveSeed({ state, distribution: charlieSeed });

    const oldChainKey = new Uint8Array(state.ownChain.chainKey);
    const oldSigningPub = new Uint8Array(state.ownChain.signingPub);

    // Bob leaves.
    const { newState, newDistribution } = leaveGroup({
      state,
      callerId: 'alice',
      leavingMemberId: 'bob',
      remainingMemberIds: ['charlie'],
      groupId: 'g',
    });

    // Fresh own chain — chainKey/signingPub different from before (with
    // overwhelming probability from CSPRNG).
    expect(bytesEqual(newState.ownChain.chainKey, oldChainKey)).toBe(false);
    expect(bytesEqual(newState.ownChain.signingPub, oldSigningPub)).toBe(false);
    expect(newState.ownChain.messageNumber).toBe(0);

    // Bob dropped from otherChains · Charlie preserved.
    expect(newState.otherChains.has('bob')).toBe(false);
    expect(newState.otherChains.has('charlie')).toBe(true);
    expect(bytesEqual(newState.otherChains.get('charlie')!.chainKey, charlieSeed.chainKey)).toBe(
      true,
    );

    // Distribution matches new own chain.
    expect(newDistribution.senderId).toBe('alice');
    expect(newDistribution.groupId).toBe('g');
    expect(bytesEqual(newDistribution.chainKey, newState.ownChain.chainKey)).toBe(true);
    expect(bytesEqual(newDistribution.signingPub, newState.ownChain.signingPub)).toBe(true);
  });

  it('throws MemberNotFound when leavingMemberId is not in otherChains', () => {
    const { ownerState } = createGroup({
      ownerId: 'alice',
      memberIds: ['bob'],
      groupId: 'g',
    });
    // Alice has NOT received Bob's seed yet · otherChains empty.
    expect(() =>
      leaveGroup({
        state: ownerState,
        callerId: 'alice',
        leavingMemberId: 'bob',
        remainingMemberIds: [],
        groupId: 'g',
      }),
    ).toThrow(MemberNotFound);
  });

  it('rejects caller as leaver', () => {
    const { ownerState } = createGroup({ ownerId: 'a', memberIds: [], groupId: 'g' });
    expect(() =>
      leaveGroup({
        state: ownerState,
        callerId: 'a',
        leavingMemberId: 'a',
        remainingMemberIds: [],
        groupId: 'g',
      }),
    ).toThrow(InvalidGroupOp);
  });
});

describe('receiveSeed (§ 7.2 step 3)', () => {
  it('installs the seed into otherChains and preserves existing entries', () => {
    const { ownerState } = createGroup({
      ownerId: 'alice',
      memberIds: ['bob', 'charlie'],
      groupId: 'g',
    });
    const bobSeed: SenderKeyDistribution = {
      groupId: 'g',
      senderId: 'bob',
      chainKey: new Uint8Array(32).fill(0x11),
      signingPub: new Uint8Array(32).fill(0x22),
      messageNumber: 0,
    };
    const charlieSeed: SenderKeyDistribution = {
      groupId: 'g',
      senderId: 'charlie',
      chainKey: new Uint8Array(32).fill(0x33),
      signingPub: new Uint8Array(32).fill(0x44),
      messageNumber: 5,
    };

    const s1 = receiveSeed({ state: ownerState, distribution: bobSeed });
    expect(s1.otherChains.has('bob')).toBe(true);
    expect(s1.otherChains.size).toBe(1);
    // Original state unchanged.
    expect(ownerState.otherChains.size).toBe(0);

    const s2 = receiveSeed({ state: s1, distribution: charlieSeed });
    expect(s2.otherChains.has('bob')).toBe(true);
    expect(s2.otherChains.has('charlie')).toBe(true);
    expect(s2.otherChains.size).toBe(2);

    const charlie = s2.otherChains.get('charlie')!;
    expect(bytesEqual(charlie.chainKey, charlieSeed.chainKey)).toBe(true);
    expect(bytesEqual(charlie.signingPub, charlieSeed.signingPub)).toBe(true);
    expect(charlie.messageNumber).toBe(5);
  });

  it('is idempotent under REPLACE semantics — receiving same seed twice keeps latest', () => {
    const { ownerState } = createGroup({
      ownerId: 'alice',
      memberIds: ['bob'],
      groupId: 'g',
    });
    const seedV1: SenderKeyDistribution = {
      groupId: 'g',
      senderId: 'bob',
      chainKey: new Uint8Array(32).fill(0xa1),
      signingPub: new Uint8Array(32).fill(0xa2),
      messageNumber: 0,
    };
    // Simulate a rekey re-issuance of the same senderId (bob leaves & rejoins,
    // or bob rekeys after someone else left) — chainKey rotates.
    const seedV2: SenderKeyDistribution = {
      groupId: 'g',
      senderId: 'bob',
      chainKey: new Uint8Array(32).fill(0xb1),
      signingPub: new Uint8Array(32).fill(0xb2),
      messageNumber: 7,
    };

    const s1 = receiveSeed({ state: ownerState, distribution: seedV1 });
    const s2 = receiveSeed({ state: s1, distribution: seedV2 });

    // Second install REPLACES the first (last-write-wins). See lifecycle.ts
    // design decision note.
    expect(s2.otherChains.size).toBe(1);
    const bob = s2.otherChains.get('bob')!;
    expect(bytesEqual(bob.chainKey, seedV2.chainKey)).toBe(true);
    expect(bytesEqual(bob.signingPub, seedV2.signingPub)).toBe(true);
    expect(bob.messageNumber).toBe(7);
  });
});

describe('SenderKeyDistribution encode/decode', () => {
  it('round-trips arbitrary payloads bit-for-bit', () => {
    const dist: SenderKeyDistribution = {
      groupId: 'group-🚀-unicode',
      senderId: 'user-42',
      chainKey: new Uint8Array(32).map((_, i) => i),
      signingPub: new Uint8Array(32).map((_, i) => 255 - i),
      messageNumber: 12345,
    };
    const bytes = encodeSenderKeyDistribution(dist);
    // Result is utf-8 JSON bytes.
    expect(bytes).toBeInstanceOf(Uint8Array);
    const asStr = new TextDecoder().decode(bytes);
    expect(() => JSON.parse(asStr)).not.toThrow();

    const decoded = decodeSenderKeyDistribution(bytes);
    expect(decoded.groupId).toBe(dist.groupId);
    expect(decoded.senderId).toBe(dist.senderId);
    expect(decoded.messageNumber).toBe(dist.messageNumber);
    expect(bytesEqual(decoded.chainKey, dist.chainKey)).toBe(true);
    expect(bytesEqual(decoded.signingPub, dist.signingPub)).toBe(true);
  });

  it('decode is fail-closed on missing chainKey', () => {
    const bad = new TextEncoder().encode(
      JSON.stringify({
        groupId: 'g',
        senderId: 's',
        signingPub: toBase64(new Uint8Array(32)),
        messageNumber: 0,
      }),
    );
    expect(() => decodeSenderKeyDistribution(bad)).toThrow(InvalidDistribution);
  });

  it('decode is fail-closed on wrong chainKey length', () => {
    const bad = new TextEncoder().encode(
      JSON.stringify({
        groupId: 'g',
        senderId: 's',
        chainKey: toBase64(new Uint8Array(16)), // wrong length
        signingPub: toBase64(new Uint8Array(32)),
        messageNumber: 0,
      }),
    );
    expect(() => decodeSenderKeyDistribution(bad)).toThrow(InvalidDistribution);
  });

  it('decode is fail-closed on wrong signingPub length', () => {
    const bad = new TextEncoder().encode(
      JSON.stringify({
        groupId: 'g',
        senderId: 's',
        chainKey: toBase64(new Uint8Array(32)),
        signingPub: toBase64(new Uint8Array(48)),
        messageNumber: 0,
      }),
    );
    expect(() => decodeSenderKeyDistribution(bad)).toThrow(InvalidDistribution);
  });

  it('decode is fail-closed on non-base64 chainKey', () => {
    const bad = new TextEncoder().encode(
      JSON.stringify({
        groupId: 'g',
        senderId: 's',
        chainKey: '!!!not-base64!!!',
        signingPub: toBase64(new Uint8Array(32)),
        messageNumber: 0,
      }),
    );
    expect(() => decodeSenderKeyDistribution(bad)).toThrow(InvalidDistribution);
  });

  it('decode is fail-closed on missing senderId', () => {
    const bad = new TextEncoder().encode(
      JSON.stringify({
        groupId: 'g',
        chainKey: toBase64(new Uint8Array(32)),
        signingPub: toBase64(new Uint8Array(32)),
        messageNumber: 0,
      }),
    );
    expect(() => decodeSenderKeyDistribution(bad)).toThrow(InvalidDistribution);
  });

  it('decode is fail-closed on negative messageNumber', () => {
    const bad = new TextEncoder().encode(
      JSON.stringify({
        groupId: 'g',
        senderId: 's',
        chainKey: toBase64(new Uint8Array(32)),
        signingPub: toBase64(new Uint8Array(32)),
        messageNumber: -1,
      }),
    );
    expect(() => decodeSenderKeyDistribution(bad)).toThrow(InvalidDistribution);
  });

  it('decode is fail-closed on empty input', () => {
    expect(() => decodeSenderKeyDistribution(new Uint8Array(0))).toThrow(InvalidDistribution);
  });

  it('decode is fail-closed on non-JSON', () => {
    const bad = new TextEncoder().encode('not-json-{[');
    expect(() => decodeSenderKeyDistribution(bad)).toThrow(InvalidDistribution);
  });

  it('encode rejects wrong-length chainKey', () => {
    expect(() =>
      encodeSenderKeyDistribution({
        groupId: 'g',
        senderId: 's',
        chainKey: new Uint8Array(16),
        signingPub: new Uint8Array(32),
        messageNumber: 0,
      }),
    ).toThrow(InvalidDistribution);
  });

  it('LifecycleError is the common base type for lifecycle errors', () => {
    const bad = new TextEncoder().encode(
      JSON.stringify({ groupId: 'g', senderId: 's', messageNumber: 0 }),
    );
    try {
      decodeSenderKeyDistribution(bad);
      fail('expected throw');
    } catch (e) {
      expect(e).toBeInstanceOf(InvalidDistribution);
      expect(e).toBeInstanceOf(LifecycleError);
    }
  });
});

describe('Full E2E · 3-member group (§ 7.2)', () => {
  it('Alice creates → Bob/Charlie receive owner seed → each publishes own → all three consistent', () => {
    // Setup: Alice creates the group.
    const alice = createGroup({
      ownerId: 'alice',
      memberIds: ['bob', 'charlie'],
      groupId: 'g-e2e',
    });

    // Bob and Charlie each generate their own initial state (they were
    // invited · they get a group_id from server + a distribution from Alice).
    const bob = createGroup({
      ownerId: 'bob',
      memberIds: ['alice', 'charlie'],
      groupId: 'g-e2e',
    });
    const charlie = createGroup({
      ownerId: 'charlie',
      memberIds: ['alice', 'bob'],
      groupId: 'g-e2e',
    });
    // NOTE: `createGroup` is used above to bootstrap Bob/Charlie's OWN chain.
    // In real deployment a `bootstrapMemberState` helper (M6/M7) would do this
    // without the ownerId semantics · but for testing the state shape is
    // equivalent.

    // Step 1: Alice → Bob (encode → transport → decode → receiveSeed).
    const aliceDistWire = encodeSenderKeyDistribution(alice.ownerDistribution);
    const aliceDistAtBob = decodeSenderKeyDistribution(aliceDistWire);
    let bobState = receiveSeed({ state: bob.ownerState, distribution: aliceDistAtBob });

    // Step 2: Alice → Charlie.
    const aliceDistAtCharlie = decodeSenderKeyDistribution(aliceDistWire);
    let charlieState = receiveSeed({
      state: charlie.ownerState,
      distribution: aliceDistAtCharlie,
    });

    // Step 3: Bob → Alice + Charlie.
    const bobDist = inviteMember({
      state: bobState,
      callerId: 'bob',
      newMemberId: 'alice', // pushing seed TO alice (semantic ok)
      groupId: 'g-e2e',
    }).distribution;
    const bobDistWire = encodeSenderKeyDistribution(bobDist);
    let aliceState = receiveSeed({
      state: alice.ownerState,
      distribution: decodeSenderKeyDistribution(bobDistWire),
    });
    charlieState = receiveSeed({
      state: charlieState,
      distribution: decodeSenderKeyDistribution(bobDistWire),
    });

    // Step 4: Charlie → Alice + Bob.
    const charlieDist = inviteMember({
      state: charlieState,
      callerId: 'charlie',
      newMemberId: 'alice',
      groupId: 'g-e2e',
    }).distribution;
    const charlieDistWire = encodeSenderKeyDistribution(charlieDist);
    aliceState = receiveSeed({
      state: aliceState,
      distribution: decodeSenderKeyDistribution(charlieDistWire),
    });
    bobState = receiveSeed({
      state: bobState,
      distribution: decodeSenderKeyDistribution(charlieDistWire),
    });

    // Consistency check: all three parties know everyone else's chain seed.
    expect(aliceState.otherChains.has('bob')).toBe(true);
    expect(aliceState.otherChains.has('charlie')).toBe(true);
    expect(bobState.otherChains.has('alice')).toBe(true);
    expect(bobState.otherChains.has('charlie')).toBe(true);
    expect(charlieState.otherChains.has('alice')).toBe(true);
    expect(charlieState.otherChains.has('bob')).toBe(true);

    // Alice's view of Bob's chain matches Bob's own chain (same seed bytes).
    expect(
      bytesEqual(aliceState.otherChains.get('bob')!.chainKey, bobState.ownChain.chainKey),
    ).toBe(true);
    expect(
      bytesEqual(aliceState.otherChains.get('bob')!.signingPub, bobState.ownChain.signingPub),
    ).toBe(true);

    // Charlie's view of Alice's chain matches Alice's own chain.
    expect(
      bytesEqual(charlieState.otherChains.get('alice')!.chainKey, aliceState.ownChain.chainKey),
    ).toBe(true);

    // Bob's view of Charlie matches Charlie's own chain.
    expect(
      bytesEqual(bobState.otherChains.get('charlie')!.chainKey, charlieState.ownChain.chainKey),
    ).toBe(true);
  });
});

describe('Server API (§ 13.3) · encode/decode round-trip', () => {
  it('CreateGroupRequest · round-trip', () => {
    const req: CreateGroupRequest = {
      type: 'normal_group',
      ownerId: 'alice',
      initialMembers: ['bob', 'charlie'],
    };
    const json = encodeCreateGroupRequest(req);
    const back = decodeCreateGroupRequest(json);
    expect(back).toEqual(req);
  });

  it('CreateGroupRequest with empty initialMembers is allowed', () => {
    const req: CreateGroupRequest = {
      type: 'normal_group',
      ownerId: 'alice',
      initialMembers: [],
    };
    const json = encodeCreateGroupRequest(req);
    const back = decodeCreateGroupRequest(json);
    expect(back).toEqual(req);
    expect(back.initialMembers).toEqual([]);
  });

  it('CreateGroupResponse · round-trip', () => {
    const res: CreateGroupResponse = { groupId: 'g-abc-123' };
    const json = encodeCreateGroupResponse(res);
    expect(decodeCreateGroupResponse(json)).toEqual(res);
  });

  it('InviteMemberRequest · round-trip', () => {
    const req: InviteMemberRequest = { groupId: 'g-1', inviteeId: 'dave' };
    const json = encodeInviteMemberRequest(req);
    expect(decodeInviteMemberRequest(json)).toEqual(req);
  });

  it('InviteMemberResponse · round-trip', () => {
    const res: InviteMemberResponse = { ok: true };
    expect(decodeInviteMemberResponse(encodeInviteMemberResponse(res))).toEqual(res);
  });

  it('LeaveGroupRequest · round-trip', () => {
    const req: LeaveGroupRequest = { groupId: 'g-1' };
    expect(decodeLeaveGroupRequest(encodeLeaveGroupRequest(req))).toEqual(req);
  });

  it('LeaveGroupResponse · round-trip', () => {
    const res: LeaveGroupResponse = { ok: true };
    expect(decodeLeaveGroupResponse(encodeLeaveGroupResponse(res))).toEqual(res);
  });

  it('SenderKeyDistributionRequest · round-trip (envelope is opaque base64)', () => {
    const envelopeBytes = new Uint8Array([0x01, 0x02, 0x03, 0xff, 0xfe]);
    const req: SenderKeyDistributionRequest = {
      groupId: 'g-1',
      envelopes: [
        { recipientId: 'bob', envelope: envelopeBytesToBase64(envelopeBytes) },
        { recipientId: 'charlie', envelope: envelopeBytesToBase64(envelopeBytes) },
      ],
    };
    const json = encodeSenderKeyDistributionRequest(req);
    const back = decodeSenderKeyDistributionRequest(json);
    expect(back).toEqual(req);
    // Round-trip the envelope bytes.
    expect(bytesEqual(envelopeBase64ToBytes(back.envelopes[0].envelope), envelopeBytes)).toBe(true);
  });

  it('SenderKeyDistributionResponse · round-trip', () => {
    const res: SenderKeyDistributionResponse = {
      ok: true,
      delivered: ['bob', 'charlie'],
    };
    expect(decodeSenderKeyDistributionResponse(encodeSenderKeyDistributionResponse(res))).toEqual(
      res,
    );
  });

  it('GroupMembersResponse · round-trip', () => {
    const res: GroupMembersResponse = {
      groupId: 'g-1',
      members: ['alice', 'bob', 'charlie'],
    };
    expect(decodeGroupMembersResponse(encodeGroupMembersResponse(res))).toEqual(res);
  });

  it('decode is fail-closed on malformed JSON', () => {
    expect(() => decodeCreateGroupRequest('not-json')).toThrow(InvalidGroupOp);
    expect(() => decodeInviteMemberRequest('{"groupId":42}')).toThrow(InvalidGroupOp);
    expect(() => decodeSenderKeyDistributionRequest('[]')).toThrow(InvalidGroupOp);
    expect(() =>
      decodeSenderKeyDistributionRequest(
        JSON.stringify({ groupId: 'g', envelopes: [{ recipientId: 'r', envelope: '!!' }] }),
      ),
    ).toThrow(InvalidGroupOp);
  });

  it('CreateGroupRequest rejects wrong type value', () => {
    expect(() =>
      encodeCreateGroupRequest({
        // biome-ignore lint/suspicious/noExplicitAny: intentional bad input
        type: 'secret_group' as any,
        ownerId: 'alice',
        initialMembers: [],
      }),
    ).toThrow(InvalidGroupOp);
    const bad = JSON.stringify({
      type: 'secret_group',
      ownerId: 'alice',
      initialMembers: [],
    });
    expect(() => decodeCreateGroupRequest(bad)).toThrow(InvalidGroupOp);
  });
});

describe('envelope helpers', () => {
  it('base64 <-> bytes round-trip matches @/crypto/encoding', () => {
    const bytes = new Uint8Array([0, 1, 2, 3, 250, 251, 252, 253, 254, 255]);
    const b64 = envelopeBytesToBase64(bytes);
    expect(b64).toBe(toBase64(bytes));
    expect(bytesEqual(envelopeBase64ToBytes(b64), fromBase64(b64))).toBe(true);
  });

  it('envelopeBase64ToBytes throws InvalidGroupOp on bad input', () => {
    expect(() => envelopeBase64ToBytes('!!!not-base64!!!')).toThrow(InvalidGroupOp);
  });
});
