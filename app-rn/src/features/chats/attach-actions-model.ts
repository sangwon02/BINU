import { MediaSizeExceeded } from '@/crypto/normal/media';
import { DrmPolicyError } from '@/features/media/drm-policy';
import { mediaTooLargeText } from '@/features/media/media-failure-message';
import { MediaPickerTooLarge, type PickedFile } from '@/features/media/normal-media-picker';
import { translate } from '@/features/i18n/language-store';

import type { AttachConfirm } from './attach-send-confirm';
import { MEDIA_ALBUM_KIND, type MediaAlbumKind, type MediaAlbumTag } from './media-album';

// 보내기 전 확인 창은 따로 둔다 — 테스트 환경이 이 모듈만 바꿔 끼운다(jest.setup).
export { confirmAttachSend, type AttachConfirm } from './attach-send-confirm';

import { buildContactCardBody, buildSecretShortcutCardBody } from './chat-card';
import type { PickedContact } from './contact-picker';

/**
 * 첨부 동작의 순수 로직 — 피커/전송/알림을 주입받아 흐름만 결정한다.
 *
 * React 밖에 두는 이유: 여기서 지켜야 하는 규칙(취소는 오류가 아니다 · 크기 초과는
 * 사용자에게 보여야 한다 · 카드는 텍스트 경로로 나간다)이 렌더와 아무 상관이 없는데,
 * 훅 안에 두면 검증하려고 매번 컴포넌트를 띄워야 한다.
 */

export interface AttachAlert {
  (title: string, message: string): void;
}

/** 알림 문구 — 부르는 순간의 표시 언어로 고른다. */
export const attachFailedTitle = () => translate('Attachment failed', '첨부 실패');
export const cannotPickText = () =>
  translate("Couldn't select the file.", '파일을 선택할 수 없습니다.');
const sendErrorText = () =>
  translate('An error occurred while sending.', '전송 중 오류가 발생했습니다.');

/**
 * 사진 · 동영상 · 문서 — 피커로 파일을 고르고 봉인/업로드 경로로 넘긴다.
 *
 * - 피커가 null 이면 조용히 끝낸다. 취소와 권한 거부는 오류가 아니다.
 * - 크기 초과는 반드시 사용자에게 보인다. 조용히 실패하면 "보냈는데 안 갔다" 가 된다.
 */
export async function runAttachPick(params: {
  pick: () => Promise<PickedFile | null>;
  send: (picked: PickedFile) => Promise<void>;
  alert: AttachAlert;
  /** 고른 뒤 보내기 전에 묻는다. 없으면 바로 보낸다. */
  confirm?: AttachConfirm;
}): Promise<void> {
  const { pick, send, alert, confirm } = params;
  let picked: PickedFile | null = null;
  try {
    picked = await pick();
  } catch (error) {
    if (error instanceof DrmPolicyError) {
      alert(attachFailedTitle(), error.message);
      return;
    }
    if (error instanceof MediaPickerTooLarge) {
      alert(attachFailedTitle(), mediaTooLargeText(error.kind, error.limit));
      return;
    }
    alert(attachFailedTitle(), cannotPickText());
    return;
  }
  if (picked === null) return;
  if (confirm !== undefined && !(await confirm(1))) return;

  try {
    await send(picked);
  } catch (error) {
    if (error instanceof DrmPolicyError) {
      alert(attachFailedTitle(), error.message);
      return;
    }
    if (error instanceof MediaSizeExceeded) {
      alert(attachFailedTitle(), mediaTooLargeText(undefined, error.maxBytes));
      return;
    }
    alert(attachFailedTitle(), sendErrorText());
  }
}

/** 한 장이 왜 안 갔는지 — 사용자에게 보일 문구. */
function attachFailureReason(
  error: unknown,
  kind: MediaAlbumKind = MEDIA_ALBUM_KIND.photo,
): string {
  if (error instanceof DrmPolicyError) return error.message;
  if (error instanceof MediaPickerTooLarge) return mediaTooLargeText(error.kind, error.limit);
  if (error instanceof MediaSizeExceeded) {
    return mediaTooLargeText(
      kind === MEDIA_ALBUM_KIND.file
        ? 'document'
        : kind === MEDIA_ALBUM_KIND.video
          ? 'video'
          : 'image',
      error.maxBytes,
    );
  }
  if (error instanceof Error && error.message.length > 0) return error.message;
  return sendErrorText();
}

/**
 * 사진 여러 장 — 고른 순서대로 **한 장씩** 읽어 보낸다.
 *
 * - 한 장만 골랐으면 예전 사진 첨부와 완전히 같다({@link runAttachPick} · 묶음 표식 없음).
 * - 두 장 이상이면 같은 묶음 표식을 달아 차례로 보낸다. 받는 쪽은 그 표식으로 한
 *   덩어리로 그린다. 동시에 올리지 않는 이유: 비밀방 사진은 장마다 DRM 서버를 거치고,
 *   파일을 한꺼번에 읽으면 열 장이 동시에 메모리에 올라간다.
 * - 한 장이 실패해도 나머지는 계속 보낸다. 실패는 끝에 **한 번만** 모아서 알린다 —
 *   장마다 알림을 띄우면 열 개가 겹쳐 뜬다.
 */
export async function runAttachImages<A>(params: {
  pick: () => Promise<readonly A[] | null>;
  read: (asset: A) => Promise<PickedFile>;
  send: (picked: PickedFile, album?: MediaAlbumTag) => Promise<void>;
  newAlbumId: () => string;
  alert: AttachAlert;
  /**
   * 묶음 종류 (2026-11-07) — 사진만이 아니라 파일 묶음도 이 흐름을 탄다. 표식에 실려 받는 쪽이
   * 그리는 모양을 고르고, 실패 알림의 `사진 N장` · `파일 N개` 를 가른다. 기본은 사진.
   */
  kind?: MediaAlbumKind;
  /** 고른 뒤 보내기 전에 묻는다(고른 개수). 없으면 바로 보낸다. */
  confirm?: AttachConfirm;
}): Promise<void> {
  const { pick, read, send, newAlbumId, alert, kind = MEDIA_ALBUM_KIND.photo, confirm } = params;
  let assets: readonly A[] | null;
  try {
    assets = await pick();
  } catch {
    alert(attachFailedTitle(), cannotPickText());
    return;
  }
  if (assets === null || assets.length === 0) return;
  // 고르기를 마친 뒤 · 읽기 전에 묻는다 — 취소하면 아무것도 읽지 않는다.
  if (confirm !== undefined && !(await confirm(assets.length))) return;
  const [first] = assets;
  if (assets.length === 1 && first !== undefined) {
    await runAttachPick({ pick: () => read(first), send: (picked) => send(picked), alert });
    return;
  }

  const id = newAlbumId();
  const count = assets.length;
  // 사진 묶음은 종류 칸을 싣지 않는다 — 칸이 없으면 사진이라 이전 앱이 보낸 묶음과 봉투가 같다.
  const tagKind = kind === MEDIA_ALBUM_KIND.photo ? {} : { kind };
  const reasons: string[] = [];
  for (const [index, asset] of assets.entries()) {
    try {
      await send(await read(asset), { id, index, count, ...tagKind });
    } catch (error) {
      reasons.push(attachFailureReason(error, kind));
    }
  }
  if (reasons.length === 0) return;
  const unique = [...new Set(reasons)];
  const detail = unique.join('\n');
  alert(attachFailedTitle(), batchFailureText(kind, count, reasons.length, detail));
}

/** 묶음 일부 · 전부 실패 알림 — 종류마다 단위가 다르다(`사진 N장` · `파일 N개`). */
function batchFailureText(
  kind: MediaAlbumKind,
  count: number,
  failed: number,
  detail: string,
): string {
  // 조사는 단위의 받침을 따른다 — `장을` · `개를`.
  const [en, ko, unit, object] =
    kind === MEDIA_ALBUM_KIND.file
      ? ['files', '파일', '개', '를']
      : kind === MEDIA_ALBUM_KIND.video
        ? ['videos', '동영상', '개', '를']
        : ['photos', '사진', '장', '을'];
  return failed === count
    ? translate(
        `Couldn't send ${count} ${en}.\n${detail}`,
        `${ko} ${count}${unit}${object} 보내지 못했습니다.\n${detail}`,
      )
    : translate(
        `Couldn't send ${failed} of ${count} ${en}.\n${detail}`,
        `${ko} ${count}${unit} 중 ${failed}${unit}${object} 보내지 못했습니다.\n${detail}`,
      );
}

/** 묶음 안에서 동영상 하나가 받는 것 — 효과음은 첫 번째만, 실패는 `say` 로 모아 끝에 한 번 알린다. */
export interface VideoBatchTurn {
  sound: boolean;
  say: AttachAlert;
  /**
   * 두 개 이상을 골랐을 때만 — 같은 묶음 id 를 단다(2026-11-07 · 동영상 묶음). 받는 쪽이 한 덩어리로
   * 그린다. 작은 영상은 `MEDIA` 봉투, 큰 영상은 `media_ref` 봉투에 같은 표식을 싣는다.
   */
  album?: MediaAlbumTag;
}

/**
 * 동영상 여러 개 — 고른 순서대로 **한 개씩** 보낸다. 작은 영상은 파일 전체를 메모리에 올려서 동시에 돌리면
 * 안 된다. 한 개가 실패해도 나머지는 계속 보내고, 실패는 사진 묶음처럼 끝에 한 번만 모아서 알린다.
 * 한 개만 골랐으면 그 사유를 그대로 보여 준다.
 */
export async function runVideoBatch<V>(params: {
  videos: readonly V[];
  send: (video: V, turn: VideoBatchTurn) => Promise<void>;
  alert: AttachAlert;
  /** 보내기 전에 묻는다(고른 개수). 없으면 바로 보낸다. */
  confirm?: AttachConfirm;
  /** 두 개 이상이면 묶음 id 를 만든다. 없으면 묶지 않고 한 개씩 따로 그려진다(예전 동작). */
  newAlbumId?: () => string;
}): Promise<void> {
  const { videos, send, alert, confirm, newAlbumId } = params;
  if (videos.length === 0) return;
  if (confirm !== undefined && !(await confirm(videos.length))) return;
  const failures: { title: string; message: string }[] = [];
  const say: AttachAlert = (title, message) => {
    failures.push({ title, message });
  };
  const count = videos.length;
  const albumId = count > 1 && newAlbumId !== undefined ? newAlbumId() : null;
  for (const [index, video] of videos.entries()) {
    try {
      await send(video, {
        sound: index === 0,
        say,
        ...(albumId !== null && {
          album: { id: albumId, index, count, kind: MEDIA_ALBUM_KIND.video },
        }),
      });
    } catch {
      say(attachFailedTitle(), sendErrorText());
    }
  }
  const [first] = failures;
  if (first === undefined) return;
  if (count === 1) {
    alert(first.title, first.message);
    return;
  }
  const detail = [...new Set(failures.map((failure) => failure.message))].join('\n');
  alert(
    first.title,
    failures.length === count
      ? translate(
          `Couldn't send ${count} videos.\n${detail}`,
          `동영상 ${count}개를 보내지 못했습니다.\n${detail}`,
        )
      : translate(
          `Couldn't send ${failures.length} of ${count} videos.\n${detail}`,
          `동영상 ${count}개 중 ${failures.length}개를 보내지 못했습니다.\n${detail}`,
        ),
  );
}

/**
 * 동영상 묶음 안의 작은 영상 하나를 스레드의 첨부 전송(`sendPickedFile`)으로 보낸다.
 *
 * 스레드의 `sendPickedFile` 은 묶음 표식이 오면 실패를 알림 대신 **throw** 한다(사진 묶음 규칙).
 * 동영상 묶음은 실패를 `turn.say` 로 모아 끝에 한 번 알리므로, 그 throw 를 사유 그대로 `say` 로 옮긴다.
 * 묶음이 아니면 예전처럼 `say` 를 넘겨 스레드가 직접 알리게 한다.
 */
export async function sendBatchedFile(
  send: (picked: PickedFile, album?: MediaAlbumTag, say?: AttachAlert) => Promise<void>,
  picked: PickedFile,
  turn: VideoBatchTurn,
): Promise<void> {
  if (turn.album === undefined) {
    await send(picked, undefined, turn.say);
    return;
  }
  try {
    await send(picked, turn.album, turn.say);
  } catch (error) {
    turn.say(
      attachFailedTitle(),
      error instanceof Error && error.message.length > 0 ? error.message : sendErrorText(),
    );
  }
}

/**
 * 연락처 · 친구 · 비밀채팅 바로가기 — 카드 본문을 만들어 **텍스트 경로**로 보낸다.
 *
 * 카드는 본문 sentinel 이라 미디어 봉인 경로를 타면 안 된다(업로드할 바이트가 없다).
 */
export async function runAttachCard(params: {
  build: () => Promise<string | null>;
  send: (body: string) => Promise<void>;
  alert: AttachAlert;
}): Promise<void> {
  const { build, send, alert } = params;
  try {
    const body = await build();
    if (body === null) return; // 선택 취소.
    await send(body);
  } catch {
    alert(attachFailedTitle(), sendErrorText());
  }
}

/** 연락처 피커 결과 → 카드 본문. 취소(null)는 그대로 통과시킨다. */
export function contactCardBodyFrom(contact: PickedContact | null): string | null {
  if (contact === null) return null;
  return buildContactCardBody(contact.name, contact.phone);
}

/**
 * 비밀채팅 바로가기 카드 본문 — Step 5 (2026-08-03) 이후 · label · 만 · 담는다.
 *
 * 원 · roomId · 필드 · 제거 (계획서 § P2-CD · 결정 3). 비밀 1:1 · 서버 방 개념 · 폐기 ·
 * 카드는 · 탭 시 · 봉투 · 발신자 · 를 · peer · 로 삼아 · 대화 · 진입. 방 확보 · 도 · 이제
 * · 없다 · (K_author · MINT · 는 · 대화 진입 · effect · 가 · 자동).
 */
export function secretShortcutCardBody(): string {
  return buildSecretShortcutCardBody();
}
