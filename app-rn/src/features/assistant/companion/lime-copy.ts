import { translate } from '@/features/i18n/language-store';
import { endsWithRieul, hasBatchim } from '@/features/schedule/schedule-model';

import type { Suggestion } from '../suggestion';

/**
 * 라임이 말 · 카드 문구 — 템플릿으로 만든다(모델이 글을 쓰지 않는다). 값은 실행기가 검증 · 풀이한 것뿐이다.
 * 조사는 받침으로 고른다. 영어는 `translate(en, ko)`.
 */

const WEEKDAYS_KO = ['일', '월', '화', '수', '목', '금', '토'];
const WEEKDAYS_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS_EN = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

/** ‘이/가’ · ‘을/를’ · ‘과/와’ · ‘이랑/랑’ · ‘으로/로’. */
export function josa(
  word: string,
  pair: '이/가' | '을/를' | '과/와' | '이랑/랑' | '으로/로',
): string {
  const [withB, without] = pair.split('/');
  if (pair === '으로/로')
    return `${word}${hasBatchim(word) && !endsWithRieul(word) ? '으로' : '로'}`;
  return `${word}${hasBatchim(word) ? withB : without}`;
}

/** “12월 5일 (토)” · “Sat, Dec 5”. */
export function dayText(epochMs: number): string {
  const d = new Date(epochMs);
  return translate(
    `${WEEKDAYS_EN[d.getDay()]}, ${MONTHS_EN[d.getMonth()]} ${d.getDate()}`,
    `${d.getMonth() + 1}월 ${d.getDate()}일 (${WEEKDAYS_KO[d.getDay()]})`,
  );
}

/** “저녁 6시” · “오후 3시 30분” · “6 PM” · “3:30 PM”. 한국어는 때를 말로(새벽 · 오전 · 오후 · 저녁 · 밤). */
export function timeText(epochMs: number): string {
  const d = new Date(epochMs);
  const h = d.getHours();
  const m = d.getMinutes();
  const h12 = h % 12 === 0 ? 12 : h % 12;
  const part = h < 6 ? '새벽' : h < 12 ? '오전' : h < 18 ? '오후' : h < 22 ? '저녁' : '밤';
  return translate(
    `${h12}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'AM' : 'PM'}`,
    `${part} ${h12}시${m ? ` ${m}분` : ''}`,
  );
}

export function whenText(s: Pick<Suggestion, 'startAt' | 'missing'>): string | null {
  if (s.startAt == null) return null;
  return translate(
    `${dayText(s.startAt)} at ${timeText(s.startAt)}`,
    `${dayText(s.startAt)} ${timeText(s.startAt)}`,
  );
}

/** 라임이 말풍선 한 줄. `roomTitle` 은 방 이름(겹침 문구의 ‘엄마랑 약속’). */
export function sayText(s: Suggestion, roomTitle: string | null): string {
  const when = whenText(s);
  switch (s.kind) {
    case 'calendar':
      return when
        ? translate(
            `A plan! ${when} — add it to your calendar?`,
            `약속 잡혔네요! ${when}, 캘린더에 넣어 둘까요?`,
          )
        : translate(
            'A plan! Want to add it to your calendar?',
            '약속 잡혔네요! 캘린더에 넣어 둘까요?',
          );
    case 'conflict': {
      const other = s.conflicts?.[0]?.title ?? translate('another plan', '다른 일정');
      const who = roomTitle ? josa(roomTitle, '이랑/랑') : null;
      return translate(
        `Oops, you already have “${other}” then! Add this one too?`,
        `앗, 그 시간엔 ‘${other}’${hasBatchim(other) ? '이' : '가'} 있어요! ${who ? `${who} 약속도` : '이 약속도'} 넣어 둘까요?`,
      );
    }
    case 'duplicate':
      return when
        ? translate(`${when} is already on your calendar!`, `${when} 약속이 이미 잡혀 있어요!`)
        : translate('This plan is already on your calendar!', '이 약속은 이미 잡혀 있어요!');
    case 'reschedule':
      return when
        ? translate(
            `The plan moved to ${when}. Update your calendar too?`,
            `약속이 ${josa(when, '으로/로')} 바뀌었네요. 캘린더도 바꿀까요?`,
          )
        : translate(
            'The plan changed. Update your calendar too?',
            '약속이 바뀌었네요. 캘린더도 바꿀까요?',
          );
    case 'travel': {
      const dst = s.destination ?? '';
      if (s.origin) {
        return translate(
          `Want me to check how long a self-driving bus takes from ${s.origin} to ${dst}?`,
          `${s.origin}에서 ${dst}까지 자율주행 버스로 얼마나 걸리는지 알아볼까요?`,
        );
      }
      return translate(
        `Want me to check how long a self-driving bus takes to ${dst}?`,
        `${dst}까지 자율주행 버스로 얼마나 걸리는지 알아볼까요?`,
      );
    }
  }
}

/** 카드 본문 첫 줄. */
export function cardText(s: Suggestion, title: string): string {
  const when = whenText(s);
  switch (s.kind) {
    case 'calendar':
    case 'conflict':
      return when
        ? translate(
            `“${title}” is set for ${when}. Add it to your calendar?`,
            `${josa(title, '이/가')} 잡혔어요. ${when}, 캘린더에 넣어 둘까요?`,
          )
        : translate(
            `“${title}” is set. Pick a time and add it?`,
            `${josa(title, '이/가')} 잡혔어요. 시간을 정해서 넣어 둘까요?`,
          );
    case 'reschedule':
      return when
        ? translate(
            `Move “${title}” to ${when}?`,
            `${josa(title, '을/를')} ${josa(when, '으로/로')} 옮길까요?`,
          )
        : translate(`Update “${title}”?`, `${josa(title, '을/를')} 고칠까요?`);
    case 'travel':
      return sayText(s, null);
    case 'duplicate':
      return sayText(s, null);
  }
}

/** 저장 뒤 토스트. 약속 전 알림을 잡았으면 그날 다시 알린다고 말한다. */
export function savedText(startAt: number, leadSet: boolean): string {
  const d = new Date(startAt);
  return leadSet
    ? translate(
        `✓ I'll remind you again on ${MONTHS_EN[d.getMonth()]} ${d.getDate()}!`,
        `✓ ${d.getMonth() + 1}월 ${d.getDate()}일에 다시 한 번 더 알려드릴게요!`,
      )
    : translate('✓ Added to your calendar!', '✓ 캘린더에 넣었어요!');
}

/** 보내기 전 — 입력 중인 약속이 내 일정과 겹친다. */
export function typingClashText(title: string): string {
  return translate(
    `You already have “${title}” then!`,
    `그 시간엔 ‘${title}’${hasBatchim(title) ? '이' : '가'} 있어요!`,
  );
}

export const BUS_NOT_READY = (): string =>
  translate('The bus connection is coming soon!', '버스 연결은 준비 중이에요!');

/** 제보를 보낸 뒤 토스트. */
export const REPORT_SENT = (): string =>
  translate('Report sent. Thank you!', '제보를 보냈어요. 고마워요!');

/**
 * 라임이의 새 모델 제안 · 답한 뒤 말. `usingOld` — 형식이 같은 옛 모델을 받아 두어 새 모델을 받는 동안에도 그 모델로
 * 판정한다(아니면 받기 전에는 규칙으로).
 */
export const MODEL_OFFER = (usingOld = false): string =>
  usingOld
    ? translate(
        "There's a new AI model. Download it? Lime keeps using the current model meanwhile.",
        '새 AI 모델이 나왔어요. 받을까요? 받는 동안에는 지금 모델로 챙겨요.',
      )
    : translate(
        'Want the new AI model? Until then Lime uses simple rules.',
        '새 AI 모델을 받을까요? 받기 전에는 간단한 규칙으로 챙겨요.',
      );
/** 제안의 크기 안내 — 카드는 알약으로 보이고, 화면 읽기 안내에는 문장으로 붙인다. */
export const MODEL_OFFER_SIZE = (bytes: number): string => {
  const gb = (bytes / 1e9).toFixed(1);
  return translate(`About ${gb} GB, Wi-Fi recommended.`, `약 ${gb}GB, 와이파이 권장.`);
};
export const MODEL_OFFER_DOWNLOADING = (): string =>
  translate(
    'Downloading the model. You can check progress in Settings.',
    '모델을 받고 있어요. 진행 상황은 설정에서 볼 수 있어요.',
  );
/** [나중에] 뒤 — 이 모델로는 다시 묻지 않으니 받는 곳(설정 > 라임이 (AI) > AI 모델)을 알려 준다. */
export const MODEL_OFFER_LATER = (): string =>
  translate(
    'You can download it anytime in Settings > Lime (AI) > AI model.',
    '설정 > 라임이 (AI) > AI 모델에서 언제든 받을 수 있어요.',
  );
export const MODEL_OFFER_FAILED = (): string =>
  translate(
    "Couldn't download the model. You can try again in Settings.",
    '모델을 받지 못했어요. 설정에서 다시 받을 수 있어요.',
  );

/** 버튼 [주, 보조]. */
export function cardButtons(kind: Suggestion['kind']): [string, string] {
  switch (kind) {
    case 'calendar':
      return [translate('Add', '넣기'), translate('Cancel', '취소')];
    case 'conflict':
      return [translate('Add anyway', '그래도 넣기'), translate("Don't add", '안 넣기')];
    case 'reschedule':
      return [translate('Update', '바꾸기'), translate('Keep', '그대로 두기')];
    case 'travel':
      return [translate('Check', '알아보기'), translate('Later', '나중에')];
    case 'duplicate':
      return [translate('OK', '확인'), translate('Close', '닫기')];
  }
}
