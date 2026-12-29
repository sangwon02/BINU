import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { useActiveNotice } from '@/api/hooks/useNotices';
import type { Notice } from '@/api/schemas/notices';
import { LucideIcon, type LucideIconName } from '@/components/icons/lucide-icon';
import { useT } from '@/features/i18n/language-store';
import { fontFamily } from '@/theme';
import { redesignColors, redesignRadius } from '@/theme/redesign';

import { openQaBoardLink, type QaBoardLink } from '../qa-board-links';

import { NoticeSheet } from './notice-sheet';

/**
 * 채팅 목록 맨 위 QA 게시판 — 운영자 공지 · 의견 보내기(구글 폼) 두 칸. 공지가 앞이다(2026-11-10).
 *
 * 2026-10-30: 아이콘 + 제목 + 설명 두 줄이라 필터 탭 위에서 너무 높고 무거워 보였다 →
 * 한 줄짜리 얇은 칩(높이 44)으로 줄였다. 설명 줄은 화면에서 빼고 스크린리더 라벨에만 남긴다.
 */
export function QaBoardCard() {
  const notice = useActiveNotice();
  // 공지가 바뀌거나 사라지면 상세 열림 상태도 함께 초기화한다.
  return <QaBoardContents key={notice ? `notice:${notice.id}` : 'empty'} notice={notice} />;
}

function QaBoardContents({ notice }: { notice: Notice | null }) {
  const t = useT();
  const [noticeOpen, setNoticeOpen] = useState(false);

  return (
    <>
      <View testID="qa-board" style={styles.row}>
        <QaBoardButton
          link="notice"
          icon="infoCircle"
          title={notice?.title ?? t('Notices', '운영자 공지')}
          caption={notice ? t('Read notice', '공지 읽기') : t('Update notes', '업데이트 내역')}
          marker={notice ? t('Notice', '공지') : undefined}
          onPress={notice ? () => setNoticeOpen(true) : undefined}
        />
        <QaBoardButton
          link="feedback"
          icon="messageSquareText"
          title={t('QA feedback', 'QA 의견 보내기')}
          caption={t('Bugs · improvements', '버그 · 개선사항')}
        />
      </View>
      {notice !== null ? (
        <NoticeSheet notice={notice} visible={noticeOpen} onClose={() => setNoticeOpen(false)} />
      ) : null}
    </>
  );
}

function QaBoardButton({
  link,
  icon,
  title,
  caption,
  marker,
  onPress,
}: {
  link: QaBoardLink;
  icon: LucideIconName;
  title: string;
  /** 화면에는 안 보이고 접근성 라벨로만 읽힌다. */
  caption: string;
  marker?: string;
  onPress?: () => void;
}) {
  return (
    <Pressable
      testID={`qa-board-${link}`}
      accessibilityRole={onPress ? 'button' : 'link'}
      accessibilityLabel={`${marker ? `${marker} — ` : ''}${title} — ${caption}`}
      onPress={onPress ?? (() => void openQaBoardLink(link))}
      style={({ pressed }) => [styles.button, pressed && styles.pressed]}
    >
      <LucideIcon name={icon} size={16} color={redesignColors.lime} />
      {marker ? <Text style={styles.marker}>{marker}</Text> : null}
      {/* 360dp 폭 + 글꼴 크기 1.3 배에서도 줄바꿈 없이 말줄임으로 끝나게 한 줄 고정. */}
      <Text style={styles.title} numberOfLines={1} ellipsizeMode="tail">
        {title}
      </Text>
      <LucideIcon
        name={onPress ? 'chevronRight' : 'externalLink'}
        size={12}
        color={redesignColors.onDarkMuted}
      />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  // 위는 헤더 아래 여백(14)에 그대로 붙이고, 아래는 필터 탭 윗여백(4)과 합쳐 16 이 되게 한다.
  row: {
    flexDirection: 'row',
    gap: 8,
    marginHorizontal: 20,
    marginBottom: 12,
  },
  // 높이 = lineHeight 18 + 위아래 13 = 44 — 칩 자체가 최소 터치 타깃(44)이다. hitSlop 은 안
  // 먹는다(위는 목록 밖 헤더, 아래는 부모 row 경계에서 잘린다). 모서리는 아래 배너들과 같은 sm(12).
  button: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 13,
    borderRadius: redesignRadius.sm,
    backgroundColor: redesignColors.surface,
  },
  pressed: { opacity: 0.75 },
  marker: {
    overflow: 'hidden',
    borderRadius: 4,
    paddingHorizontal: 4,
    paddingVertical: 1,
    backgroundColor: redesignColors.lime,
    color: redesignColors.onLimeHeadline,
    fontFamily: fontFamily.semibold,
    fontSize: 10,
    lineHeight: 14,
  },
  // flex 1 = 남는 폭을 다 쓰되 모자라면 줄어든다 — 바깥 링크 아이콘은 항상 오른쪽 끝에 남는다.
  title: {
    flex: 1,
    flexShrink: 1,
    fontFamily: fontFamily.semibold,
    fontSize: 13,
    lineHeight: 18,
    color: redesignColors.onDarkPrimary,
  },
});
