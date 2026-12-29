/**
 * Ed25519 → X25519 변환 정합성 (PROTOCOL_SPEC § 5.4 · X3DH DH1/DH2).
 *
 * · Edwards → Montgomery 변환 (`toMontgomery` · `toMontgomerySecret`) 이
 *   DH 대칭성을 유지하는지 · 정식 골든 벡터로 검증.
 *
 * · RFC 상 · Ed25519 seed(priv) 로 SHA-512 유도 후 clamp 한 값이 X25519 scalar 이고,
 *   Ed25519 pub 의 y-좌표를 Montgomery u 로 사상한 것이 X25519 pub.
 *
 * · 방법: RFC 8032 §7.1 벡터의 Ed25519 keypair 두 쌍 → X25519 로 변환 →
 *   x25519Dh(edPrivToX25519(A.priv), edPubToX25519(B.pub))
 *   x25519Dh(edPrivToX25519(B.priv), edPubToX25519(A.pub))
 *   두 값이 일치해야 함 (DH 대칭).
 * · 또한 각 pub 변환 결과가 · priv 변환 후 x25519PubFromPriv 와 일치해야 함.
 */

import {
  x25519Dh,
  x25519PubFromPriv,
  ed25519PubFromPriv,
  ed25519PubToX25519,
  ed25519PrivToX25519,
  ed25519GenerateKeyPair,
  x25519GenerateKeyPair,
} from '@/crypto/normal/primitives';

function hex(s: string): Uint8Array {
  const clean = s.replace(/\s+/g, '');
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}
function toHex(u: Uint8Array): string {
  return Array.from(u)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

// RFC 8032 §7.1 · TEST 1 · Ed25519 keypair A
const A_ED_PRIV = hex('9d61b19deffd5a60ba844af492ec2cc4' + '4449c5697b326919703bac031cae7f60');
const A_ED_PUB = hex('d75a980182b10ab7d54bfed3c964073a' + '0ee172f3daa62325af021a68f707511a');

// RFC 8032 §7.1 · TEST 2 · Ed25519 keypair B
const B_ED_PRIV = hex('4ccd089b28ff96da9db6c346ec114e0f' + '5b8a319f35aba624da8cf6ed4fb8a6fb');
const B_ED_PUB = hex('3d4017c3e843895a92b70aa74d1b7ebc' + '9c982ccf2ec4968cc0cd55f12af4660c');

describe('Ed25519 ↔ X25519 · 변환 정합성', () => {
  it('vector A · ed25519 priv/pub 계약 (RFC 8032 §7.1 TEST 1)', () => {
    expect(toHex(ed25519PubFromPriv(A_ED_PRIV))).toBe(toHex(A_ED_PUB));
  });

  it('vector B · ed25519 priv/pub 계약 (RFC 8032 §7.1 TEST 2)', () => {
    expect(toHex(ed25519PubFromPriv(B_ED_PRIV))).toBe(toHex(B_ED_PUB));
  });

  it('priv 변환 → pub 재계산 · pub 변환 결과와 일치 (A)', () => {
    const aXpriv = ed25519PrivToX25519(A_ED_PRIV);
    const aXpubFromPriv = x25519PubFromPriv(aXpriv);
    const aXpubFromEdPub = ed25519PubToX25519(A_ED_PUB);
    expect(toHex(aXpubFromPriv)).toBe(toHex(aXpubFromEdPub));
    expect(aXpubFromPriv.length).toBe(32);
  });

  it('priv 변환 → pub 재계산 · pub 변환 결과와 일치 (B)', () => {
    const bXpriv = ed25519PrivToX25519(B_ED_PRIV);
    const bXpubFromPriv = x25519PubFromPriv(bXpriv);
    const bXpubFromEdPub = ed25519PubToX25519(B_ED_PUB);
    expect(toHex(bXpubFromPriv)).toBe(toHex(bXpubFromEdPub));
  });

  it('DH 대칭 · A(Xpriv) × B(Xpub)  ==  B(Xpriv) × A(Xpub)', () => {
    const aXpriv = ed25519PrivToX25519(A_ED_PRIV);
    const aXpub = ed25519PubToX25519(A_ED_PUB);
    const bXpriv = ed25519PrivToX25519(B_ED_PRIV);
    const bXpub = ed25519PubToX25519(B_ED_PUB);

    const shared1 = x25519Dh(aXpriv, bXpub);
    const shared2 = x25519Dh(bXpriv, aXpub);
    expect(toHex(shared1)).toBe(toHex(shared2));
    expect(shared1.length).toBe(32);
  });

  it('X3DH-style · Ed identity(A) × X25519 상대(BobX) DH · 양방향 일치', () => {
    // Alice · Ed25519 identity
    // Bob · X25519 임시키 (예: signed prekey 나 one-time prekey)
    const aliceXpriv = ed25519PrivToX25519(A_ED_PRIV);
    const aliceXpub = ed25519PubToX25519(A_ED_PUB);
    const bobX = x25519GenerateKeyPair();

    const shared1 = x25519Dh(aliceXpriv, bobX.pub); // Alice 쪽
    const shared2 = x25519Dh(bobX.priv, aliceXpub); // Bob 쪽
    expect(toHex(shared1)).toBe(toHex(shared2));
  });

  it('random keypair · 매 실행 · 대칭 DH 성립', () => {
    // 랜덤 Ed25519 keypair 두 쌍 · 변환 → DH 대칭 확인 (regression)
    const a = ed25519GenerateKeyPair();
    const b = ed25519GenerateKeyPair();

    const aXpriv = ed25519PrivToX25519(a.priv);
    const aXpub = ed25519PubToX25519(a.pub);
    const bXpriv = ed25519PrivToX25519(b.priv);
    const bXpub = ed25519PubToX25519(b.pub);

    // pub 변환 · priv 변환 결과 재계산 pub 과 일치
    expect(toHex(x25519PubFromPriv(aXpriv))).toBe(toHex(aXpub));
    expect(toHex(x25519PubFromPriv(bXpriv))).toBe(toHex(bXpub));

    // DH 대칭
    const shared1 = x25519Dh(aXpriv, bXpub);
    const shared2 = x25519Dh(bXpriv, aXpub);
    expect(toHex(shared1)).toBe(toHex(shared2));
  });
});
