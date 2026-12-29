/**
 * 비밀방 동영상 · 파일 묶음 말풍선.
 *
 * 비밀방 사진 묶음은 "📷 사진 N장" 한 줄 + DRM 사진 뷰어(`SecretAlbumBubble`)다. 동영상 · 파일은 그
 * 뷰어로 넘겨 볼 수 없으므로, 한 말풍선 안에 한 개짜리 파일 말풍선과 **같은 줄**(`📄 이름` · 밑줄)을
 * 차례로 쌓고 줄마다 따로 연다:
 *
 * - 작은 첨부(`MEDIA` 봉투 · 보호 문서 · 작은 영상)는 스레드의 한 개짜리 경로(`onOpenMedia` →
 *   `SecretMediaModal`) 그대로 — 모듈 · 볼트 · 작성자 키 검사와 저장 승인이 같다.
 * - 큰 동영상(`media_ref`)은 한 개짜리 큰 동영상 말풍선과 같은 전체 화면 플레이어로 연다.
 *
 * 평문 미리보기는 그리지 않는다(이 방의 규율 — 이름 줄만).
 */

import { useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View, type StyleProp, type TextStyle } from 'react-native';

import { LargeVideoViewerModal } from '@/features/chats/components/large-video-bubble';
import { useOpenLargeVideo } from '@/features/chats/components/large-video-viewer-context';
import { formatFileSize, mediaBubbleLabel } from '@/features/media/media-file-naming';
import { decodeMediaRefPayloadOrNull, type MediaRefPayload } from '@/features/media/media-envelope';
import { useT } from '@/features/i18n/language-store';

import { secretAlbumItems, type SecretOpenMedia } from './secret-album-modal';

interface SecretBundleMember {
  messageId: string;
  senderId: string;
  bodyText: string | null;
}

type BundleRow =
  | { messageId: string; label: string; size: number; open: SecretOpenMedia }
  | { messageId: string; label: string; size: number; large: MediaRefPayload };

function rowsOf(members: readonly SecretBundleMember[]): BundleRow[] {
  return members.flatMap((member): BundleRow[] => {
    const payload = decodeMediaRefPayloadOrNull(member.bodyText ?? '');
    if (payload !== null) {
      return [
        {
          messageId: member.messageId,
          label: `🎬 ${payload.name}`,
          size: payload.size,
          large: payload,
        },
      ];
    }
    const [item] = secretAlbumItems([member]);
    if (item === undefined) return [];
    const kindLabel = mediaBubbleLabel({
      contentType: item.body.contentType,
      filename: item.filename,
    });
    // 동영상은 `(동영상)` 대신 이름을 보여 준다 — 묶음에서는 무엇이 몇 개 왔는지가 이름으로 갈린다.
    const label =
      item.body.contentType.toLowerCase().startsWith('video/') && item.filename !== undefined
        ? `🎬 ${item.filename}`
        : kindLabel;
    return [{ messageId: member.messageId, label, size: item.body.originalSize, open: item }];
  });
}

export function SecretBundleBubble<T extends SecretBundleMember>({
  members,
  onOpenMedia,
  onLongPressMember,
  textStyle,
  metaColor,
  testID,
}: {
  members: readonly T[];
  /** 작은 첨부를 여는 스레드의 한 개짜리 경로(`SecretMediaModal`). */
  onOpenMedia: (media: SecretOpenMedia) => void;
  /** 꾹 누른 **그 줄**의 메시지 — 공감 · 삭제가 묶음의 대표 메시지로 가면 다른 파일이 지워진다. */
  onLongPressMember?: (member: T) => void;
  /** 스레드의 본문 글자 모양(내 말풍선 · 상대 말풍선 색 포함) — 한 개짜리 파일 줄과 같게. */
  textStyle: StyleProp<TextStyle>;
  /** 크기 · 개수 글자의 색. */
  metaColor: string;
  testID?: string;
}) {
  const t = useT();
  const openInHost = useOpenLargeVideo();
  const rows = useMemo(() => rowsOf(members), [members]);
  // payload 가 아니라 메시지 id 를 쥔다 — 그 메시지가 전체 삭제되면 뷰어도 같이 닫혀야 한다.
  const [largeId, setLargeId] = useState<string | null>(null);
  // `rows` 는 members 가 바뀔 때마다 새로 풀려 payload 객체가 새것이 되고, 플레이어의 받기 이펙트는
  // 그 객체에 걸려 있다. 본문 문자열로 묶어 다른 줄이 바뀌어도 받기가 처음부터 다시 돌지 않게 한다.
  const largeBody =
    largeId === null ? null : (members.find((m) => m.messageId === largeId)?.bodyText ?? null);
  const large = useMemo(
    () => (largeBody === null ? null : decodeMediaRefPayloadOrNull(largeBody)),
    [largeBody],
  );
  // 사라진 id 를 남겨 두면 같은 메시지가 목록에 다시 들어올 때 뷰어가 저절로 열린다.
  if (largeId !== null && large === null) setLargeId(null);
  return (
    <View testID={testID} style={styles.list}>
      {rows.map((row) => (
        <Pressable
          key={row.messageId}
          onPress={() => {
            if ('open' in row) onOpenMedia(row.open);
            else if (openInHost !== null) openInHost(row.messageId, row.large);
            else setLargeId(row.messageId);
          }}
          {...(onLongPressMember && {
            onLongPress: () => {
              const member = members.find((m) => m.messageId === row.messageId);
              if (member !== undefined) onLongPressMember(member);
            },
          })}
          delayLongPress={280}
          accessibilityRole="button"
          accessibilityLabel={t(`Open ${row.label}`, `${row.label} 열기`)}
          testID={`secret-bundle-row-${row.messageId}`}
          style={styles.row}
        >
          <Text numberOfLines={1} style={[textStyle, styles.name]}>
            {row.label}
          </Text>
          <Text style={[styles.size, { color: metaColor }]}>{formatFileSize(row.size)}</Text>
        </Pressable>
      ))}
      {large !== null ? (
        <LargeVideoViewerModal payload={large} onClose={() => setLargeId(null)} />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  list: { gap: 6 },
  row: { gap: 1 },
  name: { textDecorationLine: 'underline', fontWeight: '600' },
  size: { fontSize: 11 },
});
