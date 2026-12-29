import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { TextDecoder } from 'node:util';

/**
 * Guard against committing non-text source. PR #13 shipped a raw U+0000 byte in
 * a string literal, which made git classify the file as BINARY — so the diff
 * (including security-critical zeroize logic) was hidden from review. This test
 * fails CI if any src/__tests__ `.ts`/`.tsx` file contains a NUL byte, a stray
 * control byte, or an invalid UTF-8 sequence. Keep source reviewable text.
 */

const ROOTS = [join(__dirname, '..', 'src'), __dirname];
const EXTENSIONS = ['.ts', '.tsx'];
// Tab, LF, CR are the only control bytes a text source file may contain.
const ALLOWED_CONTROL = new Set([0x09, 0x0a, 0x0d]);

function walk(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...walk(full));
    } else if (EXTENSIONS.some((ext) => entry.name.endsWith(ext))) {
      found.push(full);
    }
  }
  return found;
}

interface Violation {
  kind: string;
  offset: number;
}

export function scanBytes(buffer: Buffer): Violation | null {
  for (let i = 0; i < buffer.length; i += 1) {
    const byte = buffer[i];
    if (byte < 0x20 && !ALLOWED_CONTROL.has(byte)) {
      const hex = `0x${byte.toString(16).padStart(2, '0')}`;
      return { kind: byte === 0x00 ? 'NUL byte (0x00)' : `control byte ${hex}`, offset: i };
    }
    if (byte === 0x7f) {
      return { kind: 'DEL byte (0x7f)', offset: i };
    }
  }
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    return { kind: 'invalid UTF-8 sequence', offset: -1 };
  }
  return null;
}

describe('scanBytes detector', () => {
  it('flags a NUL byte at its offset', () => {
    const violation = scanBytes(Buffer.from('abc\x00def', 'latin1'));
    expect(violation?.kind).toContain('NUL');
    expect(violation?.offset).toBe(3);
  });

  it('flags a stray control byte', () => {
    expect(scanBytes(Buffer.from('ok\x07', 'latin1'))?.kind).toContain('0x07');
  });

  it('flags invalid UTF-8', () => {
    expect(scanBytes(Buffer.from([0x61, 0xff, 0x62]))?.kind).toContain('UTF-8');
  });

  it('passes valid UTF-8 incl. Korean, emoji, tab and newline', () => {
    expect(scanBytes(Buffer.from('한국어 🔐\tline\n', 'utf8'))).toBeNull();
  });
});

describe('source files are reviewable UTF-8 text', () => {
  const files = ROOTS.flatMap((root) => walk(root));

  it('finds source files to scan', () => {
    expect(files.length).toBeGreaterThan(0);
  });

  it.each(files)('%s contains no NUL/control/invalid-UTF8 bytes', (file) => {
    const violation = scanBytes(readFileSync(file));
    expect(violation ? `${file}: ${violation.kind} at byte ${violation.offset}` : null).toBeNull();
  });
});
