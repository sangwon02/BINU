import * as Contacts from 'expo-contacts/legacy';
import * as SecureStore from 'expo-secure-store';
import {
  isSupportedCountry,
  parsePhoneNumberFromString,
  type CountryCode,
} from 'libphonenumber-js/max';
import { z } from 'zod';
import { create } from 'zustand';

import { apiClient, ApiRequestError } from '@/api/client';
import { endpoints } from '@/api/endpoints';

/**
 * 연락처로 친구 자동 추가 (2026-10-30 · 카톡처럼) — 서버 `POST /friends/contacts/sync`.
 *
 * 기기 연락처의 휴대폰 번호를 서버에 보내면, 그 번호로 가입한 사람을 **상대에게 알리지 않고** 추가한다
 * (공개 계정은 바로 추가, 비공개 계정은 승인 대기 요청). 서버는 번호를 저장하지 않는다.
 *
 * - 처음 한 번 묻는다(`useContactAutoAdd`). 허용하면 OS 연락처 권한을 받고 바로 한 번 맞춘다.
 * - 켜 두면 하루에 한 번(앱이 앞으로 나올 때) 다시 맞춘다 — 새로 저장한 번호의 사람도 추가된다.
 * - 설정의 '연락처로 친구 자동 추가' 로 켜고 끈다. 끄면 더는 보내지 않는다(이미 추가한 친구는 그대로).
 * - 이 동의는 **계정 것**이다 (2026-10-31). 저장값에 주인(username)을 함께 적고, 다른 계정이 로그인하면
 *   "아직 안 물음" 으로 본다. 계정 전환 · 전체 삭제(`sign-out-cleanup.ts`)도 지운다 — 예전엔 기기 하나에
 *   값 하나라, A 가 켠 뒤 B 가 로그인하면 B 에게 묻지도 않고 B 계정으로 연락처를 보냈다.
 */

/** 다시 맞추는 간격. */
export const CONTACT_SYNC_INTERVAL_MS = 24 * 60 * 60 * 1000;
/** 한 번에 보내는 번호 수 — 서버 `CONTACT_SYNC_MAX_NUMBERS_PER_CALL`. */
export const CONTACT_SYNC_CHUNK = 2_000;
/**
 * 묶음 하나를 보내는 제한 시간 (2026-10-31). 없으면 안드로이드에서 멈춘 요청이 끝나지 않아 그 세션
 * 내내 "맞추는 중" 으로 남고 하루 한 번 맞추기도 다시 돌지 않았다.
 */
export const CONTACT_SYNC_TIMEOUT_MS = 30_000;
/**
 * 실패(네트워크 · 5xx 등) 뒤 다시 해 보는 간격 (2026-10-31) — 5분에서 시작해 실패할 때마다 두 배,
 * 6시간까지. 예전엔 앱이 앞으로 나올 때마다 연락처 전체를 다시 읽어 보냈다.
 */
export const CONTACT_SYNC_RETRY_BASE_MS = 5 * 60 * 1000;
export const CONTACT_SYNC_RETRY_MAX_MS = 6 * 60 * 60 * 1000;

/** 저장 키 — 값에 주인(username)이 함께 들어 있다(`parseStoredContactAutoAdd`). */
export const CONTACT_AUTO_ADD_STORAGE_KEY = 'binu.friends.contact-auto-add';

/**
 * 한국 휴대폰 번호로 맞춘다 — 숫자만 남기고 +82 를 0 으로. 휴대폰(010 · 011 · 016~019) 꼴이 아니면
 * null(서버 `is_valid_kr_mobile` 과 같다). 해외 번호는 [normalizeContactPhone] 이 따로 맞춘다.
 *
 * 국가번호 앞의 0 을 지우지 않고 저장한 번호(`+82 010-…` → `82010…`)와 국제전화 접두(`0082 …`)도
 * 맞춘다 (2026-10-31) — 예전엔 `0010…` 이 되어 버려졌다. 서버의 `normalize_phone` 은 로그인도 쓰므로
 * 건드리지 않고 앱에서만 맞춰 보낸다.
 */
export function normalizeKrMobile(raw: string): string | null {
  let digits = raw.replace(/\D/g, '');
  let fromCountryCode = false;
  if (digits.startsWith('0082')) {
    digits = `0${digits.slice(4)}`;
    fromCountryCode = true;
  } else if (digits.startsWith('82')) {
    digits = `0${digits.slice(2)}`;
    fromCountryCode = true;
  }
  if (fromCountryCode && digits.startsWith('001')) digits = digits.slice(1);
  return /^01[016789]\d{7,8}$/.test(digits) ? digits : null;
}

/**
 * 연락처 번호 하나 → 서버에 보낼 번호 (2026-12-22 · 해외 번호).
 *
 * - **한국 휴대폰은 지금처럼 `010…`** 꼴이다([normalizeKrMobile]) — 가입한 사람의 번호가 그 꼴로 저장돼 있다.
 *   가장 먼저 본다: 휴대폰 언어 · 지역이 미국이어도 `010-…` 으로 저장한 한국 번호를 놓치지 않게(미국 지역 번호는
 *   0 으로 시작하지 않아 겹치지 않는다).
 * - **그 밖의 나라는 국제 표준 꼴(E.164, `+14155552671`)** 로 보낸다. 국가번호 없이 저장한 번호(`(415) 555-2671`)는
 *   [region](휴대폰 지역 설정)의 번호로 읽는다. 미국 번호 가입은 서버에 같은 `+1…` 꼴로 저장된다
 *   (`auth/validation.ts` · `normalizePhone`) — 그래서 그대로 맞춰진다.
 * - **휴대폰 번호만** 보낸다 — 유선(`FIXED_LINE`) · 수신자 부담 · 잘못된 번호는 null. 미국 · 캐나다처럼 번호만
 *   봐서는 휴대폰인지 모르는 나라(`FIXED_LINE_OR_MOBILE`)는 보낸다.
 *
 * 옛 서버는 `+` 번호를 한국 휴대폰 꼴이 아니라며 버린다 — 보내도 아무 일도 없다.
 */
export function normalizeContactPhone(
  raw: string,
  region: CountryCode = deviceRegion(),
): string | null {
  const kr = normalizeKrMobile(raw);
  if (kr !== null) return kr;
  let parsed;
  try {
    parsed = parsePhoneNumberFromString(raw, region);
  } catch {
    return null;
  }
  if (parsed === undefined || !parsed.isValid()) return null;
  // 한국 번호인데 휴대폰 꼴이 아니면(유선 등) 위에서 걸러졌다 — 여기로 온 +82 는 보내지 않는다.
  if (parsed.countryCallingCode === '82') return null;
  const type = parsed.getType();
  if (type !== 'MOBILE' && type !== 'FIXED_LINE_OR_MOBILE') return null;
  return parsed.number;
}

/**
 * 휴대폰의 지역(나라) — 국가번호 없이 저장한 연락처 번호를 읽을 때 쓴다. 언어 설정의 지역(`en-US` → US)이다.
 * 모르면 KR(지금 가입자는 모두 한국 번호다).
 */
export function deviceRegion(): CountryCode {
  try {
    const locale = Intl.DateTimeFormat().resolvedOptions().locale;
    const region = /[-_]([A-Z]{2})(?:[-_]|$)/.exec(locale)?.[1];
    if (region !== undefined && isSupportedCountry(region)) return region;
  } catch {
    // 아래 기본값
  }
  return 'KR';
}

/** 연락처 → 보낼 번호(겹치지 않게). */
export function contactPhones(
  contacts: readonly { phoneNumbers?: { number?: string }[] }[],
  region: CountryCode = deviceRegion(),
): string[] {
  const out = new Set<string>();
  for (const contact of contacts) {
    for (const entry of contact.phoneNumbers ?? []) {
      const phone = entry.number ? normalizeContactPhone(entry.number, region) : null;
      if (phone) out.add(phone);
    }
  }
  return [...out];
}

// ───────────────────────────── 설정 ─────────────────────────────

/** 저장하는 값 — 주인(username)별이다. */
export interface StoredContactAutoAdd {
  /** null = 아직 묻지 않았다(처음 한 번 묻는다). */
  enabled: boolean | null;
  /** 마지막으로 맞춘 때(ms). */
  lastSyncAt: number;
  /** 실패 뒤 이때까지는 저절로 다시 하지 않는다(ms · 0 = 없음). */
  retryAt: number;
  /** 잇따른 실패 수 — 다시 해 보는 간격을 늘린다. */
  failures: number;
  /**
   * 다음 맞추기를 이 번호 순서부터 시작한다 — 하루 한도에 걸려 못 보낸 뒷부분부터 (2026-10-31). 끝까지
   * 보냈으면 0. 연락처가 하루 한도(서버 5000개)보다 많아도 며칠에 걸쳐 전부 맞춘다.
   */
  resumeAt: number;
}

const EMPTY_STORED: StoredContactAutoAdd = {
  enabled: null,
  lastSyncAt: 0,
  retryAt: 0,
  failures: 0,
  resumeAt: 0,
};

interface ContactAutoAddState extends StoredContactAutoAdd {
  /** 지금 값이 누구 것인가 — 로그인한 username. null = 아직 안 읽었다(로그인 전 · 계정 전환 직후). */
  owner: string | null;
  /** `owner` 의 저장값을 읽었다. */
  hydrated: boolean;
  setEnabled(enabled: boolean | null): void;
  /** 맞추기를 마쳤다(또는 오늘은 더 못 한다) — 실패 기록을 지우고 `resumeAt` 부터 다음에 한다. */
  markSynced(at: number, resumeAt?: number): void;
  /** 맞추기가 실패했다 — 다음 시도를 뒤로 미룬다(5분 · 10분 · … · 6시간). */
  markFailed(at: number): void;
}

function storedOf(state: ContactAutoAddState): StoredContactAutoAdd {
  return {
    enabled: state.enabled,
    lastSyncAt: state.lastSyncAt,
    retryAt: state.retryAt,
    failures: state.failures,
    resumeAt: state.resumeAt,
  };
}

function persist(state: ContactAutoAddState): void {
  // 주인을 모르면 적지 않는다 — 주인 없는 값은 아무도 읽지 않는다.
  if (state.owner === null) return;
  const value = JSON.stringify({ owner: state.owner, ...storedOf(state) });
  void SecureStore.setItemAsync(CONTACT_AUTO_ADD_STORAGE_KEY, value).catch(() => undefined);
}

/** 실패 `failures` 번째 뒤 기다리는 시간. */
export function contactSyncRetryDelay(failures: number): number {
  const exp = Math.max(0, failures - 1);
  return Math.min(CONTACT_SYNC_RETRY_BASE_MS * 2 ** Math.min(exp, 20), CONTACT_SYNC_RETRY_MAX_MS);
}

export const useContactAutoAddStore = create<ContactAutoAddState>((set, get) => ({
  ...EMPTY_STORED,
  owner: null,
  hydrated: false,
  setEnabled: (enabled) => {
    set({ enabled });
    persist(get());
  },
  markSynced: (at, resumeAt = 0) => {
    set({ lastSyncAt: at, retryAt: 0, failures: 0, resumeAt });
    persist(get());
  },
  markFailed: (at) => {
    const failures = get().failures + 1;
    set({ failures, retryAt: at + contactSyncRetryDelay(failures) });
    persist(get());
  },
}));

function finiteNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

/**
 * 저장값을 읽는다 — 깨졌거나 없거나 **다른 계정 것**이면 "아직 안 물음" (2026-10-31). 주인이 적히지 않은
 * 예전 값(2026-10-30 판)도 누구 것인지 모르므로 다시 묻는다(동의는 묻는 쪽이 안전하다).
 */
export function parseStoredContactAutoAdd(raw: string | null, owner: string): StoredContactAutoAdd {
  try {
    const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    if (parsed.owner !== owner) return { ...EMPTY_STORED };
    return {
      enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : null,
      lastSyncAt: finiteNumber(parsed.lastSyncAt),
      retryAt: finiteNumber(parsed.retryAt),
      failures: finiteNumber(parsed.failures),
      resumeAt: finiteNumber(parsed.resumeAt),
    };
  } catch {
    return { ...EMPTY_STORED };
  }
}

/**
 * 로그인한 계정(`username`)의 값을 읽는다 (2026-10-31) — `useContactAutoAdd` 가 로그인 셸에서 부른다.
 * 이미 그 계정 것이면 아무것도 안 한다. 읽는 사이 계정이 또 바뀌면 그 결과는 버린다.
 */
export async function hydrateContactAutoAdd(username: string): Promise<void> {
  const store = useContactAutoAddStore;
  if (store.getState().owner === username) return;
  store.setState({ ...EMPTY_STORED, owner: username, hydrated: false });
  try {
    const raw = await SecureStore.getItemAsync(CONTACT_AUTO_ADD_STORAGE_KEY);
    if (store.getState().owner !== username) return;
    const stored = parseStoredContactAutoAdd(raw, username);
    // 복원 전에 사용자가 이미 바꿨으면 그 값을 둔다.
    const current = store.getState();
    store.setState({
      enabled: current.enabled ?? stored.enabled,
      lastSyncAt: Math.max(current.lastSyncAt, stored.lastSyncAt),
      retryAt: current.lastSyncAt > stored.lastSyncAt ? current.retryAt : stored.retryAt,
      failures: current.lastSyncAt > stored.lastSyncAt ? current.failures : stored.failures,
      resumeAt: current.lastSyncAt > stored.lastSyncAt ? current.resumeAt : stored.resumeAt,
      hydrated: true,
    });
  } catch {
    if (store.getState().owner === username) store.setState({ hydrated: true });
  }
}

/**
 * 계정 전환 · 전체 삭제 때 지운다 (2026-10-31 · `sign-out-cleanup.ts`). 메모리 값을 "주인 없음" 으로
 * 돌리고 저장값도 지운다 — 다음 계정은 로그인하면 처음부터 다시 묻는다. 진행 중인 맞추기는 다음
 * 묶음을 보내기 전에 주인이 바뀐 것을 보고 멈춘다.
 */
export async function resetContactAutoAdd(): Promise<void> {
  useContactAutoAddStore.setState({ ...EMPTY_STORED, owner: null, hydrated: false });
  await SecureStore.deleteItemAsync(CONTACT_AUTO_ADD_STORAGE_KEY);
}

// ───────────────────────────── 권한 ─────────────────────────────

/** OS 연락처 권한 결과. `enum` 은 컨벤션상 금지라 `as const` 맵이다. */
export const CONTACTS_PERMISSION = {
  granted: 'granted',
  /** 방금 OS 창에서 거절했다. */
  denied: 'denied',
  /** OS 가 더는 묻지 않는다(예전에 거절함) — 설정 앱에서만 켤 수 있다. */
  blocked: 'blocked',
} as const;
export type ContactsPermission = (typeof CONTACTS_PERMISSION)[keyof typeof CONTACTS_PERMISSION];

/** OS 연락처 권한 — 이미 있으면 묻지 않는다. `ask` 가 false 면 확인만 한다. */
export async function ensureContactsPermission(ask: boolean): Promise<boolean> {
  if (!ask) {
    try {
      return (await Contacts.getPermissionsAsync()).status === 'granted';
    } catch {
      return false;
    }
  }
  return (await requestContactsPermission()) === CONTACTS_PERMISSION.granted;
}

/**
 * OS 연락처 권한을 받는다 (2026-10-31) — 예전에 거절해 OS 가 더는 묻지 않으면 `blocked` 를 돌려준다.
 * 부르는 쪽이 그때 "설정 열기" 를 안내한다(예전엔 "추가하기" 를 눌러도 조용히 꺼진 채로 끝났다).
 */
export async function requestContactsPermission(): Promise<ContactsPermission> {
  try {
    const current = await Contacts.getPermissionsAsync();
    if (current.status === 'granted') return CONTACTS_PERMISSION.granted;
    if (current.canAskAgain === false) return CONTACTS_PERMISSION.blocked;
    const asked = await Contacts.requestPermissionsAsync();
    return asked.status === 'granted' ? CONTACTS_PERMISSION.granted : CONTACTS_PERMISSION.denied;
  } catch {
    return CONTACTS_PERMISSION.denied;
  }
}

// ───────────────────────────── 맞추기 ─────────────────────────────

const syncResponseSchema = z.object({
  matched: z.number(),
  added: z.array(
    z.object({
      username: z.string().nullish(),
      nickname: z.string().nullish(),
      follow_state: z.string().nullish(),
    }),
  ),
  already: z.number(),
  /** 오늘 번호 한도가 모자라 이 묶음의 앞부분만 확인했다 (2026-10-31 · 옛 서버는 칸이 없다). */
  truncated: z.boolean().optional(),
});

/** 맞추기가 어떻게 끝났나. `enum` 은 컨벤션상 금지라 `as const` 맵이다. */
export const CONTACT_SYNC_OUTCOME = {
  /** 끝까지 보냈다. */
  done: 'done',
  /** 오늘 한도에 걸렸다 — 나머지는 내일 이어서. */
  limited: 'limited',
  /** 실패했다(네트워크 · 5xx 등) — 조금 뒤에 다시. */
  failed: 'failed',
  /** 서버에 이 기능이 없다(404 · 405). */
  unsupported: 'unsupported',
} as const;
export type ContactSyncOutcome = (typeof CONTACT_SYNC_OUTCOME)[keyof typeof CONTACT_SYNC_OUTCOME];

export interface ContactSyncResult {
  /** 이번에 새로 추가 · 요청한 사람 수 — 중간에 멈췄어도 그 전 묶음까지 센다. */
  added: number;
  outcome: ContactSyncOutcome;
}

let inFlight: Promise<ContactSyncResult | null> | null = null;

/**
 * 지금 맞춘다 — 연락처를 읽어 서버에 보낸다. 켜져 있지 않거나 권한이 없으면 아무것도 안 하고 null.
 *
 * 한 번에 하나만 돈다 (2026-10-31) — 설정 스위치와 앱이 앞으로 나올 때의 맞추기가 겹치면(권한 창을
 * 닫는 순간 'active' 가 온다) 같은 약속을 함께 기다린다. 예전엔 둘이 따로 돌아 하루 한도를 두 번 쓰고
 * 서로 다른 토스트를 띄웠다.
 *
 * 실패는 던지지 않고 `outcome` 으로 알린다 — 그 전 묶음에서 추가한 수를 잃지 않게. 다음에 언제 다시
 * 할지도 여기서 적는다: 끝까지 · 한도(429 · truncated)면 맞춘 시각, 실패면 늘어나는 대기, 옛 서버면
 * 동의를 "아직 안 물음" 으로 되돌린다.
 */
export function syncContactsNow(now: () => number = Date.now): Promise<ContactSyncResult | null> {
  if (inFlight !== null) return inFlight;
  inFlight = runContactSync(now).finally(() => {
    inFlight = null;
  });
  return inFlight;
}

async function runContactSync(now: () => number): Promise<ContactSyncResult | null> {
  const store = useContactAutoAddStore;
  const owner = store.getState().owner;
  // 계정이 바뀌었거나 껐으면 그 자리에서 멈춘다 — 다른 계정의 토큰으로 이어 보내지 않게.
  const stillMine = () => {
    const state = store.getState();
    return owner !== null && state.owner === owner && state.enabled === true;
  };
  if (!stillMine()) return null;
  if (!(await ensureContactsPermission(false))) return null;
  let phones: string[];
  try {
    const { data } = await Contacts.getContactsAsync({ fields: [Contacts.Fields.PhoneNumbers] });
    phones = contactPhones(data);
  } catch {
    if (!stillMine()) return null;
    store.getState().markFailed(now());
    return { added: 0, outcome: CONTACT_SYNC_OUTCOME.failed };
  }
  // 어제 한도에 걸린 자리부터 돈다 — 앞부분만 매일 보내고 뒷부분은 영영 못 보내는 일이 없게.
  const savedStart = store.getState().resumeAt;
  const start = savedStart > 0 && savedStart < phones.length ? savedStart : 0;
  const ordered = start > 0 ? [...phones.slice(start), ...phones.slice(0, start)] : phones;
  let added = 0;
  let outcome: ContactSyncOutcome = CONTACT_SYNC_OUTCOME.done;
  let stoppedAt = 0;
  for (let i = 0; i < ordered.length; i += CONTACT_SYNC_CHUNK) {
    if (!stillMine()) return null;
    try {
      const res = await apiClient.request(endpoints.friendsContactsSync, {
        method: 'POST',
        body: { phones: ordered.slice(i, i + CONTACT_SYNC_CHUNK) },
        schema: syncResponseSchema,
        timeoutMs: CONTACT_SYNC_TIMEOUT_MS,
      });
      added += res.added.length;
      if (res.truncated === true) {
        outcome = CONTACT_SYNC_OUTCOME.limited;
        stoppedAt = i;
        break;
      }
    } catch (error) {
      const status = error instanceof ApiRequestError ? error.status : null;
      if (status === 429) {
        outcome = CONTACT_SYNC_OUTCOME.limited;
        stoppedAt = i;
      } else if (status === 404 || status === 405) {
        outcome = CONTACT_SYNC_OUTCOME.unsupported;
      } else {
        outcome = CONTACT_SYNC_OUTCOME.failed;
      }
      break;
    }
  }
  if (store.getState().owner !== owner) return null;
  const at = now();
  const state = store.getState();
  switch (outcome) {
    case CONTACT_SYNC_OUTCOME.done:
      state.markSynced(at, 0);
      break;
    case CONTACT_SYNC_OUTCOME.limited:
      // 오늘은 더 보내도 거절된다 — 내일 멈춘 묶음부터(잘린 묶음은 처음부터 다시 · 서버가 이미 맞춘
      // 사람은 건너뛴다).
      state.markSynced(at, phones.length > 0 ? (start + stoppedAt) % phones.length : 0);
      break;
    case CONTACT_SYNC_OUTCOME.unsupported:
      // 서버에 기능이 없다(되돌린 서버 등) — 켜 둔 채 "확인하지 못했어요" 로 남기지 않고 "아직 안 물음"
      // 으로 돌린다. 기능이 생기면(`features`) 다시 묻는다. 그 사이 사용자가 끈 값(false)은 그대로 둔다.
      state.markSynced(at, 0);
      if (state.enabled === true) state.setEnabled(null);
      break;
    case CONTACT_SYNC_OUTCOME.failed:
      state.markFailed(at);
      break;
  }
  return { added, outcome };
}
