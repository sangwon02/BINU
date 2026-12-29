/**
 * PC 에 남기는 모든 것(연결 정보 · 신원 키 · 세션 · 메시지)을 AES-256-GCM 으로 잠가 파일로 둔다.
 *
 * 열쇠는 Electron main 이 OS 보호 저장소(macOS 키체인 · safeStorage)로 감싼 32바이트다. 파일 이름이
 * AAD 라서 다른 파일 자리에 옮겨 넣으면 열리지 않는다. 방 파일 이름은 상대 아이디의 HMAC — 평문 아이디가
 * 파일 이름에 남지 않는다.
 *
 * shortcut: 파일 하나를 통째로 다시 쓴다(방마다 한 파일), 대화가 아주 길어지면 SQLite 로 바꾼다.
 */

import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export class EncryptedFileStore {
  constructor(
    private readonly dir: string,
    private readonly key: Buffer,
  ) {
    if (key.length !== 32) throw new Error('store key must be 32 bytes');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }

  read<T>(name: string): T | null {
    const path = join(this.dir, name);
    if (!existsSync(path)) return null;
    const raw = readFileSync(path);
    const d = createDecipheriv('aes-256-gcm', this.key, raw.subarray(0, 12));
    d.setAAD(Buffer.from(name));
    d.setAuthTag(raw.subarray(raw.length - 16));
    const plain = Buffer.concat([d.update(raw.subarray(12, raw.length - 16)), d.final()]);
    return JSON.parse(plain.toString('utf8')) as T;
  }

  write(name: string, value: unknown): void {
    const nonce = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.key, nonce);
    c.setAAD(Buffer.from(name));
    const body = Buffer.concat([c.update(JSON.stringify(value), 'utf8'), c.final()]);
    const tmp = join(this.dir, `${name}.tmp`);
    writeFileSync(tmp, Buffer.concat([nonce, body, c.getAuthTag()]), { mode: 0o600 });
    renameSync(tmp, join(this.dir, name));
  }

  /** 상대 아이디 → 파일 이름(평문 아이디가 디스크에 안 남게). */
  roomFile(peer: string): string {
    return `room-${createHmac('sha256', this.key).update(peer).digest('hex').slice(0, 32)}`;
  }

  /** 연결 해제 · 철회 — 이 PC 에 남은 것을 모두 지운다. */
  wipe(): void {
    rmSync(this.dir, { recursive: true, force: true });
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
  }
}
