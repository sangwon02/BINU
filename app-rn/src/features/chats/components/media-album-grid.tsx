/**
 * 여러 개 묶음(사진 · 동영상 · 파일) — 일반방 말풍선 안의 그리드 · 목록.
 *
 * 칸 하나하나는 기존 말풍선(`NormalMediaMessageBubble`)을 칸 크기로 고정해 그린다.
 * 그래서 미리보기 → 원본 자동 받기가 한 장짜리와 똑같이 돈다. 사진 칸을 누르면 그 장부터
 * 묶음 뷰어가 열려 옆으로 넘겨 본다(`MediaAlbumOverlay`). 묶음은 화면에서만 생기고
 * 메시지는 장마다 따로라, 실패한 장은 그 칸에서 따로 다시 보낸다.
 *
 * ## 동영상 · 파일 묶음 (2026-11-07)
 *
 * - **동영상**도 같은 바둑판에 선다. 작은 영상은 포스터 카드(`VideoInner`)를 칸 크기로, 큰 영상
 *   (`media_ref`)은 포스터 · 스켈레톤 타일로 그린다. 묶음 뷰어는 사진만 넘겨 보므로 동영상 칸은
 *   한 개짜리 동영상 뷰어로 연다.
 * - **파일**이 하나라도 있으면 바둑판 대신 **목록**이다(`mediaBundleLayout`) — 한 말풍선 안에 파일
 *   카드를 차례로 쌓는다. 말풍선 상자(라임/회색)는 스레드가 그린다(목록일 때는 상자를 깐다).
 */

import { useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import { maxBubbleMediaWidth } from '@/features/chats/bubble-metrics';
import { albumGridChunks } from '@/features/chats/media-album';
import {
  BUNDLE_LAYOUT,
  BUNDLE_MEMBER_KIND,
  bundleMemberKindOf,
  type BundleMemberKind,
} from '@/features/chats/media-bundle';
import {
  decodeMediaBodyText,
  messageIdHexToBytes,
  type DecodedMediaBodyText,
} from '@/features/chats/normal-media-body-codec';
import { useMyBubbleColors } from '@/features/chats/my-bubble-color';
import { useT } from '@/features/i18n/language-store';
import {
  decodeMediaRefPayloadOrNull,
  mediaRefPreviewOf,
  type MediaRefPayload,
} from '@/features/media/media-envelope';
import { formatMediaDuration, mediaPreviewSourceOf } from '@/features/media/media-preview-model';
import { MediaAlbumOverlay } from '@/features/media/media-preview-overlay';
import { mediaBlobProgressKey, useMediaProgress } from '@/features/media/media-progress-store';
import { dsColor } from '@/theme/design-system';

import { formatSize, LargeVideoViewerModal, VideoSkeletonTile } from './large-video-bubble';
import { useOpenLargeVideo } from './large-video-viewer-context';
import { NormalMediaMessageBubble } from './normal-media-message-bubble';

const GAP = 2;

export interface MediaAlbumGridMember {
  messageId: string;
  /** 그룹 DB 는 본문이 null 일 수 있다(그런 칸은 그리지 않는다). */
  bodyText: string | null;
  status?: string;
  /** 일반 1:1 모듈 보호 — 보호된 작성자의 사진(평문을 디스크 캐시에 남기지 않는다). */
  protectedAuthor?: true;
}

export interface MediaAlbumGridProps<T extends MediaAlbumGridMember> {
  /** 묶음 전체 — 고른 순서. */
  members: readonly T[];
  mine?: boolean;
  blockDownload?: boolean;
  /** 방 전체 사진 뷰어로 그 장을 연다. false 면 그 장은 방 목록에 없어 이 묶음만 넘겨 본다. */
  onOpenMember?: (messageId: string) => boolean;
  /** 칸을 길게 누르면 그 장의 메시지 동작(삭제 등)을 연다. */
  onLongPressMember?: (member: T) => void;
  /** 보내기 실패한 칸의 재시도. 내 묶음에만 넘긴다. */
  onRetryMember?: (messageId: string) => void;
}

/** 칸 하나 — 작은 첨부(`MEDIA` 봉투)이거나 큰 동영상(`media_ref`). */
type Tile<T> =
  | {
      member: T;
      kind: Exclude<BundleMemberKind, typeof BUNDLE_MEMBER_KIND.largeVideo>;
      decoded: DecodedMediaBodyText;
      messageId: Uint8Array;
    }
  | { member: T; kind: typeof BUNDLE_MEMBER_KIND.largeVideo; payload: MediaRefPayload };

function tileOf<T extends MediaAlbumGridMember>(member: T): Tile<T> | null {
  const kind = bundleMemberKindOf(member.bodyText);
  if (kind === null) return null;
  if (kind === BUNDLE_MEMBER_KIND.largeVideo) {
    const payload = decodeMediaRefPayloadOrNull(member.bodyText ?? '');
    return payload === null ? null : { member, kind, payload };
  }
  try {
    const decoded = decodeMediaBodyText(member.bodyText ?? '');
    const messageId = messageIdHexToBytes(member.messageId);
    return messageId === null ? null : { member, kind, decoded, messageId };
  } catch {
    return null;
  }
}

export function MediaAlbumGrid<T extends MediaAlbumGridMember>(props: MediaAlbumGridProps<T>) {
  const tiles = useMemo(
    () => props.members.flatMap((member) => tileOf(member) ?? []),
    [props.members],
  );
  const layout = tiles.some((tile) => tile.kind === BUNDLE_MEMBER_KIND.file)
    ? BUNDLE_LAYOUT.list
    : BUNDLE_LAYOUT.grid;
  return layout === BUNDLE_LAYOUT.list ? (
    <BundleList tiles={tiles} {...props} />
  ) : (
    <BundleGrid tiles={tiles} {...props} />
  );
}

function BundleGrid<T extends MediaAlbumGridMember>({
  tiles,
  mine = false,
  blockDownload = false,
  onOpenMember,
  onLongPressMember,
  onRetryMember,
}: MediaAlbumGridProps<T> & { tiles: Tile<T>[] }) {
  const t = useT();
  const { width: viewportWidth } = useWindowDimensions();
  const width = maxBubbleMediaWidth(viewportWidth);
  const rows = useMemo(() => albumGridChunks(tiles), [tiles]);
  // 묶음 뷰어가 넘길 장 목록 — 사진 칸만, 그리드와 같은 순서다(뷰어는 사진만 넘겨 본다).
  const photoTiles = useMemo(
    () =>
      tiles.flatMap((tile) =>
        tile.kind === BUNDLE_MEMBER_KIND.image
          ? [{ ...tile, kind: BUNDLE_MEMBER_KIND.image } as const]
          : [],
      ),
    [tiles],
  );
  const viewerItems = useMemo(
    () =>
      photoTiles.map(({ member, decoded, messageId }) => ({
        body: decoded.body,
        messageId,
        ...(decoded.filename !== undefined && { filename: decoded.filename }),
        ...(member.protectedAuthor === true && { ephemeral: true }),
      })),
    [photoTiles],
  );
  const [openAt, setOpenAt] = useState<number | null>(null);
  return (
    <>
      <View style={[styles.grid, { width }]} testID="media-album-grid">
        {rows.map((cells, row) => {
          const side = (width - GAP * (cells.length - 1)) / cells.length;
          return (
            <View key={row} style={styles.row}>
              {cells.map((tile) => {
                const { member } = tile;
                const longPress = onLongPressMember && (() => onLongPressMember(member));
                return (
                  <View key={member.messageId} style={{ width: side, height: side }}>
                    {tile.kind === BUNDLE_MEMBER_KIND.largeVideo ? (
                      <LargeVideoGridTile
                        messageId={member.messageId}
                        payload={tile.payload}
                        side={side}
                        ephemeral={member.protectedAuthor === true}
                        {...(longPress && { onLongPress: longPress })}
                        testID={`media-album-large-video-${member.messageId}`}
                      />
                    ) : (
                      <NormalMediaMessageBubble
                        body={tile.decoded.body}
                        messageId={tile.messageId}
                        {...(tile.decoded.filename !== undefined && {
                          filename: tile.decoded.filename,
                        })}
                        frame={{ width: side, height: side }}
                        // 사진은 한 장짜리 뷰어 대신 이 칸부터 옆으로 넘겨 본다. 동영상은 묶음 뷰어가
                        // 넘겨 볼 수 없어 말풍선 자체 뷰어(재생)로 연다.
                        {...(tile.kind === BUNDLE_MEMBER_KIND.image && {
                          onPressOverride: () => {
                            if (onOpenMember?.(member.messageId) === true) return;
                            setOpenAt(
                              photoTiles.findIndex(
                                (photo) => photo.member.messageId === member.messageId,
                              ),
                            );
                          },
                        })}
                        mine={mine}
                        blockDownload={blockDownload}
                        // 보호된 작성자의 사진 — 평문을 디스크 캐시에 남기지 않는다(모듈 보호).
                        ephemeral={member.protectedAuthor === true}
                        {...(longPress && { onLongPress: longPress })}
                      />
                    )}
                    {onRetryMember && member.status === 'failed' ? (
                      <Pressable
                        style={styles.failed}
                        onPress={() => onRetryMember(member.messageId)}
                        accessibilityRole="button"
                        accessibilityLabel={t('Resend this item', '이 항목 다시 보내기')}
                        testID={`media-album-retry-${member.messageId}`}
                      >
                        <Text style={styles.failedLabel}>{t('Retry', '재시도')}</Text>
                      </Pressable>
                    ) : null}
                  </View>
                );
              })}
            </View>
          );
        })}
      </View>
      {openAt !== null && openAt >= 0 ? (
        <MediaAlbumOverlay
          visible
          items={viewerItems}
          startIndex={openAt}
          allowSave={!blockDownload}
          onClose={() => setOpenAt(null)}
        />
      ) : null}
    </>
  );
}

/**
 * 파일 묶음 — 한 말풍선 안에 파일 카드를 차례로 쌓는다. 카드 하나하나는 한 개짜리 파일 말풍선과
 * 같은 것이라 받기 · 열기 · 저장이 그대로다. 말풍선 상자는 스레드가 깐다.
 */
function BundleList<T extends MediaAlbumGridMember>({
  tiles,
  mine = false,
  blockDownload = false,
  onLongPressMember,
  onRetryMember,
}: MediaAlbumGridProps<T> & { tiles: Tile<T>[] }) {
  const t = useT();
  const myColors = useMyBubbleColors();
  const divider = mine ? myColors.body : dsColor.neutral.n600;
  return (
    <View style={styles.list} testID="media-album-list">
      {tiles.map((tile, index) => {
        const { member } = tile;
        const longPress = onLongPressMember && (() => onLongPressMember(member));
        return (
          <View key={member.messageId}>
            {index > 0 ? <View style={[styles.divider, { backgroundColor: divider }]} /> : null}
            <View style={styles.listRow} testID={`media-album-list-row-${member.messageId}`}>
              {tile.kind === BUNDLE_MEMBER_KIND.largeVideo ? (
                // 파일 묶음에 큰 영상이 섞일 일은 없다(파일 고르기는 작은 첨부만) — 그래도 오면 이름만.
                <Text style={[styles.fallbackName, mine && { color: myColors.headline }]}>
                  {tile.payload.name}
                </Text>
              ) : (
                <NormalMediaMessageBubble
                  body={tile.decoded.body}
                  messageId={tile.messageId}
                  {...(tile.decoded.filename !== undefined && { filename: tile.decoded.filename })}
                  mine={mine}
                  blockDownload={blockDownload}
                  ephemeral={member.protectedAuthor === true}
                  {...(longPress && { onLongPress: longPress })}
                />
              )}
              {onRetryMember && member.status === 'failed' ? (
                <Pressable
                  onPress={() => onRetryMember(member.messageId)}
                  accessibilityRole="button"
                  accessibilityLabel={t('Resend this file', '이 파일 다시 보내기')}
                  testID={`media-album-retry-${member.messageId}`}
                  style={styles.listRetry}
                >
                  <Text style={[styles.listRetryLabel, mine && { color: myColors.headline }]}>
                    {t('Retry', '재시도')}
                  </Text>
                </Pressable>
              ) : null}
            </View>
          </View>
        );
      })}
    </View>
  );
}

/**
 * 큰 동영상 칸 — 포스터(있으면) · 길이 칩 위에 받는 중 링. 누르면 한 개짜리 큰 동영상 뷰어가 열린다
 * (`LargeVideoBubble` 과 같은 플레이어). 원본은 누른 뒤에야 받는다.
 */
function LargeVideoGridTile({
  messageId,
  payload,
  side,
  ephemeral,
  onLongPress,
  testID,
}: {
  messageId: string;
  payload: MediaRefPayload;
  side: number;
  ephemeral: boolean;
  onLongPress?: () => void;
  testID: string;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const openInHost = useOpenLargeVideo();
  const progress = useMediaProgress(mediaBlobProgressKey(payload.media_id));
  const poster = useMemo(() => {
    const { durationMs, thumbnail } = mediaRefPreviewOf(payload);
    const sizeLabel = formatSize(payload.size, t);
    const durationLabel = formatMediaDuration(durationMs);
    return {
      source:
        thumbnail === undefined
          ? null
          : mediaPreviewSourceOf({ contentType: payload.mime, thumbnail }),
      size: { width: side, height: side },
      meta: durationLabel.length > 0 ? `${durationLabel} · ${sizeLabel}` : sizeLabel,
    };
  }, [payload, side, t]);
  return (
    <>
      <Pressable
        onPress={() => {
          if (openInHost !== null) openInHost(messageId, payload);
          else setOpen(true);
        }}
        {...(onLongPress && { onLongPress })}
        delayLongPress={280}
        accessibilityRole="button"
        accessibilityLabel={t(`Play video ${payload.name}`, `동영상 ${payload.name} 재생`)}
        testID={testID}
      >
        <VideoSkeletonTile
          progress={progress}
          width={side}
          height={side}
          poster={poster}
          ephemeral={ephemeral}
          testID={`${testID}-tile`}
        />
      </Pressable>
      {open ? <LargeVideoViewerModal payload={payload} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

const styles = StyleSheet.create({
  grid: { gap: GAP, borderRadius: 8, overflow: 'hidden' },
  row: { flexDirection: 'row', gap: GAP },
  failed: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.55)',
  },
  failedLabel: { color: '#FFFFFF', fontSize: 13, fontWeight: '600' },
  list: { gap: 0 },
  listRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6 },
  divider: { height: StyleSheet.hairlineWidth, opacity: 0.6 },
  listRetry: { paddingHorizontal: 6, paddingVertical: 4 },
  listRetryLabel: { color: '#FFFFFF', fontSize: 12, fontWeight: '600' },
  fallbackName: { color: '#FFFFFF', fontSize: 14 },
});
