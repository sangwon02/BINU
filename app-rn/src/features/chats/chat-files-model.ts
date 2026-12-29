/**
 * 파일 모아보기 — 한 방에서 주고받은 첨부(사진 · 동영상 · 음성 · 문서 · 보호 파일)를 모은다.
 *
 * 네 방 유형(일반 1:1 · 일반 그룹 · 비밀 1:1 · 비밀 그룹)이 같은 메시지 모양(`NormalMessage`)과
 * 같은 첨부 봉투(`MEDIA` sentinel · 큰 동영상 `media_ref`)를 쓰므로, 판정은 여기 한 곳에 둔다.
 * React/IO 없이 순수 함수라 단위 테스트로 지킨다.
 *
 * ## 무엇을 빼는가
 *
 * - **잠긴 행**(`lockedByAuthorId`) — 작성자 키가 없어 본문을 못 푼다. 있는 척하면 "목록엔 있는데
 *   열면 자물쇠" 가 된다(방 안 검색과 같은 규율).
 * - **전송 실패** · 서버 id 가 없는 옵티미스틱 행 — 받을 첨부가 아직 없다.
 * - 깨진 봉투 — 말풍선도 "열 수 없음" 으로 그리는 행이다.
 */

import type { MediaBody } from '@/crypto/normal/media/media';
import { isDrmMedia, SECRET_DRM_MIME } from '@/features/media/drm-policy';
import { decodeMediaRefPayloadOrNull, type MediaRefPayload } from '@/features/media/media-envelope';
import {
  MEDIA_FILE_KIND,
  mediaFileKindOf,
  type MediaFileKind,
} from '@/features/media/media-file-naming';

import {
  decodeMediaBodyText,
  isMediaBodyText,
  messageIdHexToBytes,
} from './normal-media-body-codec';

/** 위쪽 탭 — 전체 · 사진·동영상 · 파일(문서 · 음성 · 보호 문서). */
export const CHAT_FILE_TAB = {
  all: 'all',
  media: 'media',
  file: 'file',
} as const;
export type ChatFileTab = (typeof CHAT_FILE_TAB)[keyof typeof CHAT_FILE_TAB];

/** 아래쪽 필터 — 전체 · 내가 보낸 · 내가 받은. */
export const CHAT_FILE_OWNER = {
  all: 'all',
  sent: 'sent',
  received: 'received',
} as const;
export type ChatFileOwner = (typeof CHAT_FILE_OWNER)[keyof typeof CHAT_FILE_OWNER];

/** 모아보기가 읽는 메시지 칸 — `NormalMessage` 의 부분집합(네 스레드가 다 갖는다). */
export interface ChatFileCandidate {
  messageId: string;
  senderId: string;
  bodyText: string | null;
  timestamp: number;
  status: string;
  lockedByAuthorId?: string | undefined;
  protectedAuthor?: true | undefined;
  sealedBroken?: true | undefined;
}

/** 뷰어가 실제로 여는 재료. 작은 첨부는 봉투 그대로, 큰 동영상은 `media_ref` 봉투. */
export type ChatFileSource =
  | { type: 'inline'; body: MediaBody; messageIdBytes: Uint8Array; filename?: string }
  | { type: 'largeVideo'; payload: MediaRefPayload };

export interface ChatFileItem {
  messageId: string;
  senderId: string;
  /** 내가 보낸 파일인가 (보낸/받은 필터 · 보낸 사람 라벨). */
  mine: boolean;
  timestamp: number;
  /** 화면에 보일 이름 — `.binu` 를 뗐다. 봉투에 이름이 없으면 빈 문자열. */
  name: string;
  /** 사진 · 동영상 · 음성 · 문서. 보호 파일은 원래 파일명 확장자로 가른다. */
  kind: MediaFileKind;
  /** 보호(DRM) 파일인가 — 일반방 서버 DRM · 비밀방 K_author DRM 모두. */
  drm: boolean;
  /** 비밀방 K_author DRM 파일인가 — 작성자 키가 있어야 열린다. */
  secretDrm: boolean;
  sizeBytes: number;
  /** 보호된 작성자(일반 1:1 모듈 보호)의 첨부 — 평문을 디스크 캐시에 남기지 않는다. */
  ephemeral: boolean;
  source: ChatFileSource;
}

const DRM_SUFFIX = /\.binu$/i;
const IMAGE_EXT = /\.(png|jpe?g|webp|bmp|gif|heic|heif)$/i;
const VIDEO_EXT = /\.(mp4|mov|m4v|webm|3gp|mkv)$/i;
const AUDIO_EXT = /\.(m4a|mp3|aac|wav|ogg|opus|amr)$/i;

/** 보호 파일은 MIME 이 전부 DRM 이라 원래 파일명 확장자로 종류를 가른다. */
export function drmKindOf(name: string): MediaFileKind {
  if (IMAGE_EXT.test(name)) return MEDIA_FILE_KIND.image;
  if (VIDEO_EXT.test(name)) return MEDIA_FILE_KIND.video;
  if (AUDIO_EXT.test(name)) return MEDIA_FILE_KIND.audio;
  return MEDIA_FILE_KIND.document;
}

function sameUser(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

function toItem(message: ChatFileCandidate, selfId: string): ChatFileItem | null {
  if (message.lockedByAuthorId !== undefined) return null;
  if (message.sealedBroken === true) return null;
  if (message.status === 'failed') return null;
  const text = message.bodyText ?? '';
  const base = {
    messageId: message.messageId,
    senderId: message.senderId,
    mine: selfId.length > 0 && sameUser(message.senderId, selfId),
    timestamp: message.timestamp,
    ephemeral: message.protectedAuthor === true,
  };

  if (isMediaBodyText(text)) {
    const messageIdBytes = messageIdHexToBytes(message.messageId);
    if (messageIdBytes === null) return null;
    let decoded: ReturnType<typeof decodeMediaBodyText>;
    try {
      decoded = decodeMediaBodyText(text);
    } catch {
      return null;
    }
    const { body, filename } = decoded;
    const drm = isDrmMedia(body.contentType);
    const name = (filename ?? '').replace(DRM_SUFFIX, '').trim();
    return {
      ...base,
      name,
      kind: drm ? drmKindOf(name) : mediaFileKindOf(body.contentType),
      drm,
      secretDrm: body.contentType === SECRET_DRM_MIME,
      sizeBytes: body.originalSize,
      source: {
        type: 'inline',
        body,
        messageIdBytes,
        ...(filename !== undefined && { filename }),
      },
    };
  }

  const payload = text.length > 0 ? decodeMediaRefPayloadOrNull(text) : null;
  if (payload !== null) {
    return {
      ...base,
      name: payload.name.trim(),
      kind: MEDIA_FILE_KIND.video,
      drm: false,
      secretDrm: false,
      sizeBytes: payload.size,
      source: { type: 'largeVideo', payload },
    };
  }
  return null;
}

/**
 * 방의 메시지 → 모아보기 항목(최신순). 같은 id 가 두 번 오면(옵티미스틱 → 확정 교체 사이) 하나만.
 */
export function collectChatFiles(
  messages: readonly ChatFileCandidate[],
  selfId: string,
): ChatFileItem[] {
  const seen = new Set<string>();
  const items: ChatFileItem[] = [];
  for (const message of messages) {
    if (seen.has(message.messageId)) continue;
    const item = toItem(message, selfId);
    if (item === null) continue;
    seen.add(message.messageId);
    items.push(item);
  }
  return items.sort((a, b) => b.timestamp - a.timestamp);
}

/** 사진 · 동영상 탭에 들어가는가. 나머지(음성 · 문서)는 파일 탭이다. */
export function isVisualChatFile(item: ChatFileItem): boolean {
  return item.kind === MEDIA_FILE_KIND.image || item.kind === MEDIA_FILE_KIND.video;
}

export function filterChatFiles(
  items: readonly ChatFileItem[],
  tab: ChatFileTab,
  owner: ChatFileOwner,
): ChatFileItem[] {
  return items.filter((item) => {
    if (tab === CHAT_FILE_TAB.media && !isVisualChatFile(item)) return false;
    if (tab === CHAT_FILE_TAB.file && isVisualChatFile(item)) return false;
    if (owner === CHAT_FILE_OWNER.sent && !item.mine) return false;
    if (owner === CHAT_FILE_OWNER.received && item.mine) return false;
    return true;
  });
}

export interface ChatFileSection {
  /** 지역 시각 기준 날짜 키(`YYYY-M-D`). */
  key: string;
  /** 그 날 첫 항목의 시각 — 날짜 라벨 재료. */
  timestamp: number;
  data: ChatFileItem[];
}

function dayKey(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

/** 최신순 항목을 날짜별로 묶는다(입력 순서 유지). */
export function sectionChatFilesByDay(items: readonly ChatFileItem[]): ChatFileSection[] {
  const sections: ChatFileSection[] = [];
  for (const item of items) {
    const key = dayKey(item.timestamp);
    const last = sections[sections.length - 1];
    if (last !== undefined && last.key === key) last.data.push(item);
    else sections.push({ key, timestamp: item.timestamp, data: [item] });
  }
  return sections;
}
