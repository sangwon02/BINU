import type { TranslateLang } from '../../../modules/binu-translate';

import { findLinks } from '@/features/chats/link-util';

const HANGUL_SYLLABLE = /[가-힣]/g;
const KANA = /[぀-ヿ]/g;
const HAN = /[㐀-䶿一-鿿]/g;
const ARABIC_LETTER = /[ؠ-يٮ-ۓݐ-ݿ]/g;
const LATIN_LETTER = /[A-Za-z]/g;
const MENTION = /@[\w.-]+/g;

/**
 * 이 글이 어느 언어인지 — 번역할지 · 어느 쪽에서 옮길지 고르는 데만 쓴다.
 *
 * 다루는 언어(한 · 영 · 일 · 중 · 아랍)는 글자 체계가 서로 달라서 언어 감지 모델 대신 글자를 센다(결과가 늘 같고,
 * 짧은 글에서 모델보다 덜 틀린다).
 * - 링크 · @멘션은 빼고 센다 — 영어 글자로 세면 다른 언어 글이 영어로 잡힌다.
 * - 한글 · 가나 · 한자는 한 글자가 영어 글자 두셋만큼 뜻을 실으므로 두 배로 센다("ok 알겠어" → 한국어).
 * - 가나가 하나라도 있으면 한자도 일본어로 센다(일본어 글은 한자 · 가나가 섞인다). 가나 없는 한자만이면 중국어.
 *   그래서 "了解" 처럼 한자만 쓴 짧은 일본어는 중국어로 잡힌다 — 알려진 한계.
 * - 옮길 게 없는 글(이모지만 · "ㅋㅋ" · "k")은 null — 그대로 둔다.
 * - 점수가 같으면 영어를 고른다("I'm at 강남" → 영어).
 */
export function detectLang(text: string): TranslateLang | null {
  let rest = text;
  for (const link of findLinks(text).reverse()) {
    rest = rest.slice(0, link.start) + ' ' + rest.slice(link.end);
  }
  rest = rest.replace(MENTION, ' ');
  const count = (re: RegExp) => rest.match(re)?.length ?? 0;
  const hangul = count(HANGUL_SYLLABLE);
  const kana = count(KANA);
  const han = count(HAN);
  const arabic = count(ARABIC_LETTER);
  const latin = count(LATIN_LETTER);
  const scores: readonly [TranslateLang, number][] = [
    ['en', latin >= 2 ? latin : 0],
    ['ko', hangul * 2],
    ['ja', kana > 0 ? (kana + han) * 2 : 0],
    ['zh', kana > 0 ? 0 : han * 2],
    ['ar', arabic >= 2 ? arabic : 0],
  ];
  let best: TranslateLang | null = null;
  let bestScore = 0;
  for (const [lang, score] of scores) {
    if (score > bestScore) {
      best = lang;
      bestScore = score;
    }
  }
  return best;
}
