/**
 * Normal 1:1 · Safety Number · zustand store · Phase 1 M9 · B4 (PROTOCOL_SPEC § 9).
 *
 * 방(=peer user_id)별로 · 마지막으로 계산한 Safety Number · QR payload · 사용자
 * 확인 여부를 · 로컬에 · 보존한다. TOFU(§ 9.4) 원칙:
 *   • 첫 세션 · Safety Number 자동 신뢰 → `lastVerifiedAt = null` (아직 사용자
 *     확인 안됨) · UI 는 · "확인 표시" 유도.
 *   • 이후 · 상대 identity_pub 변경 감지 → `invalidate()` 로 · `changedAt = now`
 *     세팅 · `lastVerifiedAt = null` → UI 는 · "안전 번호 변경됨" 배너 표시.
 *
 * ⚠️ 지속화 · expo-secure-store 만 사용한다 (per-record JSON) — 기록 크기는
 *    (60자리 문자열 + 88자 base64 + 3개 숫자) 정도라 · 방 수백개까지 · 여유.
 *    SQLCipher 를 · 별도로 열지 않고 · SecureStore 로 · 격리 저장한다.
 *
 * ⚠️ 크립토 계산은 · 이 store 안에서 · 이루어진다 (`computeSafetyNumber` ·
 *    `computeQrPayload`). Safety Number 는 · 500ms 급 계산이라 (SHA-512 5200
 *    iter) · 화면 진입 시 · 1회만 · 재계산되면 · UX 상 · 문제없다.
 */

import * as SecureStore from 'expo-secure-store';
import { create, type StoreApi, type UseBoundStore } from 'zustand';

import { toBase64 } from '@/crypto/encoding';
import { computeQrPayload, computeSafetyNumber } from '@/crypto/normal/safety-number';

/**
 * 한 방(=peer) 의 · Safety Number 스냅샷 · 지속화 대상.
 *
 * `safetyNumber` 와 `qrPayloadB64` 는 · `myIdentityPubB64` · `theirIdentityPubB64`
 * 로부터 · 결정론적으로 · 유도되지만 · 사용자 확인/변경 detection 을 위해 · 저장
 * 시점에 · 함께 · frozen 해 둔다 (다음 마운트에서 · 재계산해 · 대조).
 */
export interface SafetyNumberRecord {
  /** peer user_id · 1:1 대화의 상대. */
  conversationId: string;
  /** 32B x25519 identity_pub · 내 것 · base64 (표준). */
  myIdentityPubB64: string;
  /** 32B x25519 identity_pub · 상대 것 · base64 (표준). */
  theirIdentityPubB64: string;
  /** "12345 67890 ... " 형태 · 5자리 × 12 블록 · 공백 구분 · 60자리. */
  safetyNumber: string;
  /** base64(myPub || theirPub · 사전순 정렬) · react-native-qrcode-svg value. */
  qrPayloadB64: string;
  /** ms since epoch · 사용자가 · 마지막으로 · 확인 표시한 시각. null 이면 미확인. */
  lastVerifiedAt: number | null;
  /** ms since epoch · 상대 identity_pub 변경 감지 시각. null 이면 변경 이력 없음. */
  changedAt: number | null;
}

/**
 * SecureStore 저장 키 (per-conversationId).
 *
 * expo-secure-store 키는 · 영숫자/./-/_ 만 허용 → conversationId 를 · base64 로
 * 인코딩해 안전 문자만 사용. 여러 방 을 · 개별 record 로 저장하면 · logout 시
 * · 개별 삭제로 · 부분 wipe 가능 (전체 records 를 · 한 JSON 에 넣지 않는 이유).
 */
const STORAGE_KEY_PREFIX = 'binu.safety-number.v1.';

function storageKeyFor(conversationId: string): string {
  // SecureStore 허용 문자셋만 남기기 위해 · base64url-ish 로 · 재인코딩.
  // 우리 · toBase64 는 · 표준 alphabet + `=` · SecureStore 는 · `=`/`+`/`/`
  // 를 · 허용 안 함 → 안전 문자로 · 치환.
  const encoded = toBase64(textToUtf8(conversationId))
    .replace(/=+$/, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
  return `${STORAGE_KEY_PREFIX}${encoded}`;
}

function textToUtf8(input: string): Uint8Array {
  const bytes: number[] = [];
  for (let i = 0; i < input.length; i += 1) {
    const c = input.charCodeAt(i);
    if (c < 0x80) {
      bytes.push(c);
    } else if (c < 0x800) {
      bytes.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
    } else {
      bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
    }
  }
  return new Uint8Array(bytes);
}

/** SecureStore 에 · JSON 으로 · persist. 실패는 · best-effort (rethrow 안 함). */
async function persistRecord(record: SafetyNumberRecord): Promise<void> {
  try {
    await SecureStore.setItemAsync(storageKeyFor(record.conversationId), JSON.stringify(record));
  } catch {
    // best-effort · 다음 마운트에서 · 재계산 · 재저장.
  }
}

/** SecureStore 에서 · 해당 방 · record 를 · 지운다. best-effort. */
async function deletePersisted(conversationId: string): Promise<void> {
  try {
    await SecureStore.deleteItemAsync(storageKeyFor(conversationId));
  } catch {
    // best-effort
  }
}

/** SecureStore 에서 · record 를 · 읽는다. 실패 · null. */
async function loadPersisted(conversationId: string): Promise<SafetyNumberRecord | null> {
  try {
    const raw = await SecureStore.getItemAsync(storageKeyFor(conversationId));
    if (raw === null) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!isRecord(parsed)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is SafetyNumberRecord {
  if (typeof value !== 'object' || value === null) return false;
  const r = value as Record<string, unknown>;
  return (
    typeof r.conversationId === 'string' &&
    typeof r.myIdentityPubB64 === 'string' &&
    typeof r.theirIdentityPubB64 === 'string' &&
    typeof r.safetyNumber === 'string' &&
    typeof r.qrPayloadB64 === 'string' &&
    (r.lastVerifiedAt === null || typeof r.lastVerifiedAt === 'number') &&
    (r.changedAt === null || typeof r.changedAt === 'number')
  );
}

/**
 * store state · React 컴포넌트 · 훅이 · 이 상태를 · 구독한다.
 *
 * `records` 는 · Map (conversationId → record) 이라 · 다른 방을 참조하는 · 별개
 * 컴포넌트가 · 서로 · 리렌더를 · 유발하지 않는다 (같은 방 record 를 · 세팅할 때
 * · 새 Map 참조를 만들어 · zustand 반응성 · 보장).
 */
export interface NormalSafetyNumberStoreState {
  records: Map<string, SafetyNumberRecord>;

  /**
   * 방 record 를 · 하이드레이트 · 필요 시 · 계산 · persist.
   *
   * 흐름:
   *   1. SecureStore 에서 · 기존 record 를 · 읽는다.
   *   2. 현재 · my/theirPub 로 · Safety Number · QR payload 를 · 재계산.
   *   3. 재계산 결과가 · 기존과 · 다르면 · `changedAt = now` · `lastVerifiedAt = null`
   *      로 · invalidate · 저장 (§ 9.4 identity 변경 감지).
   *   4. 없었으면 · 새 record 를 · 만든다 (TOFU · lastVerifiedAt = null).
   *
   * @param conversationId  peer user_id
   * @param myPub           32B · x25519 identity_pub · 내 것
   * @param theirPub        32B · x25519 identity_pub · 상대 것
   * @param now             ms since epoch · 테스트 결정성 · optional (default Date.now)
   */
  loadForConversation(
    conversationId: string,
    myPub: Uint8Array,
    theirPub: Uint8Array,
    now?: number,
  ): Promise<SafetyNumberRecord>;

  /**
   * 사용자가 · UI 에서 · "확인 표시" 를 · 누른 시점.
   * `lastVerifiedAt = now` 로 · 세팅 · persist. `changedAt` 은 · 유지 (감지 이력).
   */
  markVerified(conversationId: string, now: number): Promise<void>;

  /**
   * 상대 identity_pub 변경 감지 시 · 호출 (loadForConversation 안에서도 · 자동
   * 호출된다 · 외부에서 · 명시적으로 · invalidate 하고 싶을 때도 · 사용 가능).
   * `changedAt = now` · `lastVerifiedAt = null`.
   */
  invalidate(conversationId: string, now: number): Promise<void>;

  /** SecureStore + in-memory 에서 · 방 record 를 · 완전 삭제 (방 나가기/삭제). */
  deleteRecord(conversationId: string): Promise<void>;
}

/**
 * 새 store 인스턴스 팩토리. 앱 전역 singleton 은 · `normal-safety-number-store-
 * instance.ts` 가 · 이 함수를 · 1회 호출해서 · 노출. 테스트는 · 매번 새 인스턴스.
 */
export function createNormalSafetyNumberStore(): UseBoundStore<
  StoreApi<NormalSafetyNumberStoreState>
> {
  return create<NormalSafetyNumberStoreState>()((set, get) => {
    function replaceRecord(record: SafetyNumberRecord): void {
      const next = new Map(get().records);
      next.set(record.conversationId, record);
      set({ records: next });
    }

    return {
      records: new Map<string, SafetyNumberRecord>(),

      async loadForConversation(conversationId, myPub, theirPub, now) {
        const myB64 = toBase64(myPub);
        const theirB64 = toBase64(theirPub);
        const safetyNumber = computeSafetyNumber(myPub, theirPub);
        const qrPayloadB64 = computeQrPayload(myPub, theirPub);
        const nowMs = now ?? Date.now();

        const persisted = await loadPersisted(conversationId);
        let record: SafetyNumberRecord;

        if (persisted === null) {
          // TOFU · 첫 세션 · lastVerifiedAt = null · changedAt = null.
          record = {
            conversationId,
            myIdentityPubB64: myB64,
            theirIdentityPubB64: theirB64,
            safetyNumber,
            qrPayloadB64,
            lastVerifiedAt: null,
            changedAt: null,
          };
        } else if (
          persisted.safetyNumber !== safetyNumber ||
          persisted.theirIdentityPubB64 !== theirB64 ||
          persisted.myIdentityPubB64 !== myB64
        ) {
          // Identity 변경 감지 (§ 9.4) — 재확인 요구.
          record = {
            conversationId,
            myIdentityPubB64: myB64,
            theirIdentityPubB64: theirB64,
            safetyNumber,
            qrPayloadB64,
            lastVerifiedAt: null,
            changedAt: nowMs,
          };
        } else {
          // 변경 없음 · 기존 확인 상태 유지.
          record = { ...persisted, safetyNumber, qrPayloadB64 };
        }

        replaceRecord(record);
        await persistRecord(record);
        return record;
      },

      async markVerified(conversationId, now) {
        const existing = get().records.get(conversationId);
        if (existing === undefined) return;
        const next: SafetyNumberRecord = { ...existing, lastVerifiedAt: now };
        replaceRecord(next);
        await persistRecord(next);
      },

      async invalidate(conversationId, now) {
        const existing = get().records.get(conversationId);
        if (existing === undefined) return;
        const next: SafetyNumberRecord = {
          ...existing,
          lastVerifiedAt: null,
          changedAt: now,
        };
        replaceRecord(next);
        await persistRecord(next);
      },

      async deleteRecord(conversationId) {
        const current = get().records;
        if (current.has(conversationId)) {
          const next = new Map(current);
          next.delete(conversationId);
          set({ records: next });
        }
        await deletePersisted(conversationId);
      },
    };
  });
}
