import { useState } from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';

import type { NormalMediaMessageBubbleProps } from '@/features/chats/components/normal-media-message-bubble';
import { useNormalMediaDownload } from '@/features/chats/use-normal-media-download';
import { useT } from '@/features/i18n/language-store';

import { DrmViewerModal } from './drm-viewer-modal';
import { dsColor } from '@/theme/design-system';

export function DrmMediaBubble({
  body,
  messageId,
  filename,
  onPressOverride,
  onLongPress,
  previewOnly = false,
  mine,
  ephemeral = false,
}: NormalMediaMessageBubbleProps) {
  const t = useT();
  const [open, setOpen] = useState(false);
  // Hide only the DRM wrapper suffix in the label; keep the stored/download name intact.
  const displayName = filename?.replace(/\.binu$/i, '') || t('Protected file', '보호 파일');
  const { state, localUri, error, download } = useNormalMediaDownload(body, messageId, {
    fileName: filename,
    // 보호된 작성자의 파일 — 평문을 디스크 캐시에 남기지 않는다(`NormalMediaMessageBubbleProps.ephemeral`).
    ...(ephemeral && { secretRoom: true }),
  });
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t('Open file', '파일 열기')}
        onLongPress={onLongPress}
        testID="drm-media-bubble"
        onPress={() => {
          if (onPressOverride) {
            onPressOverride();
            return;
          }
          if (previewOnly) return;
          setOpen(true);
          if (state === 'idle' || state === 'error') void download();
        }}
      >
        <Text style={[styles.name, mine && styles.mine]}>{displayName}</Text>
        <Text style={[styles.hint, mine && styles.mine]}>{t('Open file', '파일 열기')}</Text>
      </Pressable>
      {open && (
        <DrmViewerModal
          localUri={localUri}
          error={error?.message}
          onRetry={() => void download()}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

const styles = StyleSheet.create({
  name: { color: '#FFFFFF', fontSize: 15, fontWeight: '600', maxWidth: 236 },
  hint: { color: dsColor.neutral.n300, fontSize: 12, marginTop: 6 },
  mine: { color: dsColor.neutral.n800 },
});
