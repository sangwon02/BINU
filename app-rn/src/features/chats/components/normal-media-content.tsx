import { Image } from 'expo-image';
import { useMyBubbleColors } from '@/features/chats/my-bubble-color';
import { useEffect, useRef } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { toBase64 } from '@/crypto/encoding';
import { useNormalMediaCache } from '@/features/media/normal-media-cache';
import { downloadNormalMediaBytes, fileNameForMime } from '@/features/media/normal-media-transfer';
import { palette } from '@/theme/colors';

import { isDocumentMime, type ChatMessage } from '../chat-room-model';
import { dsColor } from '@/theme/design-system';

/**
 * Inline content for a NORMAL-chat server-media message (이슈 #10, #16).
 * - 이미지: 서버 바이트를 RAM 캐시로 지연 다운로드 → 인라인 썸네일.
 * - 문서(HWP/Word): 변환 상태 카드(변환 중/미리보기/불가). 탭하면 부모가 페이지
 *   이미지 미리보기를 연다(원본 바이트는 여기서 받지 않는다).
 */
export function NormalMediaContent({ message }: { message: ChatMessage }) {
  // 고른 마스티콘 색(2026-11-03) — 채팅방 안 강조색은 전부 이 색을 따른다.
  const mc = useMyBubbleColors();
  const entry = useNormalMediaCache((state) => state.entries.get(message.id));
  const put = useNormalMediaCache((state) => state.put);
  const inFlight = useRef(false);
  const isDoc = isDocumentMime(message.mimeType);
  const isImage = (message.mimeType ?? '').startsWith('image/');
  const isVideo = (message.mimeType ?? '').startsWith('video/');

  useEffect(() => {
    const url = message.mediaUrl;
    // 이미지에만 인라인 바이트 다운로드. 문서는 페이지 이미지 미리보기, 동영상(#17)은
    // 통째로 RAM 에 올리지 않는다(탭하면 저장/열기).
    if (!isImage || !url || entry || inFlight.current) return;
    inFlight.current = true;
    let cancelled = false;
    downloadNormalMediaBytes(url)
      .then((bytes) => {
        if (cancelled) return;
        put(message.id, {
          bytes,
          mime: message.mimeType ?? 'application/octet-stream',
          name: fileNameForMime(message.mimeType, message.id),
        });
      })
      .catch(() => {
        // Transient download failure — the bubble keeps the "불러오는 중" state; a
        // later history refresh re-triggers this effect.
      })
      .finally(() => {
        inFlight.current = false;
      });
    return () => {
      cancelled = true;
    };
  }, [message.id, message.mediaUrl, message.mimeType, entry, put, isImage]);

  if (isDoc) {
    const status = message.previewStatus;
    const ready = status === 'ready';
    const label = ready
      ? '📄 미리보기 (탭)'
      : status === 'pending'
        ? '미리보기 변환 중…'
        : '미리보기 불가 · 다운로드';
    return (
      <View style={styles.card}>
        <Text style={styles.cardTitle}>{message.body}</Text>
        <Text style={[styles.cardText, { color: mc.background }, !ready && styles.cardMuted]}>
          {label}
        </Text>
      </View>
    );
  }

  // 동영상(#17): 인라인 재생 없이 카드로. 탭하면 저장/열기(onMediaPress).
  if (isVideo) {
    return (
      <View style={styles.card}>
        <Text style={styles.cardTitle}>🎬 {message.body}</Text>
        <Text style={[styles.cardText, { color: mc.background }]}>동영상 · 탭하여 열기</Text>
      </View>
    );
  }

  if (entry && isImage) {
    const uri = `data:${entry.mime};base64,${toBase64(entry.bytes)}`;
    return (
      <Image
        testID="normal-media-thumb"
        source={{ uri }}
        style={styles.thumb}
        contentFit="cover"
        accessibilityLabel="사진"
      />
    );
  }

  return (
    <View style={styles.card}>
      <Text style={[styles.cardText, { color: mc.background }]}>
        {entry ? `${message.body} ›` : '미디어 불러오는 중…'}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  thumb: {
    width: 200,
    height: 200,
    borderRadius: 12,
    backgroundColor: dsColor.neutral.n700,
  },
  card: {
    paddingVertical: 4,
  },
  cardTitle: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '600',
  },
  cardText: {
    color: palette.binuLime,
    fontSize: 13,
    marginTop: 2,
  },
  cardMuted: {
    color: dsColor.neutral.n300,
  },
});
