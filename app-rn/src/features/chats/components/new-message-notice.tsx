import { Pressable, StyleSheet, Text, View } from 'react-native';

import { UiIcon } from '@/components/icons/ui-icons';
import { useT } from '@/features/i18n/language-store';
import { dsColor, dsType } from '@/theme/design-system';

import { isHiddenPreview, listPreviewText } from '../list-preview-text';

/**
 * 입력창 위에 띄울 한 줄. 내용을 보여도 되는 메시지만 미리보기를 주고, 그 밖에는 빈 문자열이다 —
 * 그러면 "새 메시지" 로만 알린다.
 *
 * `masked` 는 내용이 화면에 그대로 나오면 안 되는 방이다(비밀방 · 눌러서 보기 방). 이 알림이 말풍선의
 * 가림을 우회해 글을 보여 주면 안 된다.
 */
export function newMessagePreview(bodyText: string | null | undefined, masked: boolean): string {
  if (masked || isHiddenPreview(bodyText)) return '';
  return listPreviewText(bodyText);
}

interface NewMessageNoticeProps {
  /** `newMessagePreview` 결과. 비었으면 "새 메시지" 로 알린다. */
  preview: string;
  /** 보낸 사람 — 비밀방은 넘기지 않는다. */
  senderName?: string;
  onPress: () => void;
  testID: string;
}

/**
 * 옛 메시지를 읽는 중에 온 상대 메시지 알림(2026-11-06). 입력창 바로 위에 떠 있고 누르면 맨 아래로
 * 내려간다. 언제 뜨는지는 `useNewMessageNotice` 가 정한다.
 *
 * 목록을 감싼 칸의 맨 아래에 절대 위치로 놓는다 — 알림이 뜨고 져도 목록이 밀리지 않아 읽던 줄이
 * 움직이지 않는다.
 */
export function NewMessageNotice({ preview, senderName, onPress, testID }: NewMessageNoticeProps) {
  const t = useT();
  const hasPreview = preview.length > 0;
  return (
    <View style={styles.wrap} pointerEvents="box-none">
      <Pressable
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel={t('Go to new message', '새 메시지로 이동')}
        testID={testID}
        style={styles.notice}
      >
        {hasPreview && senderName ? (
          <Text style={styles.name} numberOfLines={1}>
            {senderName}
          </Text>
        ) : null}
        <Text style={styles.preview} numberOfLines={1}>
          {hasPreview ? preview : t('New message', '새 메시지')}
        </Text>
        <UiIcon name="chevronDown" size={18} color={dsColor.neutral.n300} />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { position: 'absolute', left: 16, right: 16, bottom: 8, alignItems: 'center' },
  notice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    maxWidth: '100%',
    minHeight: 44,
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 4,
    backgroundColor: dsColor.neutral.n600,
  },
  name: { ...dsType.ko.bodyStrong14, color: dsColor.neutral.n100, flexShrink: 0, maxWidth: 110 },
  preview: { ...dsType.ko.bodyRegular14, color: dsColor.neutral.n100, flexShrink: 1 },
});
