import { StyleSheet, Text } from 'react-native';

import { matchRange } from '@/lib/text-match';
import { redesignColors } from '@/theme/redesign';

/**
 * 일치 조각만 라임으로 칠한 글자 — 스펙 "검색어와 일치하는 텍스트 Highlight 처리".
 *
 * ⚠️ **감싸는 `<Text>` 안에서 쓴다.** 반환값이 조각들의 fragment 라서 색만 갈리고
 * 크기·굵기·baseline 은 바깥에서 그대로 물려받는다. 조각을 형제 Text 로 늘어놓으면
 * `numberOfLines`/`flexShrink` 가 조각마다 따로 계산돼 말줄임 규칙이 깨진다.
 *
 * 친구 검색(이름·핸들)과 채팅 검색(방 제목·메시지)이 같이 쓴다.
 */
export function HighlightedText({ text, query }: { text: string; query?: string | null }) {
  const range = query ? matchRange(text, query) : null;
  if (!range) return text;
  return (
    <>
      {text.slice(0, range.start)}
      <Text style={styles.match}>{text.slice(range.start, range.end)}</Text>
      {text.slice(range.end)}
    </>
  );
}

const styles = StyleSheet.create({
  // **색만** 준다 — 크기·굵기를 여기서 건드리면 같은 줄 안에서 글자가 들쭉날쭉해지고,
  // 굵기가 다른 두 자리(이름 bold / 미리보기 regular)에서 같이 쓸 수 없다.
  match: { color: redesignColors.lime },
});
