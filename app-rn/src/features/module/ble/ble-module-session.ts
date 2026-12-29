import { bytesToHex } from '@noble/ciphers/utils.js';

import { toBase64 } from '@/crypto/encoding';
import {
  deriveSessionKey,
  deriveSharedSecret,
  spkiFromUncompressedPoint,
  uncompressedPointFromSpki,
} from '@/crypto/public-key-crypto';
import { apiClient } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { perSenderKeyResponseSchema, secretKeyMetaSchema } from '@/api/schemas/conversations';
import { deviceRegisterRequestSchema, deviceRegisterResponseSchema } from '@/api/schemas/devices';
import { chatSocket } from '@/api/ws/socket-client';
import { wsModuleHeartbeat, wsModuleOff } from '@/api/ws/outbound';
import { parseConversationList } from '@/features/chats/chats-model';
import { recordPeerCopresence } from '@/features/chats/copresence-lock-store';
import type { ModuleStore } from '@/store/module-store';

import {
  CHAR_UUID,
  ENROLL_OPCODE_BIND,
  MAX_CONSECUTIVE_LIVENESS_FAILURES,
  MODULE_ABSENCE_PROBE_MS,
  MODULE_OFF_DEBOUNCE_MS,
  OPCODE_DETACH_IMMINENT,
  ROOM_KEY_VERSION_GROUP_KEK,
  ROOM_KEY_VERSION_LEGACY,
  ROOM_OPEN_FAIL_SESSION_NOT_READY,
  ROOM_OPEN_RESPONSE_FAIL,
  TIMEOUTS,
} from './ble-constants';
import { BleGattClient } from './ble-gatt-client';
import { ensureBlePermissions } from './ble-permissions';
import { buildRoomOpenPayload, parseEnrollResponse, parseRoomOpenResponse } from './ble-protocol';
import { SessionCipher } from './session-cipher';
import {
  generateChallenge,
  getModuleIdentity,
  moduleFingerprint,
  signModuleChallenge,
  verifyModuleSignature,
  type ModuleIdentity,
} from './module-identity';
import {
  clearModuleBinding,
  getModuleBinding,
  getOrCreateDeviceId,
  setModuleBinding,
} from './module-binding';
import { diag, httpStatusOf } from '../diag-log';
import { isSoftwareModuleEnabled } from '../dev-module-toggle';
import { GATE_STAGE, MODULE_STATUS, type ModuleSession } from '../types';

/**
 * Real hardware `ModuleSession`, ported from `BleModuleSessionRepository.kt`.
 * Drives: scan → connect → MTU/discover → mutual auth (cert/challenge/signature)
 * → binding check (enroll on first sight) → READY, then ROOM_OPEN (self + peer)
 * with the on-chip unwrap, plus liveness polling. Room keys are unwrapped BY THE
 * CHIP (the module private key never leaves it) — unlike the software/fake path
 * which unwraps on the host.
 *
 * Untestable without hardware; the pure protocol/crypto it composes is unit-
 * tested (ble-protocol / ble-auth-crypto). A confirmation UI for `approveEnroll`
 * is wired via the module overlay.
 */
export class BleModuleSession implements ModuleSession {
  private readonly store: ModuleStore;
  private readonly currentUser: string;
  private readonly gatt: BleGattClient;

  private identity: ModuleIdentity | null = null;
  private modulePoint: Uint8Array | null = null;
  private moduleFingerprintHex: string | null = null;
  // (B) KEK-characteristic session encryption — derived on mutual-auth success.
  // Send (phone→module) and receive (module→phone) each own their counter.
  private sessionSendCipher: SessionCipher | null = null;
  private sessionReceiveCipher: SessionCipher | null = null;
  private pendingEnrollment = false;
  private livenessTimer: ReturnType<typeof setInterval> | null = null;
  private livenessFailures = 0;
  private livenessInFlight = false;
  // Suspends the liveness probe while a real GATT exchange (ROOM_OPEN) is on the
  // wire. ble-plx serialises GATT ops, so a probe fired mid-ROOM_OPEN queues
  // behind it and can outlast its own 2s timeout — manufacturing the very
  // "disconnected" it exists to detect. A ROOM_OPEN that lands IS proof of life.
  private livenessPaused = false;
  private connectInFlight = false;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  // 링크 드롭 시 module_off 를 바로 쏘지 않고 이 타이머로 유예한다 — 자동
  // 재연결이 유예 안에 READY 를 되찾으면 취소 (startModuleHeartbeat 에서).
  private moduleOffTimer: ReturnType<typeof setTimeout> | null = null;
  private static readonly HEARTBEAT_INTERVAL_MS = 15_000;

  constructor(config: { store: ModuleStore; currentUser: string; gatt?: BleGattClient }) {
    this.store = config.store;
    this.currentUser = config.currentUser;
    this.gatt = config.gatt ?? new BleGattClient();
  }

  // --- lifecycle -------------------------------------------------------------

  async connect(): Promise<void> {
    const state = this.store.getState();
    // DEV 소프트웨어 모듈이 켜져 있으면 BLE 세션은 완전히 물러난다 — 두 세션이
    // 같은 module store 에 쓰면 (soft ready ↔ ble scan-fail error) 상태가
    // flapping 하고, BLE fail() 의 module_off 가 soft heartbeat 를 계속 덮어써
    // 서버가 이 유저를 재차단한다 (에뮬 mutual-lock 실측 원인). __DEV__ 밖에선
    // isSoftwareModuleEnabled() 가 항상 false — 릴리스 동작 불변.
    if (isSoftwareModuleEnabled()) return;
    // IDEMPOTENT: the gate calls connect() on every entry. With a session
    // already up (or mid-pipeline) a re-scan would TIME OUT — the module stops
    // advertising while connected — and tear the live session down (the
    // "settings connects fine, secret chat kills it" bug). Only OFF/ERROR
    // actually starts a new scan.
    if (this.connectInFlight) return;
    if (state.status !== MODULE_STATUS.off && state.status !== MODULE_STATUS.error) return;
    this.connectInFlight = true;
    try {
      state.setFailureMessage(null);
      state.setEnabled(true);
      state.setStatus(MODULE_STATUS.discovering);
      if (!(await ensureBlePermissions())) {
        this.fail('블루투스 권한이 없어 모듈을 검색할 수 없습니다.');
        return;
      }
      await this.gatt.ensurePoweredOn();

      // 부재 프로브가 아직 스캔을 물고 있을 수 있다 — 안드로이드는 동시 스캔을
      // 거부하므로(그러면 연결 스캔이 통째로 실패한다) 먼저 정리하고 시작한다.
      this.gatt.stopScan();

      const binding = await getModuleBinding();
      const device = await this.gatt.scan(binding?.bleAddress ?? null);

      state.setStatus(MODULE_STATUS.connecting);
      await this.gatt.connect(device);
      this.gatt.onDisconnected(() => this.handleUnexpectedDisconnect());
      this.gatt.onNotification(BleGattClient.notifyChar, (bytes) =>
        this.handleDetachImminent(bytes),
      );
      state.setStatus(MODULE_STATUS.connected);

      await this.authenticate();

      if (binding) {
        if (binding.fingerprint !== this.moduleFingerprintHex) {
          // Fingerprint mismatch means the module was re-flashed (module_identity
          // regenerates on flash) OR a different physical module is in range.
          // The old binding is unusable either way — clear it and treat this
          // module as fresh, forcing an explicit ENROLL confirmation. The
          // approve-enroll dialog is the user's chance to reject a swap.
          //
          // Also DELETE /devices/binding so the server clears its stored
          // fingerprint on our device row: with the stable device_id fix,
          // registerDeviceKey after the new enrollment would otherwise 409
          // (existing_fp != new fingerprint). This lets the same device row
          // absorb the re-enrollment cleanly.
          try {
            await apiClient.request(endpoints.devicesBinding, { method: 'DELETE' });
          } catch (error) {
            console.warn(
              '[ble] DELETE /devices/binding failed (proceeding anyway):',
              messageOf(error),
            );
          }
          await clearModuleBinding();
          this.pendingEnrollment = true;
          state.setStatus(MODULE_STATUS.awaitingEnrollment);
          return;
        }
        // Re-register + reach READY. finishReady itself awaits registerDeviceKey
        // now (was fire-and-forget before) so the READY signal doesn't race
        // with a caller that immediately fetches keys — see the finishReady
        // comment for the UNWRAP_GCM_DECRYPT race that motivated this.
        await this.finishReady();
      } else {
        // First sight of this module — require explicit user approval to bind.
        this.pendingEnrollment = true;
        state.setStatus(MODULE_STATUS.awaitingEnrollment);
      }
    } catch (error) {
      this.fail(messageOf(error));
    } finally {
      this.connectInFlight = false;
    }
  }

  /** User approved binding this module (from the awaiting-enrollment prompt). */
  async approveEnrollment(): Promise<void> {
    if (!this.pendingEnrollment || this.moduleFingerprintHex === null) return;
    const state = this.store.getState();
    try {
      state.setStatus(MODULE_STATUS.authenticating);
      await this.gatt.write(CHAR_UUID.enroll, new Uint8Array([ENROLL_OPCODE_BIND]));
      const resp = parseEnrollResponse(
        await this.gatt.nextNotification(CHAR_UUID.enroll, TIMEOUTS.sessionPreparation),
      );
      if (!resp.ok) {
        this.fail(resp.message);
        return;
      }
      await setModuleBinding(this.moduleFingerprintHex, this.gatt.deviceId);
      this.pendingEnrollment = false;
      // finishReady now awaits registerDeviceKey internally — without this
      // await the enrollment path would return before /devices/register lands,
      // and a user tapping "make secret group" immediately after enroll would
      // hit the same UNWRAP_GCM_DECRYPT race described in finishReady.
      await this.finishReady();
    } catch (error) {
      this.fail(messageOf(error));
    }
  }

  /**
   * The CONNECTED module's public point (its ECIES enc key), or null when the
   * session is not READY. Used by the secret-room CREATE flow to wrap K to MY
   * OWN module directly — no dependency on the server having my key registered
   * yet (fixes "module connected but secret room create fails").
   */
  getModulePublicKey(): Uint8Array | null {
    if (this.store.getState().status !== MODULE_STATUS.ready) return null;
    return this.modulePoint;
  }

  disconnect(): void {
    this.stopLiveness();
    this.stopModuleHeartbeat();
    // 명시적 종료(유저 전환·로그아웃·세션 은퇴)는 유예 없이 즉시 통지한다.
    this.cancelScheduledModuleOff();
    // Tell the server "sender is now module_off" so peers cannot fetch our wraps
    // until we re-attach. Kotlin parity (BleModuleSessionRepository.notifyModuleOff).
    diag('ble.module_off SENT (disconnect)', this.currentUser);
    chatSocket.send(wsModuleOff());
    void this.gatt.teardown();
    this.destroySessionCiphers();
    const state = this.store.getState();
    state.wipeAllRoomKeys(); // S15: detach wipes K_A and K_B
    // Legacy secret-group-store lockAllGroups 는 P2-E 폐기 시 함께 삭제됨. 그룹
    // K_author revocation 은 K_author dispatcher 의 flushAll (Hall 감지 · BG 30s
    // 폴백) 로 이미 처리 · 별도 그룹 wipe 불필요.
    state.setUnlockedConversation(null);
    state.setEnabled(false);
    state.setStatus(MODULE_STATUS.off);
  }

  resetSession(): void {
    this.disconnect();
  }

  // --- auth ------------------------------------------------------------------

  private async authenticate(): Promise<void> {
    const state = this.store.getState();
    state.setStatus(MODULE_STATUS.authenticating);
    this.identity = await getModuleIdentity();

    // Phase 1: exchange certs (91B SPKI DER each way).
    await this.gatt.write(CHAR_UUID.authCert, this.identity.spkiDer);
    const moduleCertDer = await this.gatt.nextNotification(
      CHAR_UUID.authCert,
      TIMEOUTS.sessionPreparation,
    );
    this.modulePoint = uncompressedPointFromSpki(moduleCertDer);

    // Phase 2: exchange challenges (32B each).
    const ourChallenge = generateChallenge();
    await this.gatt.write(CHAR_UUID.authChallenge, ourChallenge);
    const moduleChallenge = await this.gatt.nextNotification(
      CHAR_UUID.authChallenge,
      TIMEOUTS.sessionPreparation,
    );

    // Phase 3: sign THEIR challenge, verify THEIR signature over OURS.
    const signature = signModuleChallenge(moduleChallenge, this.identity.privateKey);
    await this.gatt.write(CHAR_UUID.authSignature, signature);
    const moduleSig = await this.gatt.nextNotification(
      CHAR_UUID.authSignature,
      TIMEOUTS.sessionPreparation,
    );
    if (!verifyModuleSignature(ourChallenge, moduleSig, this.modulePoint)) {
      throw new Error('보안 모듈 서명 검증에 실패했습니다.');
    }
    this.moduleFingerprintHex = moduleFingerprint(this.modulePoint);

    // (B) Derive the BLE session key and stand up the KEK-traffic ciphers.
    // Ported from BleCertAuthManager.generateSessionKey + the onAuthSuccess
    // cipher setup in BleModuleSessionRepository. From here on ROOM_OPEN traffic
    // (request + the unwrapped room-key response) is session-encrypted end to
    // end, so deriving the key is MANDATORY — a failure fails the whole session
    // (fail-closed). This throws, which connect()'s catch turns into fail().
    this.setupSessionCiphers(ourChallenge, moduleChallenge);
  }

  /**
   * (B) Derive the session key from the just-completed handshake and build the
   * send/receive {@link SessionCipher}s (each direction keeps its own counter).
   *
   *   shared = ECDH(our identity private key, module public point)   // 32B X
   *   key    = HKDF-SHA256(salt = SHA-256(ourChallenge ‖ moduleChallenge),
   *                        IKM = shared, info = "binu3_session_v1", 32B)
   *
   * The derived key and the ECDH secret are zero-filled here — each
   * SessionCipher keeps its own copy.
   */
  private setupSessionCiphers(phoneChallenge: Uint8Array, moduleChallenge: Uint8Array): void {
    if (!this.identity || !this.modulePoint) {
      throw new Error('BLE 세션 키 파생 전제 조건이 누락되었습니다.');
    }
    this.destroySessionCiphers();
    const shared = deriveSharedSecret(this.identity.privateKey, this.modulePoint);
    let sessionKey: Uint8Array | null = null;
    try {
      sessionKey = deriveSessionKey(shared, phoneChallenge, moduleChallenge);
      this.sessionSendCipher = new SessionCipher(
        sessionKey,
        SessionCipher.DIRECTION_PHONE_TO_MODULE,
      );
      this.sessionReceiveCipher = new SessionCipher(
        sessionKey,
        SessionCipher.DIRECTION_MODULE_TO_PHONE,
      );
    } catch (error) {
      this.destroySessionCiphers();
      throw new Error('BLE 세션 암호화를 초기화할 수 없습니다. 모듈을 다시 연결해 주세요.', {
        cause: error,
      });
    } finally {
      shared.fill(0);
      sessionKey?.fill(0);
    }
  }

  /**
   * (B) Zero-fill and drop both session ciphers. Called at every teardown
   * (disconnect/fail) and before deriving a fresh key on re-auth. The next
   * session derives a new key from new challenges.
   */
  private destroySessionCiphers(): void {
    this.sessionSendCipher?.destroy();
    this.sessionReceiveCipher?.destroy();
    this.sessionSendCipher = null;
    this.sessionReceiveCipher = null;
  }

  private async registerDeviceKey(): Promise<void> {
    if (!this.modulePoint || !this.moduleFingerprintHex) return;
    // The module's public point IS its enc key (other users wrap room keys to it).
    const encPublicKeyB64 = toBase64(spkiFromUncompressedPoint(this.modulePoint));
    // Kotlin parity: `device_id` is a stable per-install UUID, NOT the module
    // fingerprint. Sending the fingerprint here was the RN bug that made every
    // reflash spawn a new device row on the server — see getOrCreateDeviceId
    // comment.  `module_public_key_fingerprint` still carries the current
    // fingerprint so the server updates THAT column on the same row.
    const deviceId = await getOrCreateDeviceId();
    // The phone's identity keypair (P-256, SecureStore-backed) is used by the
    // secret group chat MLS-lite flow to sign the canonical member list (§3.1).
    // The server side verify path (`_load_owner_signing_pubkey`) reads it from
    // `Device.phone_binding_public_key` as 91B SPKI DER hex — without this
    // registration, creating a secret group returns 400 "Owner has no
    // registered identity (phone-binding) public key". The identity is loaded
    // on every authenticate() and always non-null by the time we reach here.
    const identity = this.identity ?? (await getModuleIdentity());
    const phoneBindingPublicKeyHex = bytesToHex(identity.spkiDer);
    try {
      await apiClient.request(endpoints.devicesRegister, {
        method: 'POST',
        body: deviceRegisterRequestSchema.parse({
          device_name: 'BINU 보안 모듈',
          device_enc_public_key: encPublicKeyB64,
          phone_binding_public_key: phoneBindingPublicKeyHex,
          device_id: deviceId,
          module_id: this.moduleFingerprintHex,
          module_public_key_fingerprint: this.moduleFingerprintHex,
        }),
        schema: deviceRegisterResponseSchema,
      });
    } catch (error) {
      // Best-effort: local binding still works for reading own messages; cross-
      // device wraps need this though, so surface it without killing the session.
      console.warn('[ble] device key registration failed:', messageOf(error));
    }
  }

  private async finishReady(): Promise<void> {
    // Re-publish the module's enc key on EVERY ready (idempotent upsert), not
    // just on first enrollment — a bound module that reconnects would otherwise
    // never re-register, so a failed first registration or a reset server DB
    // leaves peers unable to find my key (and my own by-user lookup 404s).
    //
    // AWAITED, not fire-and-forget. The READY signal must not race with a
    // caller who immediately starts a key-dependent flow: secret-group create
    // fetches /keys/by-user/{me} and wraps the GKEK to whatever key the server
    // returns. If registration hadn't landed yet, that fetch returns the OLD
    // device_enc_public_key (from a previous session), the GKEK is wrapped
    // under the stale key, and the module's current private key can't decrypt
    // it — ROOM_OPEN fails with UNWRAP_GCM_DECRYPT (0x09) and the gate
    // silently rejects a room that was just created. registerDeviceKey has its
    // own try/catch so a network failure here still lets us reach READY.
    await this.registerDeviceKey();
    this.store.getState().setStatus(MODULE_STATUS.ready);
    this.startLiveness();
    this.startModuleHeartbeat();
  }

  // --- unlock (ROOM_OPEN ×2, on-chip) ---------------------------------------

  async unlockConversation(conversationId: string): Promise<void> {
    const state = this.store.getState();
    // A connect may still be mid-pipeline (settings auto-scan, or the gate's own
    // connect running in parallel) — wait for READY instead of failing instantly.
    state.setGateStage(conversationId, GATE_STAGE.connecting);
    if (!(await this.waitUntilReady(TIMEOUTS.sessionPreparation))) {
      this.failGate(conversationId, '보안 모듈이 아직 준비되지 않았습니다.');
      return;
    }
    state.setGateStage(conversationId, GATE_STAGE.authenticating);

    // ROOM_OPEN #1 — self (K_A). Required.
    const selfWrap = await this.fetchWrap(conversationId, this.currentUser);
    if (selfWrap === null) {
      this.failGate(conversationId, '내 방 키를 가져오지 못했습니다.');
      return;
    }
    const selfKey = await this.roomOpen(conversationId, selfWrap);
    if (selfKey === null) {
      this.failGate(conversationId, '내 방 키 언랩에 실패했습니다.');
      return;
    }
    state.putSenderRoomKey(conversationId, this.currentUser, selfKey);

    // ROOM_OPEN #2 — peer (K_B). Optional → self-only fallback when the peer is
    // module_off (server 403/404) or hasn't published a wrap yet.
    const peer = await this.resolvePeer(conversationId);
    if (__DEV__) console.warn('[ble-debug] resolvePeer ->', peer);
    if (peer !== null) {
      const peerWrap = await this.fetchWrap(conversationId, peer);
      if (__DEV__) console.warn('[ble-debug] fetchWrap(peer) ->', peerWrap ? 'got wrap' : 'null');
      if (peerWrap !== null) {
        const peerKey = await this.roomOpen(conversationId, peerWrap);
        if (__DEV__) console.warn('[ble-debug] roomOpen(peer) ->', peerKey ? 'unwrapped' : 'null');
        if (peerKey !== null) state.putSenderRoomKey(conversationId, peer, peerKey);
      }
    }

    state.setUnlockedConversation(conversationId);
    state.setFailureMessage(null);
    state.setGateStage(conversationId, GATE_STAGE.ready);
  }

  /** Poll until the session is READY; false on OFF/ERROR/awaiting-enroll or timeout. */
  private async waitUntilReady(timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const status = this.store.getState().status;
      if (status === MODULE_STATUS.ready) return true;
      // Terminal-for-unlock states: never READY without user/scan intervention.
      if (
        status === MODULE_STATUS.off ||
        status === MODULE_STATUS.error ||
        status === MODULE_STATUS.awaitingEnrollment
      ) {
        return false;
      }
      if (Date.now() >= deadline) return false;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }

  /**
   * Send one wrapped key to the chip and receive the 32B unwrapped key (or null).
   *
   * (B) KEK traffic is session-encrypted: the request is sealed with the
   * phone→module cipher, and the reply is opened with the module→phone cipher.
   * A plaintext reply is rejected fail-closed — the sole exception is the
   * module's `[0x05][0x12]` SESSION_NOT_READY signal, which it must send in the
   * clear because it has no session key to seal with (see decodeKekResponse).
   */
  private async roomOpen(
    conversationId: string,
    wrappedHex: string,
    roomKeyVersion: number = ROOM_KEY_VERSION_LEGACY,
  ): Promise<Uint8Array | null> {
    const sendCipher = this.sessionSendCipher;
    const receiveCipher = this.sessionReceiveCipher;
    if (sendCipher === null || receiveCipher === null) {
      if (__DEV__) console.warn('[ble] roomOpen blocked: session cipher not ready (fail-closed)');
      return null;
    }
    // Hold the liveness probe off the GATT queue for the duration of the exchange.
    this.livenessPaused = true;
    try {
      const payload = buildRoomOpenPayload(conversationId, wrappedHex, roomKeyVersion);
      await this.gatt.write(CHAR_UUID.kek, sendCipher.encrypt(payload));
      const decoded = decodeKekResponse(
        await this.gatt.nextNotification(CHAR_UUID.kek, TIMEOUTS.roomOpen),
        receiveCipher,
      );
      // A completed round-trip proves the link is alive — clear any pending strikes.
      this.livenessFailures = 0;
      if (decoded === null) {
        if (__DEV__) {
          console.warn(
            '[ble] roomOpen: unencrypted/undecryptable KEK response rejected (fail-closed)',
          );
        }
        return null;
      }
      const resp = parseRoomOpenResponse(decoded);
      if (!resp.ok && __DEV__) {
        console.warn(
          `[ble] roomOpen failed for ${conversationId}: reason=0x${resp.reason.toString(16)} label=${resp.reasonLabel} wrappedHexLen=${wrappedHex.length} fingerprint=${this.moduleFingerprintHex?.slice(0, 16)}`,
        );
      }
      return resp.ok ? resp.roomKey : null;
    } catch (error) {
      if (__DEV__) console.warn('[ble] roomOpen exception:', (error as Error).message);
      return null;
    } finally {
      this.livenessPaused = false;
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

  /** Peer heartbeat recovery: re-fetch the wrap and re-unwrap on-chip (async, best-effort). */
  refillSenderRoomKey(conversationId: string, sender: string): void {
    void (async () => {
      const wrap = await this.fetchWrap(conversationId, sender);
      if (wrap === null) return;
      const key = await this.roomOpen(conversationId, wrap);
      if (key !== null) this.store.getState().putSenderRoomKey(conversationId, sender, key);
    })();
  }

  // --- server wraps ----------------------------------------------------------

  /**
   * GET the caller-decryptable wrap for a sender, or null on 403/404/absent.
   * For MY OWN key we fall back to the legacy secret-key-meta wrap when no
   * per-sender row exists yet (self-only rooms whose peer has not published a
   * module key — the creator can still open their own K_A).
   */
  private async fetchWrap(conversationId: string, sender: string): Promise<string | null> {
    try {
      const res = await apiClient.request(
        endpoints.conversationPerSenderKey(conversationId, sender),
        { schema: perSenderKeyResponseSchema },
      );
      // 이 발신자가 동시 접속을 요구하는지 기록 — 뷰어가 캐시한 키를 언제 폐기할지
      // 판단하는 근거다 (서버 게이트는 새 조회만 막는다).
      recordPeerCopresence(conversationId, sender, res.copresence_required);
      return res.wrapped_for_me;
    } catch (error) {
      // KEY SIGNAL for the mutual-lock bug: peer fetch 403 = server module_off
      // block on `sender`; 404 = no per-sender row; null = transport error. A peer
      // 403 that never clears (while both modules are connected) IS the bug.
      diag('ble.fetchWrap', `sender=${sender} status=${httpStatusOf(error) ?? 'transport'}`);
      if (sender.toLowerCase() !== this.currentUser.toLowerCase()) {
        // 403 = 서버가 이 발신자의 wrap 을 막았다 (module_off 이거나 동시 접속
        // 요구인데 방에 없음). 두 경우 모두 "지금 이 사람 메시지를 읽을 자격이
        // 없다"는 뜻이므로, 이미 캐시해 둔 키도 즉시 폐기한다.
        //
        // 이게 없으면 서버 게이트가 새 조회만 막고 끝난다 — 상대가 잠그기 전에
        // 이미 받아둔 키로 과거 메시지가 계속 읽힌다 (실측된 증상).
        if (httpStatusOf(error) === 403) {
          this.store.getState().wipeSenderRoomKey(conversationId, sender);
        }
        return null;
      }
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

  /** The other participant of a secret room (for the peer ROOM_OPEN), or null. */
  private async resolvePeer(conversationId: string): Promise<string | null> {
    try {
      const raw = await apiClient.request(endpoints.conversations, { query: { type: 'secret' } });
      const room = parseConversationList(raw).find((c) => c.conversation_id === conversationId);
      if (!room) return null;
      const me = this.currentUser.toLowerCase();
      return room.participant_user_ids.find((p) => p.toLowerCase() !== me) ?? null;
    } catch (error) {
      if (__DEV__) console.warn('[ble-debug] resolvePeer failed:', messageOf(error));
      return null;
    }
  }

  // --- liveness --------------------------------------------------------------

  private startLiveness(): void {
    this.stopLiveness();
    this.livenessFailures = 0;
    this.livenessTimer = setInterval(() => {
      if (this.store.getState().status !== MODULE_STATUS.ready) return;
      void this.probeLiveness();
    }, TIMEOUTS.livenessInterval);
  }

  /**
   * One probe at a time. The poll interval (800ms) is SHORTER than the probe
   * timeout (2000ms), so without this guard a slow read lets the next tick stack
   * another read on the same characteristic. ble-plx serialises GATT operations
   * on a queue, so the stacked reads wait behind the slow one and then time out
   * on their own — the poller manufactures the very liveness failures it exists
   * to detect, and a single hiccup cascades straight to the failure threshold.
   */
  private async probeLiveness(): Promise<void> {
    // Skip while a ROOM_OPEN owns the GATT queue (see `livenessPaused`).
    if (this.livenessInFlight || this.livenessPaused) return;
    this.livenessInFlight = true;
    try {
      await withTimeout(this.gatt.read(BleGattClient.certChar), TIMEOUTS.liveness);
      this.livenessFailures = 0;
    } catch (err) {
      this.livenessFailures += 1;
      console.warn(
        `[ble] liveness read failed (${this.livenessFailures}/${MAX_CONSECUTIVE_LIVENESS_FAILURES}):`,
        messageOf(err),
      );
      if (this.livenessFailures >= MAX_CONSECUTIVE_LIVENESS_FAILURES) {
        this.fail('보안 모듈 연결이 끊어졌습니다.');
      }
    } finally {
      this.livenessInFlight = false;
    }
  }

  private stopLiveness(): void {
    if (this.livenessTimer !== null) {
      clearInterval(this.livenessTimer);
      this.livenessTimer = null;
    }
  }

  // --- server-side module-on/off signaling -----------------------------------

  /**
   * Tell the server this sender's module is attached — clears any stale
   * `module_off` gate so peers can fetch our per-sender key wraps. First tick
   * fires immediately (unblocks receivers ASAP); subsequent ticks are a Kotlin-
   * parity 15s heartbeat.
   */
  private startModuleHeartbeat(): void {
    this.stopModuleHeartbeat();
    // 재연결이 유예를 이겼다 — 예약돼 있던 module_off 는 폐기한다.
    this.cancelScheduledModuleOff();
    chatSocket.connect();
    diag('ble.module_heartbeat SENT (start)', this.currentUser);
    chatSocket.send(wsModuleHeartbeat());
    this.heartbeatTimer = setInterval(() => {
      if (this.store.getState().status !== MODULE_STATUS.ready) return;
      diag('ble.module_heartbeat SENT (tick)', this.currentUser);
      chatSocket.send(wsModuleHeartbeat());
    }, BleModuleSession.HEARTBEAT_INTERVAL_MS);
  }

  private stopModuleHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  /**
   * 링크 드롭 후 MODULE_OFF_DEBOUNCE_MS 유예를 두고 module_off 를 송신한다.
   * 유예 안에 자동 재연결이 READY 를 되찾으면 startModuleHeartbeat 가 취소 —
   * 순간 하이컵마다 서버 차단(peer 403)이 걸렸다 풀리는 flapping 을 없앤다.
   * 진짜 분리는 재연결이 없으므로 유예 후 정상 송신된다. 로컬 키 wipe 는
   * 즉시(호출부에서) 이뤄지므로 이 유예는 서버 신호에만 적용된다.
   */
  private scheduleModuleOff(reason: string): void {
    if (this.moduleOffTimer !== null) return; // 이미 예약됨 — 최초 드롭 기준 유지
    diag('ble.module_off scheduled', this.currentUser, reason);
    this.moduleOffTimer = setTimeout(() => {
      this.moduleOffTimer = null;
      diag('ble.module_off SENT (debounced)', this.currentUser, reason);
      chatSocket.send(wsModuleOff());
    }, MODULE_OFF_DEBOUNCE_MS);
  }

  /**
   * 디바운스를 건너뛰고 module_off 를 지금 보낸다. 모듈이 사라진 것이 확정된
   * 경우에만 쓴다 — (a) 펌웨어가 "분리 임박"을 알려왔거나, (b) 부재 프로브에서
   * 광고가 안 잡혔거나. 둘 다 재연결을 기다릴 이유가 없는 상황이라, 유예는
   * 상대 화면 잠금만 늦출 뿐이다.
   */
  private sendModuleOffNow(reason: string): void {
    // 예약분 폐기. cancelScheduledModuleOff 는 "재연결로 취소" 문구를 남기므로
    // 여기서는 타이머만 직접 지운다 — 재연결된 게 아니라 확정 전송이다.
    if (this.moduleOffTimer !== null) {
      clearTimeout(this.moduleOffTimer);
      this.moduleOffTimer = null;
    }
    chatSocket.connect();
    diag('ble.module_off SENT (immediate)', this.currentUser, reason);
    chatSocket.send(wsModuleOff());
  }

  /**
   * 링크가 끊긴 뒤 모듈이 정말 사라졌는지 짧게 확인하고, 사라졌으면 디바운스를
   * 건너뛴다.
   *
   * 자석 분리는 펌웨어가 DETACH_IMMINENT 를 먼저 쏘고 죽으므로 즉시 반영되지만,
   * 전원 차단(배터리 분리·스위치 오프)은 그럴 틈이 없다. 그 경우 폰은 supervision
   * timeout 으로만 링크 손실을 알고 거기에 6초 디바운스가 얹혀 상대 화면 잠금이
   * ~10초 늦었다.
   *
   * 꺼진 모듈은 광고를 할 수 없다 — 이 비대칭을 이용한다. 짧은 스캔에서 안 보이면
   * 전원이 끊긴 것으로 확정하고 즉시 module_off 를 올린다. 순간적인 GATT 드롭이면
   * 모듈이 곧바로 빠른 광고로 돌아와 스캔에 잡히므로, 그때는 기존 디바운스가
   * 그대로 재연결을 기다린다 — flapping 방지 성질은 유지된다.
   */
  private async confirmModuleAbsent(): Promise<void> {
    if (isSoftwareModuleEnabled()) return;
    // 이미 전송됐거나(즉시 경로) 재연결로 취소된 경우엔 할 일이 없다.
    if (this.moduleOffTimer === null) return;
    // 재연결이 이미 스캔을 잡고 있으면 프로브를 띄우지 않는다 — 안드로이드는
    // 동시 스캔을 허용하지 않아서 'Cannot start scanning operation' 으로 서로를
    // 무너뜨린다 (실측: 연결 스캔이 계속 실패해 재연결이 수십 초 지연됐다).
    // 재연결이 성공하면 어차피 디바운스가 취소되므로 프로브는 불필요하다.
    if (this.connectInFlight) return;
    try {
      const binding = await getModuleBinding();
      const present = await this.gatt.probePresence(
        binding?.bleAddress ?? null,
        MODULE_ABSENCE_PROBE_MS,
      );
      if (present) return;
      // 스캔 도중 재연결이 이겼을 수 있다 — 다시 확인하고 나서 보낸다.
      if (this.moduleOffTimer === null) return;
      this.sendModuleOffNow('module-absent (probe)');
    } catch (err) {
      // 확인 실패는 부재의 증거가 아니다 — 기존 디바운스에 맡긴다.
      console.warn('[ble] absence probe failed:', messageOf(err));
    }
  }

  private cancelScheduledModuleOff(): void {
    if (this.moduleOffTimer !== null) {
      clearTimeout(this.moduleOffTimer);
      this.moduleOffTimer = null;
      diag('ble.module_off cancelled (reconnected)', this.currentUser);
    }
  }

  // --- failure ---------------------------------------------------------------

  /**
   * 모듈이 자석 분리 직후 notify 채널로 밀어준 DETACH_IMMINENT 처리.
   *
   * 이게 없으면 앱은 링크가 죽은 것을 supervision timeout(최악 6s) 으로 알아채고
   * 거기에 디바운스 6s 가 얹혀 상대 화면 잠금이 ~10s 늦는다. 이 신호를 받으면
   * 둘 다 건너뛰어 ~0.3s 로 줄어든다.
   *
   * 세션 복호가 실패하면 무시한다 — 위조 프레임이 세션을 끊게 두면 그 자체가
   * DoS 가 된다. 진짜 분리라면 어차피 링크가 곧 죽어 기존 경로로 정리된다.
   */
  private handleDetachImminent(wire: Uint8Array): void {
    // soft 모듈이 접수한 뒤 도착한 늦은 프레임은 무시 — fail() 가드와 같은 이유.
    if (isSoftwareModuleEnabled()) return;
    const cipher = this.sessionReceiveCipher;
    if (!cipher) return;
    let plain: Uint8Array;
    try {
      plain = cipher.decrypt(wire);
    } catch (err) {
      console.warn('[ble] detach signal rejected:', messageOf(err));
      return;
    }
    if (plain.length < 1 || plain[0] !== OPCODE_DETACH_IMMINENT) return;

    console.warn('[ble] detach imminent — module reported magnet release');
    // 로컬 폐기·화면 잠금은 fail() 이 즉시 처리하고, 서버 통보만 여기서
    // 디바운스를 건너뛴다. 순서 주의: fail() 이 먼저 6s 예약을 걸면 그 뒤
    // sendModuleOffNow 가 그걸 취소하고 즉시 보낸다.
    this.fail('보안 모듈이 분리되었습니다.');
    this.sendModuleOffNow('detach-imminent');
  }

  private handleUnexpectedDisconnect(): void {
    if (this.store.getState().status === MODULE_STATUS.off) return;
    console.warn('[ble] unexpected GATT disconnect (remote/link drop)');
    this.fail('보안 모듈 연결이 끊어졌습니다.');
  }

  private fail(message: string): void {
    // 소프트웨어 모듈이 접수한 뒤 뒤늦게 도착한 BLE 실패(진행 중이던 스캔
    // 타임아웃 등)는 조용히 자원만 정리한다 — store/서버(module_off)를 건드리면
    // soft 세션의 ready/heartbeat 를 덮어쓴다 (connect() 가드와 같은 이유).
    if (isSoftwareModuleEnabled()) {
      this.stopLiveness();
      this.stopModuleHeartbeat();
      this.cancelScheduledModuleOff();
      void this.gatt.teardown();
      this.destroySessionCiphers();
      return;
    }
    console.warn('[ble] session torn down:', message);
    this.stopLiveness();
    this.stopModuleHeartbeat();
    // 서버 module_off 는 즉시가 아니라 디바운스 — 재연결이 이기면 취소된다.
    // 로컬 키 wipe(아래)는 즉시라 이 기기의 화면 잠금은 지연되지 않는다.
    this.scheduleModuleOff(message);
    // 전원 차단처럼 급사한 경우를 디바운스 만료 전에 확정한다 (아래 참조).
    void this.confirmModuleAbsent();
    void this.gatt.teardown();
    this.destroySessionCiphers();
    const state = this.store.getState();
    state.wipeAllRoomKeys();
    // Legacy 그룹 wipe 는 P2-E 시 삭제 · K_author revocation 이 대체.
    state.setUnlockedConversation(null);
    state.setFailureMessage(message);
    state.setStatus(MODULE_STATUS.error);
  }

  private failGate(conversationId: string, message: string): void {
    const state = this.store.getState();
    state.setGateStage(conversationId, GATE_STAGE.failed);
    state.setFailureMessage(message);
  }
}

/**
 * (B) Turn a raw KEK-characteristic notification into the plaintext ROOM_OPEN
 * response bytes, or null when it must be rejected fail-closed.
 *
 * - A session-encrypted frame starts with the wire version (0x01) → decrypt it.
 *   A plaintext ROOM_OPEN response starts with an opcode (OK 0x04 / FAIL 0x05),
 *   so the two never collide.
 * - The one permitted plaintext is `[0x05][0x12]` SESSION_NOT_READY: the module
 *   has no session key yet and cannot seal a reply, so it is passed through for
 *   parseRoomOpenResponse to surface.
 * - Anything else in the clear (e.g. legacy firmware notifying `[0x04][K]`) is
 *   rejected — the whole point of (B) is to never accept a cleartext room key.
 */
function decodeKekResponse(raw: Uint8Array, receiveCipher: SessionCipher): Uint8Array | null {
  if (raw.length === 0) return null;
  if (raw[0] === SessionCipher.WIRE_VERSION) {
    try {
      return receiveCipher.decrypt(raw);
    } catch {
      return null; // tag / version / counter failure → fail-closed
    }
  }
  if (
    raw.length >= 2 &&
    raw[0] === ROOM_OPEN_RESPONSE_FAIL &&
    raw[1] === ROOM_OPEN_FAIL_SESSION_NOT_READY
  ) {
    return raw;
  }
  return null;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : '알 수 없는 오류가 발생했습니다.';
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}
