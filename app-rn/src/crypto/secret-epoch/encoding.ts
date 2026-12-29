import { concatBytes, utf8ToBytes } from '@noble/hashes/utils.js';

export const MAX_U64 = (1n << 64n) - 1n;

export function fixed(bytes: Uint8Array, length: number): Uint8Array {
  if (!(bytes instanceof Uint8Array) || bytes.length !== length) {
    throw new Error(`Expected ${length} bytes`);
  }
  return bytes;
}

export function textField(value: string): Uint8Array {
  const bytes = utf8ToBytes(value);
  if (bytes.length > 65535) throw new Error('Text field too long');
  return concatBytes(integer(bytes.length, 2), bytes);
}

export function validateIdentifier(value: string): void {
  // Match the room-author firmware's UTF-8 ID rules, without normalization.
  if (typeof value !== 'string' || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw new Error('Invalid identifier');
  }
  const bytes = utf8ToBytes(value);
  if (
    bytes.length < 1 ||
    bytes.length > 96 ||
    new TextDecoder('utf-8', { fatal: true }).decode(bytes) !== value
  ) {
    throw new Error('Invalid identifier');
  }
}

export function integer(value: number, length: 1 | 2 | 4): Uint8Array {
  if (!Number.isSafeInteger(value) || value < 0 || value >= 2 ** (length * 8)) {
    throw new Error('Integer out of range');
  }
  const bytes = new Uint8Array(length);
  let remaining = value;
  for (let i = length - 1; i >= 0; i -= 1) {
    bytes[i] = remaining & 255;
    remaining = Math.floor(remaining / 256);
  }
  return bytes;
}

export function u64(value: bigint): Uint8Array {
  if (typeof value !== 'bigint' || value < 0n || value > MAX_U64) {
    throw new Error('Expected unsigned 64-bit bigint');
  }
  const bytes = new Uint8Array(8);
  let remaining = value;
  for (let i = 7; i >= 0; i -= 1) {
    bytes[i] = Number(remaining & 255n);
    remaining >>= 8n;
  }
  return bytes;
}

export class Reader {
  private offset = 0;
  constructor(private readonly bytes: Uint8Array) {}
  take(length: number): Uint8Array {
    if (this.offset + length > this.bytes.length) throw new Error('Truncated epoch frame');
    const result = this.bytes.slice(this.offset, this.offset + length);
    this.offset += length;
    return result;
  }
  integer(length: 1 | 2 | 4): number {
    return this.take(length).reduce((value, byte) => value * 256 + byte, 0);
  }
  u64(): bigint {
    return this.take(8).reduce((value, byte) => (value << 8n) | BigInt(byte), 0n);
  }
  text(): string {
    return new TextDecoder('utf-8', { fatal: true }).decode(this.take(this.integer(2)));
  }
  rest(): Uint8Array {
    return this.take(this.bytes.length - this.offset);
  }
}
