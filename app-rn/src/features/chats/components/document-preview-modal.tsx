import { Image } from 'expo-image';
import { useMyBubbleColors } from '@/features/chats/my-bubble-color';
import { useEffect, useMemo, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { apiClient } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import { toBase64 } from '@/crypto/encoding';
import { palette } from '@/theme/colors';

import type { ChatMessage } from '../chat-room-model';
import { ViewerScreenLockCover } from './screen-lock-cover';
import { dsColor } from '@/theme/design-system';

/**
 * 문서(HWP/Word) 미리보기 모달(이슈 #16). 서버가 변환한 페이지 이미지를 media_url 에서
 * 내려받아(RAM data URI) 세로로 보여준다. RN 에는 PDF 렌더러가 없어 페이지 이미지가 유일한
 * RAM-친화 미리보기 경로다. 원본 문서는 다운로드 어포던스로 별도 저장한다.
 */
function mediaIdFromUrl(url: string): string {
  const slash = url.lastIndexOf('/');
  return slash >= 0 ? url.slice(slash + 1) : url;
}

export function DocumentPreviewModal({
  message,
  onClose,
}: {
  message: ChatMessage;
  onClose: () => void;
}) {
  // 고른 마스티콘 색(2026-11-03) — 채팅방 안 강조색은 전부 이 색을 따른다.
  const mc = useMyBubbleColors();
  const urls = useMemo(() => message.previewPages ?? [], [message.previewPages]);
  const [pages, setPages] = useState<(string | null)[]>(() => urls.map(() => null));

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      for (let index = 0; index < urls.length; index += 1) {
        try {
          const bytes = await apiClient.requestBinary(
            endpoints.mediaDownload(mediaIdFromUrl(urls[index])),
          );
          if (cancelled) return;
          const uri = `data:image/png;base64,${toBase64(bytes)}`;
          setPages((prev) => {
            const next = [...prev];
            next[index] = uri;
            return next;
          });
        } catch {
          // 한 페이지 실패는 건너뛴다 — 나머지 페이지는 계속 받는다.
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [urls]);

  return (
    <Modal visible animationType="slide" transparent onRequestClose={onClose}>
      <ViewerScreenLockCover>
        <View style={styles.backdrop}>
          <View style={styles.sheet}>
            <View style={styles.header}>
              <Text style={styles.title} numberOfLines={1}>
                {message.mediaUrl ? '문서 미리보기' : '문서'}
              </Text>
              <Pressable
                testID="doc-preview-close"
                onPress={onClose}
                accessibilityRole="button"
                accessibilityLabel="닫기"
              >
                <Text style={[styles.close, { color: mc.background }]}>닫기</Text>
              </Pressable>
            </View>
            <ScrollView contentContainerStyle={styles.pages}>
              {urls.map((url, index) => {
                const uri = pages[index];
                return (
                  <View key={url} style={styles.page}>
                    {uri ? (
                      <Image
                        testID={`doc-preview-page-${index}`}
                        source={{ uri }}
                        style={styles.pageImage}
                        contentFit="contain"
                      />
                    ) : (
                      <Text style={styles.loading}>페이지 {index + 1} 불러오는 중…</Text>
                    )}
                  </View>
                );
              })}
            </ScrollView>
          </View>
        </View>
      </ViewerScreenLockCover>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.85)',
  },
  sheet: {
    flex: 1,
    backgroundColor: '#121212',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  title: {
    flex: 1,
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '600',
  },
  close: {
    color: palette.binuLime,
    fontSize: 15,
    fontWeight: '600',
  },
  pages: {
    paddingHorizontal: 12,
    paddingBottom: 24,
    gap: 10,
  },
  page: {
    width: '100%',
  },
  pageImage: {
    width: '100%',
    aspectRatio: 0.707, // A4 세로 비율 근사 — 로드 전 레이아웃 안정화.
    borderRadius: 6,
    backgroundColor: dsColor.neutral.n700,
  },
  loading: {
    color: dsColor.neutral.n300,
    fontSize: 13,
    paddingVertical: 24,
    textAlign: 'center',
  },
});
