/**
 * 말풍선 치수 — 2026-08-31 "채팅 화면" 목업 실측값.
 *
 * 왜 파일로 뽑았나: 살아 있는 스레드 **4종**(일반/비밀 × 1:1/단톡)이 말풍선을 각자
 * 들고 있고, 네 파일의 StyleSheet 에 같은 숫자가 **복붙**돼 있었다(`maxWidth: '78%'`
 * · `paddingHorizontal: 14` · `borderRadius: 10` … 네 벌 모두 글자까지 동일). 한 벌만
 * 고치면 나머지 셋이 조용히 갈라진다 — `composer-metrics.ts` 를 뽑은 것과 같은 이유다.
 *
 * 값은 전부 목업 스크린샷에서 픽셀로 쟀다(스케일 1.6641px/pt · 화면폭 390pt).
 * 눈대중으로 바꾸지 말고, 새 목업이 오면 다시 재서 여기만 고쳐라.
 */

/** 화면 좌우 여백. 아바타 왼쪽 실측 19.2 · 내 말풍선 오른쪽 19.8. */
export const THREAD_PAD_X = 20;

/**
 * 말풍선 모서리 — **보내는 쪽 위 모서리만 직각**이고 나머지 셋은 둥글다.
 *
 * 실측: 상대 말풍선은 top-left 가 첫 행부터 각져 있고(x 오프셋 0), 나머지 세 귀는
 * 9~10px(≈6pt)에 걸쳐 휜다. 내 말풍선은 top-right 가 각지고 나머지가 휜다. 이 규칙은
 * 묶음의 첫 버블뿐 아니라 **모든 버블**에 적용된다(2·3번째 버블도 같게 찍혀 있다).
 *
 * ⚠️ 예전 코드는 네 귀를 전부 10 으로 두고 "목업 실측: 네 귀가 같다(꼬리 모서리 없음)"
 * 라고 적어 두었다 — 그건 **이전 목업** 기준이고, 2026-08-31 목업은 꼬리 모서리를
 * 되살렸다. 네 귀를 다시 같게 만들지 마라.
 *
 * 2026-11-02 디자인 시스템 chat_bubble(Figma 2087:3378)에 맞춰 6 → 8. 꼬리 귀 직각은 그대로.
 */
export const BUBBLE_RADIUS = 8;
export const BUBBLE_TAIL_RADIUS = 0;

/**
 * 말풍선 안쪽 여백. 실측 좌우 15.5 · 위아래 9(한 줄 높이 38.4 = 9 + 20 + 9).
 * 2026-11-09 사용자 요청("말풍선들 크기를 조금씩 키우자")으로 15 · 9 → 16 · 10 — 한 줄 높이 42 = 10 + 22 + 10.
 */
export const BUBBLE_PAD_X = 16;
export const BUBBLE_PAD_Y = 10;

/**
 * 본문 글자. 목업 한 줄 말풍선 높이(38.4)는 15 · 줄높이 20 이었다.
 * 2026-11-09 같은 요청으로 16 · 22 — Figma Body R 16 · 140%(22.4 를 정수로 내림, 입력창과 같다).
 */
export const BUBBLE_FONT_SIZE = 16;
export const BUBBLE_LINE_HEIGHT = 22;

/**
 * 같은 사람이 이어 보낸 말풍선 사이(실측 10.8) · 발신자가 바뀔 때(실측 24~26).
 *
 * 행마다 `marginVertical: BUBBLE_GAP / 2` 를 주고, 묶음의 **첫 행**에만
 * `marginTop` 을 {@link BUBBLE_GROUP_GAP} 로 올린다.
 */
export const BUBBLE_GAP = 10;
export const BUBBLE_GROUP_GAP = 24;

/** 상대 아바타 한 변(실측 36.1) 과 말풍선까지의 간격(실측 10.8). */
export const BUBBLE_AVATAR = 36;
export const BUBBLE_AVATAR_GAP = 11;

/**
 * 말풍선과 시각 사이(실측 10.2) · 시각 글자 크기(실측 캡높이 6.6 → ≈11).
 *
 * 목업의 시각은 **묶음의 마지막 말풍선 옆에만** 붙는다 — 상대는 오른쪽, 나는 왼쪽.
 */
export const BUBBLE_META_GAP = 10;
export const BUBBLE_META_FONT_SIZE = 11;

/**
 * 보낸이 이름 — 말풍선 **위 바깥**에, 말풍선과 같은 왼쪽 정렬(실측 둘 다 66.1pt).
 *
 * ⚠️ 예전에는 이름이 말풍선 **안** 첫 줄이었고 `showSenderName: !mine` 이라
 * **상대 말풍선마다** 반복해서 찍혔다(`normal-chat-model.ts`). 목업은 묶음당 한 번,
 * 아바타 오른쪽 위다. 색도 회색이 아니라 거의 흰색이다(실측 #E8E9EB).
 */
export const BUBBLE_SENDER_FONT_SIZE = 15;
export const BUBBLE_SENDER_GAP = 7;

/**
 * 말풍선 최대 폭 — 화면폭에서 **양옆에 서는 것들을 뺀** 나머지다.
 *
 * 예전엔 `'78%'` 였는데, 시각을 말풍선 바깥으로 빼면서 상대 행이
 * `아바타(36) + 간격(11) + 말풍선 + 간격(10) + 시각(≈37)` 이 되어 78% 는 넘친다.
 * 퍼센트 대신 행에서 `flexShrink: 1` 로 줄이고 이 값으로만 상한을 건다.
 *
 * 2026-11-09 사용자 요청으로 0.66 → 0.78(답장 말풍선과 같은 폭) — 긴 글이 너무 일찍 접혔다. 상대 행은
 * 아바타 · 시각 몫이 있어 이 상한까지 못 가고 행 안에서 `flexShrink` 로 줄어든다.
 */
export const BUBBLE_MAX_WIDTH_RATIO = 0.78;

/**
 * 묶음 그리드 · 큰 영상 타일 상한의 기준 비율 — 2026-11-09 사용자 요청("사진도 조금씩 더 키워줘")으로
 * 0.66 → 0.72. 글 말풍선 상한(0.78)보다 작으므로 말풍선 밖으로 넘칠 일은 없다.
 */
const MEDIA_MAX_WIDTH_RATIO = 0.72;
/** 사진 · 영상 상한에서 빼는 좌우 여백 — 말풍선 여백을 16 으로 키운 11-09 에도 예전 15 그대로(사진 크기 유지). */
const MEDIA_PAD_X = 15;

/** 고정 폭 미디어가 반응형 말풍선의 좌우 패딩 밖으로 넘치지 않게 하는 상한. */
export function maxBubbleMediaWidth(viewportWidth: number): number {
  const rowWidth = viewportWidth - THREAD_PAD_X * 2;
  return Math.max(1, Math.floor(rowWidth * MEDIA_MAX_WIDTH_RATIO) - MEDIA_PAD_X * 2);
}

/** 시각 칸 폭(대략) — "오후 12:30" 이 11pt 로 37 남짓이다. */
const SINGLE_MEDIA_META_WIDTH = 37;

/**
 * 사진 · 영상 **한 장** 상한 — 원본에 가깝게 크게(2026-11-09 사용자 요청). 말풍선 열 상한까지 쓰되, 상대
 * 행은 아바타 · 시각 몫을 빼고도 들어가야 한다 — 미디어는 폭이 고정이라 열이 줄어도 같이 줄지 않는다.
 * 393pt 화면에서 259(예전 203).
 */
export function maxSingleMediaWidth(viewportWidth: number): number {
  const rowWidth = Math.max(0, viewportWidth - THREAD_PAD_X * 2);
  const besideTheirs =
    BUBBLE_AVATAR + BUBBLE_AVATAR_GAP + BUBBLE_META_GAP + SINGLE_MEDIA_META_WIDTH;
  return Math.max(
    1,
    Math.floor(Math.min(rowWidth * BUBBLE_MAX_WIDTH_RATIO, rowWidth - besideTheirs)),
  );
}

/**
 * 답장 말풍선 폭 — 2026-10-22 목업 실측 272pt / 행 350pt ≈ 78%.
 *
 * 인용("Reply to {이름}" + 원문)이 붙은 말풍선은 본문 길이와 상관없이 **이 폭으로 고정**한다.
 * 일반 말풍선 상한({@link BUBBLE_MAX_WIDTH_RATIO})으로는 원문 한 줄이 두 줄로 접혀 목업보다
 * 좁고 길어진다. 상대 행은 아바타·시각 몫이 있어 열의 `flexShrink` 로 줄어든다.
 */
export const REPLY_BUBBLE_WIDTH_RATIO = 0.78;

/**
 * 상대 말풍선의 왼쪽 끝이 화면 왼쪽에서 떨어진 거리 — 행 여백 + 아바타(빈 자리 포함) + 간격.
 * 상대 말풍선 열은 [이름] 아래 [말풍선][시각] 줄 안에 있어 `onLayout` 의 x 가 그 줄 기준(0)이다.
 * 끌어오기(`PullColumn`)가 화면 밖 바로 그 자리에서 출발하려면 이만큼 더해야 한다.
 */
export const THEIR_BUBBLE_INSET = THREAD_PAD_X + BUBBLE_AVATAR + BUBBLE_AVATAR_GAP;

/**
 * 말풍선 열의 폭 상한(pt) — 행 안쪽 폭(화면 폭 - 좌우 여백) × 비율. 답장이면 그 폭으로 고정한다.
 *
 * 예전엔 열에 `'66%'` · `'78%'` 를 바로 줬다. 퍼센트는 **부모** 폭 기준인데, 상대 말풍선은
 * 이제 [이름] 아래 [말풍선][시각] 줄로 한 겹 더 감싸여(`TheirBubbleStack` · 2026-10-23) 부모가
 * 내용 폭 상자다 — 그러면 퍼센트가 엉뚱한 기준으로 풀린다(Yoga 실측: 긴 글 231 → 187 · 152,
 * 짧은 답장 273 → 213). 그래서 행 폭에서 직접 계산해 **예전과 같은 값**을 준다.
 */
export function bubbleColumnMaxWidth(viewportWidth: number, replyFixed: boolean): number {
  const rowWidth = Math.max(0, viewportWidth - THREAD_PAD_X * 2);
  return rowWidth * (replyFixed ? REPLY_BUBBLE_WIDTH_RATIO : BUBBLE_MAX_WIDTH_RATIO);
}

/** 말풍선 열에 `bubbleColumn` 위로 얹는 폭. */
export interface BubbleColumnWidthStyle {
  width?: number;
  maxWidth: number;
  alignItems?: 'stretch';
}

/** 말풍선 열에 `bubbleColumn` 위로 얹는 폭 — 스레드 4종이 같이 쓴다. */
export function bubbleColumnWidthStyle(
  viewportWidth: number,
  replyFixed: boolean,
): BubbleColumnWidthStyle {
  const maxWidth = bubbleColumnMaxWidth(viewportWidth, replyFixed);
  // 기본 열은 내용 폭(flex-start)이라, 답장은 말풍선이 고정 폭을 채우도록 stretch 로 되돌린다.
  return replyFixed ? { width: maxWidth, maxWidth, alignItems: 'stretch' } : { maxWidth };
}
