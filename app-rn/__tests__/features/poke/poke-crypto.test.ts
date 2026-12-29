import {
  derivePokeRoomKey,
  generatePokeKeyPair,
  openPokeText,
  sealPokeText,
} from '@/features/poke/poke-crypto';

/** 콕 채팅 봉인 — 찌른 쪽 · 반응한 쪽이 같은 열쇠를 얻고, 다른 열쇠로는 못 연다. */
describe('poke-crypto', () => {
  it('both sides derive the same room key and the text round-trips', () => {
    const poker = generatePokeKeyPair();
    const reactor = generatePokeKeyPair();
    expect(poker.publicKey).toHaveLength(44);

    const reactorKey = derivePokeRoomKey({
      myPrivateKey: reactor.privateKey,
      peerPublicKey: poker.publicKey,
      pokerPublicKey: poker.publicKey,
      reactorPublicKey: reactor.publicKey,
    });
    const pokerKey = derivePokeRoomKey({
      myPrivateKey: poker.privateKey,
      peerPublicKey: reactor.publicKey,
      pokerPublicKey: poker.publicKey,
      reactorPublicKey: reactor.publicKey,
    });
    expect(Buffer.from(pokerKey).equals(Buffer.from(reactorKey))).toBe(true);

    const sealed = sealPokeText('ㅋㅋ 왜 불러', reactorKey);
    expect(sealed.ciphertextBody).not.toContain('왜');
    expect(openPokeText(sealed.ciphertextBody, sealed.bodyNonce, pokerKey)).toBe('ㅋㅋ 왜 불러');
  });

  it('a third key cannot open the text', () => {
    const a = generatePokeKeyPair();
    const b = generatePokeKeyPair();
    const c = generatePokeKeyPair();
    const key = derivePokeRoomKey({
      myPrivateKey: a.privateKey,
      peerPublicKey: b.publicKey,
      pokerPublicKey: a.publicKey,
      reactorPublicKey: b.publicKey,
    });
    const wrong = derivePokeRoomKey({
      myPrivateKey: c.privateKey,
      peerPublicKey: b.publicKey,
      pokerPublicKey: a.publicKey,
      reactorPublicKey: b.publicKey,
    });
    const sealed = sealPokeText('hi', key);
    expect(openPokeText(sealed.ciphertextBody, sealed.bodyNonce, wrong)).toBeNull();
  });
});
