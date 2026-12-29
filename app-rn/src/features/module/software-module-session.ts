import { bytesToHex, hexToBytes } from '@noble/ciphers/utils.js';
import { p256 } from '@noble/curves/nist.js';
import * as SecureStore from 'expo-secure-store';

import { apiClient } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { perSenderKeyResponseSchema, secretKeyMetaSchema } from '@/api/schemas/conversations';
import { deviceRegisterRequestSchema, deviceRegisterResponseSchema } from '@/api/schemas/devices';
import { chatSocket } from '@/api/ws/socket-client';
import { wsModuleHeartbeat } from '@/api/ws/outbound';
import { toBase64 } from '@/crypto/encoding';
import { spkiFromUncompressedPoint } from '@/crypto/public-key-crypto';
import { isValidWrapBlob, unwrapRoomKey } from '@/crypto/secret-room-key-crypto';
import { parseConversationList } from '@/features/chats/chats-model';
import type { ModuleStore } from '@/store/module-store';

import { getOrCreateDeviceId } from './ble/module-binding';
import { getModuleIdentity, moduleFingerprint } from './ble/module-identity';
import { diag, httpStatusOf } from './diag-log';
import { GATE_STAGE, MODULE_STATUS, type ModuleSession } from './types';

/**
 * ⚠️ DEV/TEST-ONLY software `ModuleSession` — NEVER ship on a shared branch.
 *
 * A BLE-free stand-in for the real hardware module that talks to the REAL
 * server: it registers a host-generated ECIES key as `device_enc_public_key`,
 * fetches per-sender-key wraps from the server, unwraps them ON THE HOST (the
 * chip's job), and drives the SAME `module_off` / `module_heartbeat` WS
 * lifecycle as {@link BleModuleSession}. That lets TWO emulators (two users on
 * the real server) exercise the full 1:1 + secret-group crypto path — and
 * reproduce the peer-key / server `module_off_users` behavior — without any DK.
 *
 * It deliberately keeps the BLE path's OPTIONAL, silently-swallowed peer
 * ROOM_OPEN #2 (`unlockConversation` below) so the peer-key symptom reproduces
 * faithfully rather than being papered over. Selection is fenced by
 * `isSoftwareModuleEnabled()` (dev-module-toggle), which requires `__DEV__`.
 */

// Persisted host ECIES key ("the module" enc key). Distinct from the phone
// identity key (getModuleIdentity) so device-register carries both, exactly
// like the BLE path. DEV-only key name.
const SOFT_ENC_KEY = 'binu.softmodule.enc.privkey.hex';

export class SoftwareModuleSession implements ModuleSession {
  private readonly store: ModuleStore;
  private readonly currentUser: string;

  private encPrivateKey: Uint8Array | null = null;
  private encPoint: Uint8Array | null = null; // 65B uncompressed SEC1
  private encFingerprintHex: string | null = null;

  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private static readonly HEARTBEAT_INTERVAL_MS = 15_000;

  constructor(config: { store: ModuleStore; currentUser: string }) {
    this.store = config.store;
    this.currentUser = config.currentUser;
  }

  // --- host key (the "module" enc keypair) ----------------------------------

  private async ensureHostKey(): Promise<void> {
    if (this.encPrivateKey !== null) return;
    let hex = await SecureStore.getItemAsync(SOFT_ENC_KEY);
    if (hex === null) {
      hex = bytesToHex(p256.utils.randomSecretKey());
      await SecureStore.setItemAsync(SOFT_ENC_KEY, hex);
    }
    this.encPrivateKey = hexToBytes(hex);
    this.encPoint = p256.getPublicKey(this.encPrivateKey, false);
    this.encFingerprintHex = moduleFingerprint(this.encPoint);
  }

  /** The host module public point (for the secret-room CREATE wrap). */
  getModulePublicKey(): Uint8Array | null {
    return this.encPoint;
  }

  // --- lifecycle -------------------------------------------------------------

  async connect(): Promise<void> {
    const state = this.store.getState();
    state.setFailureMessage(null);
    state.setEnabled(true);
    // ⚠️ Option B 이관 · setStatus · 호출 제거 (아래) + WS heartbeat 시작 · 제거 (아래).
    //
    // 원래 · Software 세션 · connect · 은 · 3 가지 · 했음:
    //  (1) ensureHostKey() · registerDeviceKey() — Device 서버 등록. 지금은 · (app)/_layout
    //      · registerModuleDeviceOnce() · 로 · 이관 · 여기서는 · legacy path (settings 토글 ·
    //      unlockConversation 등) · 이 · 여전히 · 필요 · 로 · 남김.
    //  (2) startModuleHeartbeat() · WS 15초 heartbeat — 제거. Option B · BLE Char 6
    //      Liveness Ping · SessionAEAD 4초 · 이 · 실 하드웨어 상태 · 반영 · 서버 · module_off_users
    //      · Option B · 안 씀.
    //  (3) setStatus(MODULE_STATUS.ready) — 제거 (실 BLE 상태 아님). Option B · phase 브릿지 · 담당.
    //
    // Phase 3 · legacy K_A/K_B · 롤백 · 시 · heartbeat · 복원 · 가능.
    await this.ensureHostKey();
    await this.registerDeviceKey();
  }

  disconnect(): void {
    // WS heartbeat · 제거 (connect · 도 · 안 시작) · 대칭으로 · module_off · WS 전송 · 도 · 제거.
    // Option B · BLE 세션 · 종료 · use-secret-module-bootstrap · liveness disconnected · 이벤트가
    // K_author · flushAll · 서버 · author_offline broadcast · 담당.
    const state = this.store.getState();
    state.wipeAllRoomKeys(); // S15: detach wipes K_A and K_B (legacy · dead path · Option B 무관)
    // Legacy secret-group-store 폐기 (P2-E) · K_author dispatcher 가 revocation 처리.
    state.setUnlockedConversation(null);
    state.setEnabled(false);
  }

  resetSession(): void {
    this.disconnect();
  }

  // --- unlock (ROOM_OPEN ×2, host-side unwrap) -------------------------------

  async unlockConversation(conversationId: string): Promise<void> {
    const state = this.store.getState();
    state.setGateStage(conversationId, GATE_STAGE.connecting);
    if (state.status !== MODULE_STATUS.ready) {
      this.failGate(conversationId, '보안 모듈이 아직 준비되지 않았습니다.');
      return;
    }
    await this.ensureHostKey();
    state.setGateStage(conversationId, GATE_STAGE.authenticating);

    // ROOM_OPEN #1 — self (K_A). Required.
    const selfWrap = await this.fetchWrap(conversationId, this.currentUser);
    if (selfWrap === null) {
      this.failGate(conversationId, '내 방 키를 가져오지 못했습니다.');
      return;
    }
    const selfKey = this.hostUnwrapRoom(selfWrap);
    if (selfKey === null) {
      this.failGate(conversationId, '내 방 키 언랩에 실패했습니다.');
      return;
    }
    state.putSenderRoomKey(conversationId, this.currentUser, selfKey);

    // ROOM_OPEN #2 — peer (K_B). Optional → self-only fallback when the peer is
    // module_off (server 403) or hasn't published a wrap yet. Kept identical to
    // BleModuleSession (silent swallow) so the peer-key symptom reproduces.
    const peer = await this.resolvePeer(conversationId);
    if (__DEV__) console.warn('[soft-debug] resolvePeer ->', peer);
    if (peer !== null) {
      const peerWrap = await this.fetchWrap(conversationId, peer);
      if (__DEV__) console.warn('[soft-debug] fetchWrap(peer) ->', peerWrap ? 'got wrap' : 'null');
      if (peerWrap !== null) {
        const peerKey = this.hostUnwrapRoom(peerWrap);
        if (__DEV__) console.warn('[soft-debug] unwrap(peer) ->', peerKey ? 'ok' : 'null');
        if (peerKey !== null) state.putSenderRoomKey(conversationId, peer, peerKey);
      }
    }

    state.setUnlockedConversation(conversationId);
    state.setFailureMessage(null);
    state.setGateStage(conversationId, GATE_STAGE.ready);
  }

  private hostUnwrapRoom(wrap: string): Uint8Array | null {
    if (!isValidWrapBlob(wrap) || this.encPrivateKey === null) return null;
    try {
      return unwrapRoomKey(wrap, this.encPrivateKey);
    } catch {
      return null;
    }
  }

  lockConversation(conversationId: string): void {
    const state = this.store.getState();
    state.wipeConversationKeys(conversationId);
    if (state.unlockedConversationId === conversationId) state.setUnlockedConversation(null);
    state.setGateStage(conversationId, GATE_STAGE.connecting);
  }

  lockAllRooms(): void {
    const state = this.store.getState();
    state.wipeAllRoomKeys();
    state.setUnlockedConversation(null);
  }

  isConversationUnlocked(conversationId: string): boolean {
    return this.store.getState().getSenderRoomKey(conversationId, this.currentUser) !== null;
  }

  getSenderRoomKey(conversationId: string, sender: string): Uint8Array | null {
    return this.store.getState().getSenderRoomKey(conversationId, sender);
  }

  lockSenderRoomKey(conversationId: string, sender: string): void {
    this.store.getState().wipeSenderRoomKey(conversationId, sender);
  }

  /** Peer heartbeat recovery: re-fetch the wrap and re-unwrap on the host. */
  refillSenderRoomKey(conversationId: string, sender: string): void {
    void (async () => {
      const wrap = await this.fetchWrap(conversationId, sender);
      if (wrap === null) return;
      const key = this.hostUnwrapRoom(wrap);
      if (key !== null) this.store.getState().putSenderRoomKey(conversationId, sender, key);
    })();
  }

  // --- server wraps (mirrors BleModuleSession) -------------------------------

  private async fetchWrap(conversationId: string, sender: string): Promise<string | null> {
    try {
      const res = await apiClient.request(
        endpoints.conversationPerSenderKey(conversationId, sender),
        { schema: perSenderKeyResponseSchema },
      );
      return res.wrapped_for_me;
    } catch (error) {
      // KEY SIGNAL: 403 = server module_off block on `sender`; 404 = no per-sender
      // row; null status = transport error. Peer 403 that never clears = the bug.
      diag('soft.fetchWrap', `sender=${sender} status=${httpStatusOf(error) ?? 'transport'}`);
      if (sender.toLowerCase() !== this.currentUser.toLowerCase()) return null;
      try {
        const meta = await apiClient.request(endpoints.conversationSecretKeyMeta(conversationId), {
          schema: secretKeyMetaSchema,
        });
        return meta.wrapped_room_key_for_me ?? null;
      } catch {
        return null;
      }
    }
  }

  private async resolvePeer(conversationId: string): Promise<string | null> {
    try {
      const raw = await apiClient.request(endpoints.conversations, { query: { type: 'secret' } });
      const room = parseConversationList(raw).find((c) => c.conversation_id === conversationId);
      if (!room) return null;
      const me = this.currentUser.toLowerCase();
      return room.participant_user_ids.find((p) => p.toLowerCase() !== me) ?? null;
    } catch (error) {
      if (__DEV__) console.warn('[soft-debug] resolvePeer failed:', messageOf(error));
      return null;
    }
  }

  private async registerDeviceKey(): Promise<void> {
    if (this.encPoint === null || this.encFingerprintHex === null) return;
    const encPublicKeyB64 = toBase64(spkiFromUncompressedPoint(this.encPoint));
    const deviceId = await getOrCreateDeviceId();
    const identity = await getModuleIdentity();
    const phoneBindingPublicKeyHex = bytesToHex(identity.spkiDer);
    try {
      await apiClient.request(endpoints.devicesRegister, {
        method: 'POST',
        body: deviceRegisterRequestSchema.parse({
          device_name: 'BINU 소프트웨어 모듈 (테스트)',
          device_enc_public_key: encPublicKeyB64,
          phone_binding_public_key: phoneBindingPublicKeyHex,
          device_id: deviceId,
          module_id: this.encFingerprintHex,
          module_public_key_fingerprint: this.encFingerprintHex,
        }),
        schema: deviceRegisterResponseSchema,
      });
    } catch (error) {
      console.warn('[soft] device key registration failed:', messageOf(error));
    }
  }

  // --- server-side module-on/off signaling (populates module_off_users) ------

  private startModuleHeartbeat(): void {
    this.stopModuleHeartbeat();
    chatSocket.connect();
    diag('soft.module_heartbeat SENT (start)', this.currentUser);
    chatSocket.send(wsModuleHeartbeat());
    this.heartbeatTimer = setInterval(() => {
      if (this.store.getState().status !== MODULE_STATUS.ready) return;
      diag('soft.module_heartbeat SENT (tick)', this.currentUser);
      chatSocket.send(wsModuleHeartbeat());
    }, SoftwareModuleSession.HEARTBEAT_INTERVAL_MS);
  }

  private stopModuleHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private failGate(conversationId: string, message: string): void {
    const state = this.store.getState();
    state.setGateStage(conversationId, GATE_STAGE.failed);
    state.setFailureMessage(message);
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : '알 수 없는 오류가 발생했습니다.';
}
