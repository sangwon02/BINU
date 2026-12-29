import { bytesToHex, randomBytes } from '@noble/ciphers/utils.js';
import { z } from 'zod';

import { deriveEpochKey, type EpochContext } from '@/crypto/secret-epoch';
import { fromBase64, toBase64 } from '@/crypto/encoding';

export const GRANT_TTL_MS = 15_000;
export const GRANT_RENEW_MS = 5_000;
export const GRANT_RESPONSE_MS = 5_000;
const MAX_GRANTS = 128;
const id = z.string().regex(/^[0-9a-f]{32}$/);
const uint64 = z
  .string()
  .regex(/^(0|[1-9][0-9]{0,19})$/)
  .refine((v) => BigInt(v) < 1n << 64n);
const contextSchema = z
  .object({
    scope: z.union([z.literal(1), z.literal(2)]),
    roomId: z.string().min(1).max(96),
    authorId: z.string().min(1).max(96),
    recipientId: z.string().min(1).max(96),
    secretVersion: z.number().int().min(0).max(0xffff_ffff),
    membershipEpoch: uint64,
    epochId: uint64,
  })
  .strict();
const requestSchema = z
  .object({
    profile: z.literal('binu-chat-epoch-v1'),
    kind: z.literal('request'),
    requestId: id,
    readerSession: id,
    authorSession: id,
    context: contextSchema,
  })
  .strict();
const renewSchema = z
  .object({
    profile: z.literal('binu-chat-epoch-v1'),
    kind: z.literal('renew'),
    requestId: id,
    readerSession: id,
    authorSession: id,
    grantIds: z.array(id).min(1).max(MAX_GRANTS),
  })
  .strict();
const grantSchema = requestSchema
  .extend({
    kind: z.literal('grant'),
    grantId: id,
    key: z.string().length(44),
    ttlMs: z.literal(GRANT_TTL_MS),
  })
  .strict();
const renewedSchema = renewSchema
  .extend({
    kind: z.literal('renewed'),
    grantIds: z.array(id).max(MAX_GRANTS),
    ttlMs: z.literal(GRANT_TTL_MS),
  })
  .strict();

function wireContext(c: EpochContext): z.infer<typeof contextSchema> {
  return contextSchema.parse({
    scope: c.scope ?? 1,
    roomId: c.roomId,
    authorId: c.authorId,
    recipientId: c.recipientId,
    secretVersion: c.secretVersion,
    membershipEpoch: c.membershipEpoch.toString(),
    epochId: c.epochId.toString(),
  });
}
function parseContext(c: z.infer<typeof contextSchema>): EpochContext {
  return { ...c, membershipEpoch: BigInt(c.membershipEpoch), epochId: BigInt(c.epochId) };
}
export function epochCacheId(c: EpochContext): string {
  const value = wireContext(c);
  return JSON.stringify([
    'binu-chat-epoch-v1',
    value.scope,
    value.roomId,
    value.authorId,
    value.recipientId,
    value.secretVersion,
    value.membershipEpoch,
    value.epochId,
  ]);
}
async function responseWithin<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('epoch_response_timeout')), GRANT_RESPONSE_MS);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
export function newViewSession(): string {
  return bytesToHex(randomBytes(16));
}

/** Only a separate, authenticated Signal control session may implement this transport.
 * Neither its ciphertext nor the control ratchet state may enter a persistent queue.
 */
export interface EpochControlTransport {
  request(peer: string, payload: unknown): Promise<{ senderId: string; payload: unknown }>;
}
interface CachedGrant {
  context: EpochContext;
  authorSession: string;
  readerSession: string;
  grantId: string;
  key: Uint8Array;
  deadline: number;
  renewAt: number;
}
export interface EpochGrantReaderOptions {
  userId: string;
  transport: EpochControlTransport;
  now: () => number;
  isReady: () => boolean;
  onLock: (authorId: string, roomId: string) => void;
}

/** RAM-only grants. A request deadline starts before the network await, never on receipt. */
export class EpochGrantReader {
  private readonly cache = new Map<string, CachedGrant>();
  private readonly pending = new Map<string, Promise<void>>();
  private readonly versions = new Map<string, number>();
  private serial = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private renewing = false;
  constructor(private readonly options: EpochGrantReaderOptions) {}

  start(): void {
    if (this.timer === null)
      this.timer = setInterval(() => {
        void this.tick();
      }, 250);
  }
  stop(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    this.clear();
  }
  clear(): void {
    this.serial++;
    for (const [key, entry] of this.cache) this.drop(key, entry);
    this.pending.clear();
  }
  revoke(authorId: string, roomId?: string): void {
    // Invalidate pending replies even when no key has arrived yet.
    const axis = JSON.stringify([authorId, roomId ?? '*']);
    this.versions.set(axis, (this.versions.get(axis) ?? 0) + 1);
    for (const [key, entry] of this.cache) {
      if (
        entry.context.authorId === authorId &&
        (roomId === undefined || entry.context.roomId === roomId)
      )
        this.drop(key, entry);
    }
  }
  private version(c: EpochContext): string {
    return `${this.serial}:${this.versions.get(JSON.stringify([c.authorId, '*'])) ?? 0}:${this.versions.get(JSON.stringify([c.authorId, c.roomId])) ?? 0}`;
  }
  private drop(key: string, entry: CachedGrant): void {
    entry.key.fill(0);
    this.cache.delete(key);
    try {
      this.options.onLock(entry.context.authorId, entry.context.roomId);
    } catch {
      /* Key disposal must finish even if a renderer failed. */
    }
  }
  withKey<T>(
    context: EpochContext,
    readerSession: string,
    authorSession: string,
    consume: (key: Uint8Array) => T,
  ): T {
    const key = epochCacheId(context);
    const grant = this.cache.get(key);
    if (
      !grant ||
      !this.options.isReady() ||
      grant.deadline <= this.options.now() ||
      grant.readerSession !== readerSession ||
      grant.authorSession !== authorSession
    ) {
      if (grant) this.drop(key, grant);
      throw new Error('epoch_grant_required');
    }
    return consume(grant.key);
  }
  async acquire(
    context: EpochContext,
    readerSession: string,
    authorSession: string,
  ): Promise<void> {
    if (context.recipientId !== this.options.userId || !this.options.isReady())
      throw new Error('epoch_reader_locked');
    id.parse(readerSession);
    id.parse(authorSession);
    try {
      this.withKey(context, readerSession, authorSession, () => undefined);
      return;
    } catch {
      /* request a fresh grant */
    }
    const key = epochCacheId(context);
    const version = this.version(context);
    const pendingId = JSON.stringify([key, readerSession, authorSession, version]);
    const running = this.pending.get(pendingId);
    if (running) return running;
    const work = this.fetch(context, readerSession, authorSession, version);
    this.pending.set(pendingId, work);
    try {
      await work;
    } finally {
      if (this.pending.get(pendingId) === work) this.pending.delete(pendingId);
    }
  }
  private async fetch(
    context: EpochContext,
    readerSession: string,
    authorSession: string,
    version: string,
  ): Promise<void> {
    if (this.pending.size >= MAX_GRANTS) throw new Error('epoch_request_limit');
    const started = this.options.now();
    const request = requestSchema.parse({
      profile: 'binu-chat-epoch-v1',
      kind: 'request',
      requestId: newViewSession(),
      readerSession,
      authorSession,
      context: wireContext(context),
    });
    const response = await responseWithin(
      this.options.transport.request(context.authorId, request),
    );
    const grant = grantSchema.parse(response.payload);
    if (
      response.senderId !== context.authorId ||
      grant.requestId !== request.requestId ||
      grant.readerSession !== readerSession ||
      grant.authorSession !== authorSession ||
      epochCacheId(parseContext(grant.context)) !== epochCacheId(context)
    )
      throw new Error('epoch_grant_binding');
    const bytes = fromBase64(grant.key);
    try {
      if (
        bytes.length !== 32 ||
        this.version(context) !== version ||
        !this.options.isReady() ||
        this.options.now() - started > GRANT_RESPONSE_MS
      )
        throw new Error('epoch_grant_expired');
      const key = epochCacheId(context);
      const old = this.cache.get(key);
      if (old) this.drop(key, old);
      if (this.cache.size >= MAX_GRANTS) {
        const oldest = this.cache.entries().next().value;
        if (oldest) this.drop(oldest[0], oldest[1]);
      }
      if (this.version(context) !== version || !this.options.isReady())
        throw new Error('epoch_grant_expired');
      this.cache.set(key, {
        context: { ...context },
        readerSession,
        authorSession,
        grantId: grant.grantId,
        key: bytes.slice(),
        deadline: started + GRANT_TTL_MS,
        renewAt: started + GRANT_RENEW_MS,
      });
    } finally {
      bytes.fill(0);
    }
  }
  async tick(): Promise<void> {
    if (!this.options.isReady()) {
      this.clear();
      return;
    }
    const now = this.options.now();
    for (const [key, entry] of this.cache) if (entry.deadline <= now) this.drop(key, entry);
    if (this.renewing) return;
    this.renewing = true;
    try {
      const groups = new Map<string, CachedGrant[]>();
      for (const entry of this.cache.values()) {
        if (entry.renewAt > now) continue;
        const key = JSON.stringify([
          entry.context.authorId,
          entry.readerSession,
          entry.authorSession,
        ]);
        const group = groups.get(key) ?? [];
        group.push(entry);
        groups.set(key, group);
      }
      await Promise.allSettled([...groups.values()].map((group) => this.renew(group)));
    } finally {
      this.renewing = false;
    }
  }
  private async renew(entries: CachedGrant[]): Promise<void> {
    const first = entries[0];
    if (!first) return;
    const started = this.options.now();
    for (const entry of entries) entry.renewAt = started + GRANT_RENEW_MS;
    const request = renewSchema.parse({
      profile: 'binu-chat-epoch-v1',
      kind: 'renew',
      requestId: newViewSession(),
      readerSession: first.readerSession,
      authorSession: first.authorSession,
      grantIds: entries.map((e) => e.grantId),
    });
    const response = await responseWithin(
      this.options.transport.request(first.context.authorId, request),
    );
    const renewed = renewedSchema.parse(response.payload);
    if (
      response.senderId !== first.context.authorId ||
      renewed.requestId !== request.requestId ||
      renewed.readerSession !== request.readerSession ||
      renewed.authorSession !== request.authorSession ||
      this.options.now() - started > GRANT_RESPONSE_MS ||
      !this.options.isReady()
    )
      return;
    for (const entry of entries) {
      // Expired/revoked entries can never be revived by an in-flight renewal.
      if (
        this.cache.get(epochCacheId(entry.context)) !== entry ||
        entry.deadline <= this.options.now()
      )
        continue;
      if (renewed.grantIds.includes(entry.grantId)) entry.deadline = started + GRANT_TTL_MS;
      else this.drop(epochCacheId(entry.context), entry);
    }
  }
}

interface AuthorGrant {
  context: EpochContext;
  readerSession: string;
  authorSession: string;
  deadline: number;
}
export interface EpochGrantAuthorOptions {
  userId: string;
  now: () => number;
  session: (roomId: string) => string | null;
  allowed: (context: EpochContext, authenticatedReader: string) => Promise<boolean>;
  withRoomKey: <T>(context: EpochContext, consume: (key: Uint8Array) => T) => T;
}
/** The caller obtains authenticatedReader from Signal verification, never a JSON sender hint. */
export class EpochGrantAuthor {
  private readonly keys = new Map<string, Uint8Array>();
  private readonly grants = new Map<string, AuthorGrant>();
  private serial = 0;
  constructor(private readonly options: EpochGrantAuthorOptions) {}
  clear(): void {
    this.serial++;
    for (const key of this.keys.values()) key.fill(0);
    this.keys.clear();
    this.grants.clear();
  }
  async handle(authenticatedReader: string, payload: unknown): Promise<unknown> {
    const request = z.discriminatedUnion('kind', [requestSchema, renewSchema]).parse(payload);
    const serial = this.serial;
    const now = this.options.now();
    for (const [key, grant] of this.grants) if (grant.deadline <= now) this.grants.delete(key);
    if (request.kind === 'renew') {
      const approved: string[] = [];
      for (const grantId of new Set(request.grantIds)) {
        const grant = this.grants.get(grantId);
        if (
          !grant ||
          grant.context.recipientId !== authenticatedReader ||
          grant.readerSession !== request.readerSession ||
          grant.authorSession !== request.authorSession
        )
          continue;
        if (
          (await this.options.allowed(grant.context, authenticatedReader)) &&
          this.options.session(grant.context.roomId) === grant.authorSession &&
          this.serial === serial &&
          grant.deadline > this.options.now()
        ) {
          grant.deadline = now + GRANT_TTL_MS;
          approved.push(grantId);
        }
      }
      const current =
        this.serial === serial
          ? approved.filter((grantId) => {
              const grant = this.grants.get(grantId);
              return (
                grant !== undefined &&
                grant.deadline > this.options.now() &&
                this.options.session(grant.context.roomId) === request.authorSession
              );
            })
          : [];
      return { ...request, kind: 'renewed', grantIds: current, ttlMs: GRANT_TTL_MS };
    }
    const context = parseContext(request.context);
    if (
      context.authorId !== this.options.userId ||
      context.recipientId !== authenticatedReader ||
      this.options.session(context.roomId) !== request.authorSession ||
      !(await this.options.allowed(context, authenticatedReader)) ||
      this.serial !== serial ||
      this.options.session(context.roomId) !== request.authorSession
    )
      throw new Error('epoch_not_authorized');
    const keyId = epochCacheId(context);
    let key = this.keys.get(keyId);
    if (!key) {
      key = this.options.withRoomKey(context, (root) => deriveEpochKey(root, context));
      if (this.keys.size >= MAX_GRANTS) {
        const oldest = this.keys.entries().next().value;
        if (oldest) {
          oldest[1].fill(0);
          this.keys.delete(oldest[0]);
        }
      }
      this.keys.set(keyId, key);
    }
    if (this.grants.size >= MAX_GRANTS) throw new Error('epoch_grant_limit');
    const grantId = newViewSession();
    this.grants.set(grantId, {
      context,
      readerSession: request.readerSession,
      authorSession: request.authorSession,
      deadline: now + GRANT_TTL_MS,
    });
    return { ...request, kind: 'grant', grantId, key: toBase64(key), ttlMs: GRANT_TTL_MS };
  }
}
