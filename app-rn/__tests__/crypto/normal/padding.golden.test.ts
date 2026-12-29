/**
 * Padding 골든 벡터 · Signal 규격 · 160B 배수 (PROTOCOL_SPEC § 2.4a).
 *
 * pad(plaintext) 형식: plaintext || 0x80 || 0x00 × N
 * unpad(pad(x)) === x (round-trip)
 * 다양한 크기 · 경계값 · fail-closed 검증.
 */

import { padPlaintext, unpadPlaintext, PADDING_MULTIPLE } from '@/crypto/normal/padding/padding';

describe('padding · Signal 160B 배수', () => {
  it('빈 plaintext · 160B padded (terminator + 159 × 0x00)', () => {
    const plaintext = new Uint8Array(0);
    const padded = padPlaintext(plaintext);
    expect(padded.length).toBe(160);
    expect(padded[0]).toBe(0x80);
    for (let i = 1; i < 160; i++) {
      expect(padded[i]).toBe(0x00);
    }
  });

  it('1B plaintext · 160B padded', () => {
    const plaintext = new Uint8Array([0x42]);
    const padded = padPlaintext(plaintext);
    expect(padded.length).toBe(160);
    expect(padded[0]).toBe(0x42);
    expect(padded[1]).toBe(0x80);
    for (let i = 2; i < 160; i++) {
      expect(padded[i]).toBe(0x00);
    }
  });

  it('159B plaintext · 160B padded (terminator 채움)', () => {
    const plaintext = new Uint8Array(159).fill(0xaa);
    const padded = padPlaintext(plaintext);
    expect(padded.length).toBe(160);
    expect(padded[158]).toBe(0xaa);
    expect(padded[159]).toBe(0x80);
  });

  it('160B plaintext · 320B padded (한 blk 넘어감)', () => {
    const plaintext = new Uint8Array(160).fill(0xbb);
    const padded = padPlaintext(plaintext);
    expect(padded.length).toBe(320);
    expect(padded[159]).toBe(0xbb);
    expect(padded[160]).toBe(0x80);
    for (let i = 161; i < 320; i++) {
      expect(padded[i]).toBe(0x00);
    }
  });

  it('319B plaintext · 320B padded', () => {
    const plaintext = new Uint8Array(319).fill(0xcc);
    const padded = padPlaintext(plaintext);
    expect(padded.length).toBe(320);
    expect(padded[318]).toBe(0xcc);
    expect(padded[319]).toBe(0x80);
  });

  describe('round-trip · pad → unpad · 원본 복원', () => {
    it.each([0, 1, 7, 159, 160, 161, 999, 1000, 2000, 3200])('plaintext length = %d', (len) => {
      const plaintext = new Uint8Array(len).map((_, i) => (i * 7 + 3) & 0xff);
      const padded = padPlaintext(plaintext);
      expect(padded.length % PADDING_MULTIPLE).toBe(0);
      const recovered = unpadPlaintext(padded);
      expect(Array.from(recovered)).toEqual(Array.from(plaintext));
    });
  });

  describe('unpadPlaintext · fail-closed · 위조 감지', () => {
    it('빈 입력 · InvalidPadding', () => {
      expect(() => unpadPlaintext(new Uint8Array(0))).toThrow(/InvalidPadding/);
    });

    it('길이 · 160 배수 아님 · InvalidPadding', () => {
      const notMultiple = new Uint8Array(100);
      notMultiple[99] = 0x80;
      expect(() => unpadPlaintext(notMultiple)).toThrow(/InvalidPadding/);
    });

    it('terminator (0x80) 없음 · InvalidPadding', () => {
      const invalid = new Uint8Array(160); // all zeros · no 0x80
      expect(() => unpadPlaintext(invalid)).toThrow(/InvalidPadding/);
    });

    it('terminator 위에 non-zero 있음 · InvalidPadding (역스캔)', () => {
      // 마지막이 non-zero 인데 0x80 이 아님 · InvalidPadding
      const invalid = new Uint8Array(160);
      invalid[10] = 0x80;
      invalid[159] = 0x99; // 0x80 아닌 non-zero
      expect(() => unpadPlaintext(invalid)).toThrow(/InvalidPadding/);
    });
  });
});
