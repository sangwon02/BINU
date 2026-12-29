/**
 * 보안 파일 글자 다루기 — B200 Python 과 같은 공백 · 길이 · 해시(규격 2절).
 * 보이지 않는 글자는 소스에 그대로 두지 않고 코드 포인트로 만든다.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, concatBytes, utf8ToBytes } from '@noble/hashes/utils.js';

import {
  clip,
  cpLen,
  cpSlice,
  norm,
  oneLine,
  PY_WS_SOURCE,
  pyStrip,
  saltId,
  termHasher,
  utf8Length,
} from '@/features/policy/normalize';

const U = (...codePoints: number[]) => String.fromCodePoint(...codePoints);
const BOM = U(0xfeff);
const EMOJI = U(0x1f600);

/** Python `str.isspace()` 가 참인 29자(py -3 로 확인). */
const PY_SPACES = [
  0x9, 0xa, 0xb, 0xc, 0xd, 0x1c, 0x1d, 0x1e, 0x1f, 0x20, 0x85, 0xa0, 0x1680, 0x2000, 0x2001, 0x2002,
  0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200a, 0x2028, 0x2029, 0x202f, 0x205f,
  0x3000,
];

describe('norm — NFKC → 소문자 → Python 공백 전부 제거', () => {
  it('전각 · 합자 · 괄호 문자', () => {
    expect(norm('ＡＢＣ 코드')).toBe('abc코드');
    expect(norm(`${U(0x321c)}비누`)).toBe('(주)비누');
    expect(norm(`${U(0xfb01)}le`)).toBe('file');
    expect(norm(`${U(0x216b)}장`)).toBe('xii장');
  });

  it('JS \\s 가 놓치는 공백도 지운다', () => {
    expect(norm(`Project${U(0x3000)}X`)).toBe('projectx');
    expect(norm(`코드${U(0x1c)}하나`)).toBe('코드하나');
    expect(norm(`코드${U(0x85)}네임`)).toBe('코드네임');
    expect(norm(`가${U(0x2028)}나다`)).toBe('가나다');
    expect(norm(`a${U(...PY_SPACES)}b`)).toBe('ab');
    expect(PY_SPACES).toHaveLength(29);
  });

  it('BOM 은 공백이 아니라 남는다(Python 과 같다)', () => {
    expect(norm(`가${BOM}나`)).toBe(`가${BOM}나`);
  });

  it('특수 소문자 규칙도 Python lower 와 같다', () => {
    expect(norm(`${U(0x130)}stanbul`)).toBe(`i${U(0x307)}stanbul`);
    expect(norm(U(0x39f, 0x394, 0x39f, 0x3a3))).toBe(U(0x3bf, 0x3b4, 0x3bf, 0x3c2));
  });
});

describe('pyStrip — Python str.strip()', () => {
  it('앞뒤의 Python 공백만 지운다', () => {
    expect(pyStrip(`${U(0x1c, 0x85, 0x3000)} 가 나 ${U(0xa0, 0x2028)}`)).toBe('가 나');
    expect(pyStrip('\t\r\n x \v\f')).toBe('x');
  });

  it('BOM 은 지우지 않는다(JS trim 과 다르다)', () => {
    expect(pyStrip(`${BOM}# 보안 파일`)).toBe(`${BOM}# 보안 파일`);
    expect(`${BOM}x`.trim()).toBe('x');
  });

  it('지우는 글자는 PY_WS_SOURCE 와 같다(BMP 전부 맞춰 본다)', () => {
    const ws = new RegExp(`^${PY_WS_SOURCE}$`);
    const mismatched: number[] = [];
    for (let c = 0; c <= 0xffff; c++) {
      if (c >= 0xd800 && c <= 0xdfff) continue;
      const ch = String.fromCharCode(c);
      const stripped = pyStrip(`${ch}a${ch}`);
      if ((stripped === 'a') !== ws.test(ch)) mismatched.push(c);
    }
    expect(mismatched).toEqual([]);
    expect(PY_SPACES.every((c) => pyStrip(U(c)) === '')).toBe(true);
  });

  it('공백만 · 빈 글 · 안쪽 공백은 그대로', () => {
    expect(pyStrip('')).toBe('');
    expect(pyStrip(U(...PY_SPACES))).toBe('');
    expect(pyStrip(`a${U(...PY_SPACES)}b`)).toBe(`a${U(...PY_SPACES)}b`);
  });

  it('안쪽에 아주 긴 공백이 있어도 바로 끝난다(정규식은 제곱으로 느렸다)', () => {
    const line = `- 용어: a${' '.repeat(100_000)}b`;
    const edged = `${U(0x3000).repeat(100_000)}x${' '.repeat(100_000)}`;
    const started = Date.now();
    expect(pyStrip(line)).toBe(line);
    expect(pyStrip(edged)).toBe('x');
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe('길이는 코드 포인트', () => {
  it('cpLen · cpSlice', () => {
    expect(cpLen(`a${EMOJI}b`)).toBe(3);
    expect(`a${EMOJI}b`.length).toBe(4);
    expect(cpSlice(`${EMOJI}${EMOJI}가`, 2)).toBe(`${EMOJI}${EMOJI}`);
  });

  it('clip 은 n 자 넘을 때만 자르고 … 를 붙인다(서로게이트 쌍을 가르지 않는다)', () => {
    expect(clip('abc', 3)).toBe('abc');
    expect(clip('abcd', 3)).toBe('abc…');
    expect(clip(EMOJI.repeat(4), 3)).toBe(`${EMOJI.repeat(3)}…`);
    expect(clip(`가${EMOJI}나`, 2)).toBe(`가${EMOJI}…`);
  });

  it('utf8Length', () => {
    expect(utf8Length('가')).toBe(3);
    expect(utf8Length(EMOJI)).toBe(4);
    expect(utf8Length(BOM)).toBe(3);
  });
});

describe('oneLine — \\r\\n → \\r → \\n 순서로 공백 하나', () => {
  it('세 가지 줄바꿈', () => {
    expect(oneLine('a\r\nb\rc\nd')).toBe('a b c d');
    expect(oneLine('a\r\n\r\nb')).toBe('a  b');
    // \n\r 은 줄바꿈 둘(학습 코드와 같다).
    expect(oneLine('a\n\rb')).toBe('a  b');
  });
});

describe('용어 해시', () => {
  const SALT = Uint8Array.from({ length: 16 }, (_, i) => i);

  it('sha256(salt ‖ utf8(norm)) 16진 — Python hashlib 과 같은 값', () => {
    const hash = termHasher(SALT);
    expect(hash('비밀코드')).toBe(
      '12c0c9e2e5daa1d141c2df2e683e4f81fc536b13613377e978f91c37fbd58d9e',
    );
    expect(hash(norm(`Project${U(0x3000)}X`))).toBe(
      '68c5c0d5ba904332e942ca1955cbbde25af0d9fb582bccb79ef6a0d4c332b60a',
    );
    expect(hash(norm('ＡＢＣ코드'))).toBe(
      '75e72425e9405aa8ab6076abb655f5771b50db8e6f483cbbf6196c7cc191e98c',
    );
  });

  it('복제해 쓰므로 여러 번 불러도 같고, 평범한 sha256 과 같다', () => {
    const hash = termHasher(SALT);
    const plain = bytesToHex(sha256(concatBytes(SALT, utf8ToBytes('기밀'))));
    expect(hash('기밀')).toBe(plain);
    expect(hash('기밀')).toBe(plain);
    expect(hash('다른 말')).not.toBe(plain);
  });

  it('솔트가 다르면 다른 해시', () => {
    const other = Uint8Array.from({ length: 16 }, (_, i) => 255 - i);
    expect(termHasher(other)('비밀코드')).not.toBe(termHasher(SALT)('비밀코드'));
  });

  it('saltId 는 sha256(salt) 앞 16자', () => {
    expect(saltId(SALT)).toBe('be45cb2605bf36be');
  });
});
