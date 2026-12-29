/**
 * `PrekeyStore` · prekey 영속화 추상.
 *
 * - 실제 앱: SQLCipher 백엔드 · Keystore 로 봉인 (Phase 1 M3 이후 실장)
 * - 테스트 · 초기 개발: `InMemoryPrekeyStore` · 참조 구현
 *
 * 원자성:
 *   - `popOneTimePrekey` · SELECT + DELETE 원자 (서버는 트랜잭션 · 인메모리는 Map delete)
 *   - `rotateSignedPrekey` · current → previous · new → current · 순서 실패 시 롤백
 *
 * Priv 소유권:
 *   - `saveSignedPrekey` 등 · store 는 인자를 **참조 보관** (복사 안 함).
 *     caller 는 저장 후 · 원본 priv 를 zeroize 하지 말 것 (store 가 소유권 이관 받음).
 *   - `popOneTimePrekey` 반환값 priv · caller 소유 · 사용 후 caller 가 zeroize.
 */

import type { OneTimePrekey, SignedPrekey } from './prekeys';

export interface PrekeyStore {
  // ─── Signed prekey ─────────────────────────────
  /** current 슬롯에 저장 · 기존 current 는 덮어써짐 · rotate 아님 */
  saveSignedPrekey(record: SignedPrekey): Promise<void>;
  loadCurrentSignedPrekey(): Promise<SignedPrekey | null>;
  /** 48h grace 동안 유지된 이전 signed prekey · 없으면 null */
  loadPreviousSignedPrekey(): Promise<SignedPrekey | null>;
  /**
   * 원자적 회전:
   *   1. current → previous (기존 previous 는 폐기 · priv zeroize)
   *   2. newRecord → current
   */
  rotateSignedPrekey(newRecord: SignedPrekey): Promise<void>;

  // ─── One-time prekeys ──────────────────────────
  /** 배치 저장 · 기존 재고에 append */
  saveOneTimePrekeys(records: OneTimePrekey[]): Promise<void>;
  /**
   * 원자적 pop:
   *   - id 가 재고에 있으면 · 반환 + 삭제
   *   - 없으면 · null (이미 사용됨 · 또는 저장 안 됨)
   * caller 는 반환 priv 사용 후 · zeroize 책임.
   */
  popOneTimePrekey(id: number): Promise<OneTimePrekey | null>;
  countAvailableOneTimePrekeys(): Promise<number>;
  /**
   * 다음 배치 시작 id · 재고의 최대 id + 1 (또는 1 · 재고 없을 때).
   * 배치 연속성 보장 · 서버 · 앱 사이 id 충돌 방지.
   */
  getNextOneTimePrekeyId(): Promise<number>;
}

/**
 * 인메모리 참조 구현 · 테스트 · 초기 개발용.
 * Production SQLCipher backing 은 Phase 1 M3 이후 별도 슬라이스.
 *
 * 주의: 프로세스 재시작 시 데이터 유실. 실제 앱에는 사용 금지.
 */
export class InMemoryPrekeyStore implements PrekeyStore {
  private currentSigned: SignedPrekey | null = null;
  private previousSigned: SignedPrekey | null = null;
  private oneTimeById: Map<number, OneTimePrekey> = new Map();

  async saveSignedPrekey(record: SignedPrekey): Promise<void> {
    this.currentSigned = record;
  }

  async loadCurrentSignedPrekey(): Promise<SignedPrekey | null> {
    return this.currentSigned;
  }

  async loadPreviousSignedPrekey(): Promise<SignedPrekey | null> {
    return this.previousSigned;
  }

  async rotateSignedPrekey(newRecord: SignedPrekey): Promise<void> {
    // 이전 previous 는 폐기 대상 (48h grace 이미 경과했다고 가정 · 정책은 caller).
    // priv zeroize 는 caller 정책에 맡김 (store 는 참조만 놓음).
    this.previousSigned = this.currentSigned;
    this.currentSigned = newRecord;
  }

  async saveOneTimePrekeys(records: OneTimePrekey[]): Promise<void> {
    for (const r of records) {
      if (this.oneTimeById.has(r.id)) {
        throw new Error(`InMemoryPrekeyStore.saveOneTimePrekeys: duplicate id ${r.id}`);
      }
      this.oneTimeById.set(r.id, r);
    }
  }

  async popOneTimePrekey(id: number): Promise<OneTimePrekey | null> {
    const rec = this.oneTimeById.get(id);
    if (rec === undefined) {
      return null;
    }
    // 원자적 pop: 인메모리 · 단일 스레드 이벤트루프 · check + delete race 없음
    this.oneTimeById.delete(id);
    return rec;
  }

  async countAvailableOneTimePrekeys(): Promise<number> {
    return this.oneTimeById.size;
  }

  async getNextOneTimePrekeyId(): Promise<number> {
    if (this.oneTimeById.size === 0) {
      return 1;
    }
    let maxId = 0;
    for (const id of this.oneTimeById.keys()) {
      if (id > maxId) {
        maxId = id;
      }
    }
    return maxId + 1;
  }
}
