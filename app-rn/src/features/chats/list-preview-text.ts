/**
 * 채팅 목록 한 줄 미리보기 — 저장된 메시지 원문을 **사람이 읽는 문구**로 바꾼다.
 *
 * 로컬 DB 의 마지막 메시지 `bodyText` 에는 봉투가 겹겹이 실려 있다(바깥부터 사라지는
 * 메시지 타이머 → 답장 인용 → 미디어 · 카드). 목록이 그것을 그대로 찍어서, 답장을 보내고
 * 목록으로 나오면 `REPLY{"quote":{"messageId":…` 가 보였다(2026-09-29 제보). 말풍선이 쓰는
 * 것과 같은 디코더로 껍질을 벗겨 본문만 남긴다. 디코딩에 실패하면 원문 대신 빈 문자열이나
 * 종류 라벨로 떨어진다 — 봉투 문자열이 목록에 새는 것보다 낫다.
 */

import { translate } from '@/features/i18n/language-store';
import { decodeMediaRefPayloadOrNull } from '@/features/media/media-envelope';
import { parseGameBody } from '@/features/games/game-body';
import { isStickerBody } from '@/features/stickers/sticker-body';

import { parseBubblePayload } from './chat-card';
import { decodeCommentBodyText } from './message-comment';
import {
  albumPreviewLabel,
  decodeMediaBodyText,
  isMediaBodyText,
  mediaAlbumKindOf,
  mediaPreviewInfo,
  parseAlbumTag,
} from './normal-media-body-codec';
import { decodeReplyBodyText, isReplyBodyText } from './normal-reply-body-codec';
import { isSealedBodyText } from './normal-sealed-envelope';
import { stripTtlBodyText } from './normal-ttl-body-codec';

/** 목록 라벨 — 채팅 목록 리디자인(영어 카피)에 맞춘다. */
export const LIST_PREVIEW_LABEL = {
  // 사진은 파일명 대신 문장이다(2026-10-18 지시). 사진 파일명은 사람이 붙인 이름이 아니라
  // 카메라가 만든 UUID · IMG_1234 라서, 이름을 보여 주면 목록에 코드가 찍힌다.
  // 한국어는 그때의 문장 그대로다(2026-10-24 영어판 추가).
  photo: 'Sent a photo',
  video: 'Video',
  audio: 'Voice message',
  file: 'File',
  friend: 'Profile',
  contact: 'Contact',
  // 이모티콘은 무엇을 보냈는지(이름표) 대신 한 문장 — 사진과 같은 결.
  sticker: 'Sent a sticker',
  gameChallenge: 'Sent a game challenge',
  gameResult: 'Game result',
} as const;

/** 표시 언어가 한국어일 때의 같은 라벨. */
export const LIST_PREVIEW_LABEL_KO: Record<keyof typeof LIST_PREVIEW_LABEL, string> = {
  photo: '사진을 보냈습니다',
  video: '동영상',
  audio: '음성 메시지',
  file: '파일',
  friend: '프로필',
  contact: '연락처',
  sticker: '이모티콘을 보냈습니다',
  gameChallenge: '게임 도전장을 보냈습니다',
  gameResult: '게임 결과',
};

function previewLabel(key: keyof typeof LIST_PREVIEW_LABEL): string {
  return translate(LIST_PREVIEW_LABEL[key], LIST_PREVIEW_LABEL_KO[key]);
}

const IMAGE_FILENAME = /\.(jpe?g|png|webp|heic|heif|gif)$/i;

/** 파일명 · MIME 중 하나라도 사진이면 사진이다. 비밀방 DRM 사진은 MIME 이 DRM 이라 이름으로 본다. */
function isPhoto(filename: string, mime: string | null | undefined): boolean {
  return (mime?.startsWith('image/') ?? false) || IMAGE_FILENAME.test(filename);
}

function mediaLabel(mime: string | null | undefined): string {
  if (!mime) return previewLabel('file');
  if (mime.startsWith('image/')) return previewLabel('photo');
  if (mime.startsWith('video/')) return previewLabel('video');
  if (mime.startsWith('audio/')) return previewLabel('audio');
  return previewLabel('file');
}

/** 가려진 보호 글의 한 줄 — 목록 · 미리보기 시트. */
export function hiddenMessageLabel(): string {
  return translate('Hidden message', '가려진 메시지');
}

/** 미리보기 원문이 가려진 보호 글인가 — 목록 행이 자물쇠 아이콘을 붙일지. */
export function isHiddenPreview(raw: string | null | undefined): boolean {
  if (raw === null || raw === undefined || raw === '') return false;
  return isSealedBodyText(stripTtlBodyText(raw));
}

/** 미리보기 원문이 비밀채팅 바로가기 카드인가 — 목록 행이 🔒 이모지 대신 자물쇠 아이콘을 붙인다. */
export function isSecretShortcutPreview(raw: string | null | undefined): boolean {
  if (raw === null || raw === undefined || raw === '') return false;
  return parseBubblePayload(stripTtlBodyText(raw)).kind === 'secret_shortcut';
}

export function listPreviewText(raw: string | null | undefined): string {
  if (raw === null || raw === undefined || raw === '') return '';
  let text = stripTtlBodyText(raw);

  // 일반 1:1 모듈 보호(2026-11-01) — 가려진 보호 글(보낸 사람 모듈이 떨어짐 · 깨짐)은 안내 문구 대신 이것만.
  // 보이는 글은 부르는 쪽이 원래 본문으로 바꿔 넘긴다(목록 훅 · 미리보기 시트). 목록은 앞에 자물쇠 아이콘을
  // 붙인다(`isHiddenPreview` · 이모지는 쓰지 않는다).
  if (isSealedBodyText(text)) return hiddenMessageLabel();

  // 댓글(2026-10-30) — 답장 봉투에 표식만 다르다. 대화 흐름에는 안 보이니 "댓글: …" 로 알린다.
  const comment = decodeCommentBodyText(text);
  if (comment !== null) return `${translate('Comment', '댓글')}: ${comment.text}`;

  // 답장 — 인용은 빼고 내가 쓴 본문만. 봉투가 깨졌으면 원문을 흘리지 않는다.
  if (isReplyBodyText(text)) {
    const reply = decodeReplyBodyText(text);
    if (reply === null) return '';
    text = reply.text;
  }

  // 이모티콘 — 본문은 태그 + key=value 줄이라 그대로 보이면 안 된다.
  if (isStickerBody(text)) return previewLabel('sticker');

  // 게임 도전장 · 결과 — 본문은 태그 + key=value 줄이다.
  const game = parseGameBody(text);
  if (game !== null)
    return previewLabel(game.kind === 'challenge' ? 'gameChallenge' : 'gameResult');

  // DRM 봉투는 파일명을 싣는다. 타이머·답장 껍질을 먼저 벗긴 뒤 마지막 .binu 만
  // 제거해 표시한다. 구버전 MEDIA{...} 와 손상된 봉투도 원문 JSON 을 노출하지 않는다.
  if (isMediaBodyText(text) || text.startsWith('MEDIA{')) {
    const info = mediaPreviewInfo(text) ?? { albumCount: null, filename: null };
    let contentType: string | null = null;
    if (isMediaBodyText(text)) {
      try {
        contentType = decodeMediaBodyText(text).body.contentType;
      } catch {
        // 본문이 깨져도 파일명은 봉투 바깥에 있다 — 아래에서 이름으로 판단한다.
      }
    }
    // 여러 장 묶음은 장수로('사진 N장'). 예전엔 미리보기 문자열을 정규식으로 다시 갈랐는데,
    // 이제 봉투에서 꺼낸 값으로 본다 — 표시 언어와 무관하다.
    if (info.albumCount !== null) return albumPreviewLabel(info.albumCount, info.albumKind);
    if (isPhoto(info.filename ?? '', contentType)) return previewLabel('photo');
    if (info.filename !== null) return info.filename;
    return contentType === null ? previewLabel('file') : mediaLabel(contentType);
  }

  // 대용량 동영상 · 파일(media_ref 봉투 JSON).
  const mediaRef = decodeMediaRefPayloadOrNull(text);
  if (mediaRef !== null) {
    // 동영상 묶음의 마지막 한 개가 큰 영상이면 이 봉투다 — 묶음이면 개수로('동영상 N개').
    const album = mediaRef.album === undefined ? null : parseAlbumTag(mediaRef.album);
    if (album !== null) return albumPreviewLabel(album.count, mediaAlbumKindOf(album));
    return mediaLabel(mediaRef.mime);
  }

  const card = parseBubblePayload(text);
  if (card.kind === 'friend') return previewLabel('friend');
  if (card.kind === 'contact') return previewLabel('contact');
  if (card.kind === 'secret_shortcut') return card.label;

  return text;
}
