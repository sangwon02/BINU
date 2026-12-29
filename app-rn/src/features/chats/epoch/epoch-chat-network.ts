import Constants from 'expo-constants';
import { z } from 'zod';

import { createApiClient, serverBaseUrl, type ApiClient } from '@/api/client';

const receiptSchema = z.object({ receipt_id: z.string().min(1).max(96) });
const queuedSchema = z.object({
  receipt_id: z.string().min(1).max(96),
  sender_id: z.string().min(1).max(96),
  room_id: z.string().regex(/^se_[0-9a-f]{32}$/),
  delivery_id: z.string().regex(/^[0-9a-f]{32}$/),
  envelope_base64: z.string().min(1).max(180_000),
});
export interface EpochQueuedMessage {
  receipt_id: string;
  sender_id: string;
  room_id: string;
  delivery_id: string;
  envelope_base64: string;
}
export interface EpochChatApi {
  send(recipientId: string, roomId: string, deliveryId: string, envelope: string): Promise<void>;
  pending(roomId?: string): Promise<EpochQueuedMessage[]>;
  acknowledge(receiptId: string): Promise<void>;
}
export function createEpochChatApi(
  token: string,
  isCurrent: () => boolean,
  api: ApiClient = createApiClient({ baseUrl: serverBaseUrl, getToken: () => token }),
): EpochChatApi {
  const guard = () => {
    if (!isCurrent()) throw new Error('epoch_session_changed');
  };
  return {
    async send(recipientId, roomId, deliveryId, envelope) {
      guard();
      await api.request('/epoch/messages', {
        method: 'POST',
        schema: receiptSchema,
        skipUnauthorizedHandler: true,
        body: {
          recipient_id: recipientId,
          room_id: roomId,
          delivery_id: deliveryId,
          envelope_base64: envelope,
        },
      });
      guard();
    },
    async pending(roomId) {
      guard();
      const messages: EpochQueuedMessage[] = [];
      let cursor: string | undefined;
      const seen = new Set<string>();
      // The server caps each recipient queue at 1,000; keyset paging survives ACKs.
      for (let page = 0; page < 10; page++) {
        const result = await api.request('/epoch/messages', {
          schema: z.object({
            messages: z.array(queuedSchema).max(100),
            next_cursor: z.string().max(32).nullable().optional(),
          }),
          query: { limit: 100, cursor, room_id: roomId },
          skipUnauthorizedHandler: true,
        });
        guard();
        messages.push(...result.messages);
        if (!result.next_cursor) break;
        if (seen.has(result.next_cursor)) throw new Error('epoch_invalid_page_cursor');
        seen.add(result.next_cursor);
        cursor = result.next_cursor;
      }
      return messages;
    },
    async acknowledge(receiptId) {
      guard();
      await api.request(`/epoch/messages/${encodeURIComponent(receiptId)}`, {
        method: 'DELETE',
        schema: z.object({ ok: z.literal(true) }),
        skipUnauthorizedHandler: true,
      });
      guard();
    },
  };
}
export interface EpochSocket {
  readyState: number;
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
  send(data: string): void;
  close(): void;
}
const relayFrameSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('ready') }),
  z.object({ kind: z.literal('message_available') }),
  z.object({ kind: z.literal('peer_offline'), peer_id: z.string().min(1).max(96) }),
  z.object({
    kind: z.literal('control'),
    sender_id: z.string().min(1).max(96),
    payload: z.unknown(),
  }),
]);
export interface EpochRelayOptions {
  token: string;
  url?: string;
  isCurrent(): boolean;
  onDisconnect(): void;
  onPeerOffline(peer: string): void;
  onMessages(): void;
  createSocket?(url: string, token: string): EpochSocket;
}
function relayUrl(): string {
  const base =
    process.env.EXPO_PUBLIC_SERVER_WS_URL ??
    (Constants.expoConfig?.extra?.serverWsUrl as string | undefined) ??
    serverBaseUrl.replace(/^http/, 'ws');
  return `${base.replace(/\/$/, '')}/epoch/relay`;
}
function nativeSocket(url: string, token: string): EpochSocket {
  const Socket = globalThis.WebSocket as unknown as new (
    url: string,
    protocols?: string[],
    options?: { headers: Record<string, string> },
  ) => EpochSocket;
  return new Socket(url, undefined, { headers: { Authorization: `Bearer ${token}` } });
}
/** Only live control frames. A disconnected send fails; no key/control outbox exists. */
export function createEpochRelay(options: EpochRelayOptions) {
  const listeners = new Set<(senderId: string, payload: unknown) => void>();
  let socket: EpochSocket | null = null;
  let ready = false;
  let closed = false;
  let retry: ReturnType<typeof setTimeout> | null = null;
  let attempt = 0;
  const isReady = () => !closed && ready && options.isCurrent() && socket?.readyState === 1;
  function connect(): void {
    if (closed || socket || !options.isCurrent()) return;
    if (retry) {
      clearTimeout(retry);
      retry = null;
    }
    let ws: EpochSocket;
    try {
      ws = (options.createSocket ?? nativeSocket)(options.url ?? relayUrl(), options.token);
    } catch {
      schedule();
      return;
    }
    socket = ws;
    const lost = () => {
      if (socket !== ws) return;
      socket = null;
      ready = false;
      options.onDisconnect();
      ws.onclose = null;
      ws.onerror = null;
      ws.close();
      schedule();
    };
    ws.onclose = lost;
    ws.onerror = lost;
    ws.onmessage = (event) => {
      if (
        socket !== ws ||
        closed ||
        !options.isCurrent() ||
        typeof event.data !== 'string' ||
        event.data.length > 100_000
      )
        return;
      let message: unknown;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      const parsed = relayFrameSchema.safeParse(message);
      if (!parsed.success) return;
      const m = parsed.data;
      if (m.kind === 'ready') {
        ready = true;
        attempt = 0;
        options.onMessages();
      } else if (m.kind === 'message_available') options.onMessages();
      else if (m.kind === 'peer_offline' && typeof m.peer_id === 'string')
        options.onPeerOffline(m.peer_id);
      else if (m.kind === 'control' && typeof m.sender_id === 'string' && ready) {
        for (const handler of listeners) handler(m.sender_id, m.payload);
      }
    };
  }
  function schedule(): void {
    if (closed || retry || !options.isCurrent()) return;
    retry = setTimeout(
      () => {
        retry = null;
        connect();
      },
      Math.min(5000, 1000 * 2 ** attempt++),
    );
  }
  return {
    isReady,
    start: connect,
    async send(peer: string, payload: unknown): Promise<void> {
      if (!isReady() || !socket) throw new Error('epoch_peer_channel_offline');
      const frame = JSON.stringify({ kind: 'control', to_user_id: peer, payload });
      if (frame.length > 65_536) throw new Error('epoch_control_frame_too_large');
      try {
        socket.send(frame);
      } catch (error) {
        const failed = socket;
        socket = null;
        ready = false;
        failed.onclose = null;
        failed.onerror = null;
        failed.close();
        options.onDisconnect();
        schedule();
        throw error;
      }
    },
    subscribe(handler: (senderId: string, payload: unknown) => void): () => void {
      listeners.add(handler);
      return () => {
        listeners.delete(handler);
      };
    },
    close(): void {
      closed = true;
      ready = false;
      if (retry) clearTimeout(retry);
      retry = null;
      const previous = socket;
      socket = null;
      previous?.close();
      listeners.clear();
      options.onDisconnect();
    },
  };
}
