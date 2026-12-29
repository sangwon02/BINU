/**
 * 비밀방 사진 묶음 — "사진 N장" 말풍선과, 한 장씩 넘겨 보는 보호 뷰어.
 *
 * 비밀방 사진은 DRM 파일이라 목록에 미리보기를 깔지 않는다(평문 썸네일이 없다). 그래서
 * 묶음은 장수만 보여 주고, 열면 보호 뷰어 하나에서 좌우로 넘기며 한 장씩 본다. 장마다
 * 받는 파일 · 열람 세션 · 작성자 키 검사는 한 장짜리(`SecretMediaModal`)와 같다.
 */

import { useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import type { MediaBody } from '@/crypto/normal/media';
import { MEDIA_ALBUM_KIND, mediaAlbumKindOf } from '@/features/chats/media-album';
import { bundleMemberKindOf } from '@/features/chats/media-bundle';
import {
  decodeMediaBodyText,
  isMediaBodyText,
  mediaAlbumOf,
  messageIdHexToBytes,
} from '@/features/chats/normal-media-body-codec';
import {
  isOpenableRoomMessage,
  roomMessagesOldestFirst,
} from '@/features/chats/room-photo-gallery';
import { useNormalMediaDownload } from '@/features/chats/use-normal-media-download';
import { useT } from '@/features/i18n/language-store';
import { drmPhotoName, SECRET_DRM_MIME } from '@/features/media/drm-policy';
import { DrmViewerModal } from '@/features/media/drm-viewer-modal';

import { useGroupKAuthorSessionStore } from '../group-kauthor-session-store';
import { useKAuthorSessionStore } from '../k-author-session-store';
import { useSecretModuleStore } from '../secret-module-store';
import { useSecretVaultStore } from '../secret-vault-store';
import type { SecretSignalAxis } from './secret-media-modal';
import { dsColor } from '@/theme/design-system';

/** 비밀방 뷰어가 여는 첨부 한 장. */
export interface SecretOpenMedia {
  body: MediaBody;
  messageIdBytes: Uint8Array;
  messageIdHex: string;
  senderId: string;
  filename?: string;
  /** 뷰어 상단에 적을 보낸 사람. 없으면 '사진'. */
  senderName?: string;
}

interface SecretAlbumCandidate {
  messageId: string;
  senderId: string;
  bodyText: string | null;
  status?: string;
  lockedByAuthorId?: string | undefined;
}

/**
 * 비밀방에서 묶어도 되는 장 — 잠기지 않은 DRM 사진만. DRM 으로 못 보낸 형식(HEIC 등)은
 * 평문 미리보기 뷰어로 열리는 다른 종류라 한 뷰어에서 넘길 수 없으므로 따로 그린다.
 */
export function canGroupSecretPhoto(message: SecretAlbumCandidate): boolean {
  if (message.lockedByAuthorId !== undefined) return false;
  const text = message.bodyText ?? '';
  if (!isMediaBodyText(text)) return false;
  try {
    return decodeMediaBodyText(text).body.contentType === SECRET_DRM_MIME;
  } catch {
    return false;
  }
}

/**
 * 비밀방 묶음 접기 판정 (2026-11-07) — 사진 묶음은 예전 그대로(잠기지 않은 DRM 사진만), 동영상 ·
 * 파일 묶음은 잠기지 않은 첨부(작은 첨부 · 큰 동영상)를 같은 묶음 id 로 묶는다. 묶인 덩어리는
 * DRM 사진만이면 `SecretAlbumBubble`, 아니면 `SecretBundleBubble` 로 그린다(`isSecretPhotoAlbum`).
 */
export function canGroupSecretBundle(message: SecretAlbumCandidate): boolean {
  if (message.lockedByAuthorId !== undefined) return false;
  const tag = mediaAlbumOf(message.bodyText ?? '');
  if (tag === null) return false;
  if (mediaAlbumKindOf(tag) === MEDIA_ALBUM_KIND.photo) return canGroupSecretPhoto(message);
  return bundleMemberKindOf(message.bodyText) !== null;
}

/**
 * 접힌 묶음이 사진 묶음(DRM 사진만 · 사진 뷰어로 넘겨 본다)인가. 아니면 동영상 · 파일 목록이다.
 *
 * ⚠️ `canGroupSecretPhoto` 만으로는 못 가른다 — 그건 "DRM 이면 사진" 으로 보는데(묶음이 사진뿐이던
 * 시절 규칙), 보호 문서 묶음도 전부 DRM 이다. 그래서 묶음 표식의 종류를 함께 본다.
 */
export function isSecretPhotoAlbum(members: readonly SecretAlbumCandidate[]): boolean {
  return members.every((member) => {
    const tag = mediaAlbumOf(member.bodyText ?? '');
    return (
      tag !== null &&
      mediaAlbumKindOf(tag) === MEDIA_ALBUM_KIND.photo &&
      canGroupSecretPhoto(member)
    );
  });
}

/** 묶음 → 뷰어가 차례로 열 장 목록(고른 순서). 해석에 실패한 장은 뺀다. */
export function secretAlbumItems(members: readonly SecretAlbumCandidate[]): SecretOpenMedia[] {
  return members.flatMap((member) => {
    try {
      const decoded = decodeMediaBodyText(member.bodyText ?? '');
      const messageIdBytes = messageIdHexToBytes(member.messageId);
      if (messageIdBytes === null) return [];
      return [
        {
          body: decoded.body,
          messageIdBytes,
          messageIdHex: member.messageId,
          senderId: member.senderId,
          ...(decoded.filename !== undefined && { filename: decoded.filename }),
        },
      ];
    } catch {
      return [];
    }
  });
}

/**
 * 방의 DRM 사진 전부(오래된 순) — 묶음 경계를 넘어 전에 보낸 사진까지 이어 본다. 고르는 기준은
 * 일반방과 같고(`room-photo-gallery`), DRM 문서와 DRM 이 아닌 첨부는 뺀다.
 */
export function secretRoomPhotos<T extends SecretAlbumCandidate>(
  rowsNewestFirst: readonly T[],
  membersOf: ReadonlyMap<string, T[]>,
  isHidden: (row: T) => boolean,
  senderNameOf: (senderId: string) => string,
): SecretOpenMedia[] {
  const photos = roomMessagesOldestFirst(rowsNewestFirst, membersOf, isHidden).filter(
    (message) => isOpenableRoomMessage(message) && canGroupSecretPhoto(message),
  );
  return secretAlbumItems(photos)
    .filter((item) => drmPhotoName(item.filename) !== null)
    .map((item) => ({ ...item, senderName: senderNameOf(item.senderId) }));
}

/** 말풍선 안 — 무엇이 왔는지(장수)만 알린다. 탭하면 묶음 뷰어. */
export function SecretAlbumBubble({
  count,
  mine,
  onOpen,
  onLongPress,
  testID,
}: {
  count: number;
  mine: boolean;
  onOpen: () => void;
  onLongPress?: () => void;
  testID?: string;
}) {
  const t = useT();
  return (
    <Pressable
      onPress={onOpen}
      {...(onLongPress && { onLongPress })}
      delayLongPress={280}
      accessibilityRole="button"
      accessibilityLabel={t(`Open ${count} photos`, `사진 ${count}장 열기`)}
      testID={testID}
    >
      <View>
        <Text style={[styles.title, mine && styles.mine]}>
          {t(`📷 ${count} Photos`, `📷 사진 ${count}장`)}
        </Text>
        <Text style={[styles.hint, mine && styles.mineHint]}>
          {t('Tap to view one by one', '눌러서 한 장씩 보기')}
        </Text>
      </View>
    </Pressable>
  );
}

export interface SecretAlbumModalProps {
  items: readonly SecretOpenMedia[];
  /** 처음 보여 줄 장. 없으면 첫 장. */
  startIndex?: number;
  /** 지금 장의 번호가 바뀔 때마다 알린다 — 오래된 끝에 가까워지면 위 쪽을 읽는다. */
  onIndexChange?: (index: number) => void;
  /** 그 장을 지금 열어도 되는가 — 스레드의 현재 메시지로 판정한다(잠기면 닫는다). */
  isAllowed: (messageIdHex: string) => boolean;
  conversationId: string;
  /** 작성자 키를 어느 축에서 찾을지 · 1:1 'peer' · 그룹 'room'. */
  signalAxis: SecretSignalAxis;
  onClose: () => void;
}

interface LoadedItem {
  messageIdHex: string;
  localUri: string | null;
  error?: string;
  retry: () => void;
}

/**
 * 묶음 뷰어. 모달은 하나만 띄우고, 장을 넘기면 받는 쪽(`AlbumItemLoader`)만 그 장으로
 * 바꿔 끼운다 — 보호 뷰어는 새 파일이 오면 이전 열람 세션을 닫고 새로 연다.
 */
export function SecretAlbumModal({
  items,
  startIndex = 0,
  onIndexChange,
  isAllowed,
  conversationId,
  signalAxis,
  onClose,
}: SecretAlbumModalProps) {
  const t = useT();
  // 번호가 아니라 메시지로 기억한다 — 보는 동안 위 쪽을 읽으면 앞에 사진이 붙어 번호가 밀린다.
  // 지금 장이 목록에서 빠지면 `item` 이 없어져 아래 문에서 닫힌다.
  const [currentId, setCurrentId] = useState(items[startIndex]?.messageIdHex);
  const [loaded, setLoaded] = useState<LoadedItem | null>(null);
  const index = items.findIndex((candidate) => candidate.messageIdHex === currentId);
  const item = items[index];
  const modulePhase = useSecretModuleStore((s) => s.phase);
  const vaultPhase = useSecretVaultStore((s) => s.phase);
  const directKey = useKAuthorSessionStore((s) =>
    item ? s.cache.get(item.senderId)?.get(conversationId) : undefined,
  );
  const groupKey = useGroupKAuthorSessionStore((s) =>
    item ? s.cache.get(conversationId)?.get(item.senderId) : undefined,
  );
  // 한 장짜리 뷰어(`SecretMediaModal`)와 같은 문 — 하나라도 어긋나면 열지 않고 닫는다.
  const blocked =
    item === undefined ||
    !isAllowed(item.messageIdHex) ||
    !(signalAxis === 'room' ? groupKey : directKey) ||
    modulePhase !== 'ready' ||
    vaultPhase !== 'open';
  useEffect(() => {
    if (blocked) onClose();
  }, [blocked, onClose]);

  // 넘기는 순간 이전 장의 파일 경로를 버린다. 남겨 두면 뷰어가 이미 지운 임시 파일을
  // 다시 읽으려다 "보호 파일을 확인할 수 없습니다" 가 뜬다.
  const go = (next: number) => {
    setLoaded(null);
    setCurrentId(items[next]?.messageIdHex);
  };
  useEffect(() => {
    if (index >= 0) onIndexChange?.(index);
  }, [index, onIndexChange]);
  const secret = useMemo(
    () =>
      item && {
        context: {
          kind: signalAxis === 'room' ? ('group' as const) : ('direct' as const),
          conversationId,
          authorId: item.senderId,
        },
        messageId: item.messageIdBytes,
      },
    [item, signalAxis, conversationId],
  );

  if (blocked || secret === undefined) return null;
  const current = loaded?.messageIdHex === item.messageIdHex ? loaded : null;
  return (
    <>
      <AlbumItemLoader
        key={item.messageIdHex}
        item={item}
        conversationId={conversationId}
        onLoaded={setLoaded}
      />
      <DrmViewerModal
        localUri={current?.localUri ?? null}
        error={current?.error}
        {...(current !== null && { onRetry: current.retry })}
        secret={secret}
        onClose={onClose}
        // 일반방 사진 뷰어와 같은 상단 줄 — ‹ 와 보낸 사람. 넘기기는 옆으로 밀기만.
        title={item.senderName ?? t('Photo', '사진')}
        nav={{
          index,
          count: items.length,
          onPrev: () => go(index - 1),
          onNext: () => go(index + 1),
        }}
      />
    </>
  );
}

/** 지금 장 하나를 받아(복호 포함) 부모에게 알린다. 장이 바뀌면 key 로 새로 뜬다. */
function AlbumItemLoader({
  item,
  conversationId,
  onLoaded,
}: {
  item: SecretOpenMedia;
  conversationId: string;
  onLoaded: (loaded: LoadedItem) => void;
}) {
  const { state, localUri, error, download, cancelled } = useNormalMediaDownload(
    item.body,
    item.messageIdBytes,
    {
      fileName: item.filename,
      // 비밀방 규율 · 평문 임시 파일은 이 장을 보는 동안만 (언마운트 즉시 삭제 + 시작 sweep).
      secretRoom: true,
      secretRoomId: conversationId,
    },
  );
  useEffect(() => {
    if (state === 'idle' && !cancelled) void download();
  }, [state, cancelled, download]);
  useEffect(() => {
    onLoaded({
      messageIdHex: item.messageIdHex,
      localUri,
      ...(error && { error: error.message }),
      retry: () => void download(),
    });
  }, [item.messageIdHex, localUri, error, download, onLoaded]);
  return null;
}

const styles = StyleSheet.create({
  title: { color: '#FFFFFF', fontSize: 15, fontWeight: '600' },
  hint: { color: dsColor.neutral.n300, fontSize: 12, marginTop: 6 },
  mine: { color: dsColor.neutral.n800 },
  mineHint: { color: dsColor.neutral.n600 },
});
