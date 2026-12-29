import type { CatPatternId } from './cat/cat-sprite';
import type { EyeId, HairId, OutfitId } from './pixel-art';

/**
 * 선택지의 화면 이름. 저장 값(ASCII id · 번호)과 분리해 두어서 이름을 고쳐도 저장된 캐릭터가
 * 깨지지 않는다. 화면에서는 `t(label.en, label.ko)` 로 쓴다.
 */
export type PixelLabel = { readonly en: string; readonly ko: string };

export const HAIR_GROUP_LABELS = {
  feminine: { en: 'Feminine hair', ko: '여성형 머리' },
  masculine: { en: 'Masculine hair', ko: '남성형 머리' },
  unisex: { en: 'Unisex hair', ko: '공용 머리' },
} as const satisfies Record<string, PixelLabel>;

export const HAIR_LABELS: Record<HairId, PixelLabel> = {
  'long-straight': { en: 'Long straight', ko: '긴 생머리' },
  'long-c-curl': { en: 'Long C-curl', ko: 'C컬 롱' },
  'hush-cut': { en: 'Hush cut', ko: '허쉬컷' },
  bob: { en: 'Bob', ko: '단발' },
  'see-through-bob': { en: 'See-through bangs bob', ko: '시스루뱅 단발' },
  ponytail: { en: 'Ponytail', ko: '포니테일' },
  updo: { en: 'Updo', ko: '올림머리' },
  dandy: { en: 'Dandy cut', ko: '댄디컷' },
  'side-part': { en: 'Side part', ko: '가르마' },
  'leaf-cut': { en: 'Leaf cut', ko: '리프컷' },
  'two-block-up': { en: 'Two-block up', ko: '투블럭 업' },
  'buzz-cut': { en: 'Buzz cut', ko: '버즈컷' },
  perm: { en: 'Perm', ko: '파마머리' },
  shaved: { en: 'Shaved', ko: '빡빡이' },
  afro: { en: 'Afro', ko: '아프로' },
  dreads: { en: 'Dreads', ko: '드레드' },
  'dreads-up': { en: 'Dreads up', ko: '드레드 업' },
  'reggae-braids': { en: 'Reggae braids', ko: '레게 브레이드' },
  cornrows: { en: 'Cornrows', ko: '콘로우' },
  mohawk: { en: 'Mohawk', ko: '모히칸' },
};

export const EYE_LABELS: Record<EyeId, PixelLabel> = {
  soft: { en: 'Soft eyes', ko: '부드러운 눈' },
  sharp: { en: 'Sharp eyes', ko: '또렷한 눈' },
  sleepy: { en: 'Sleepy eyes', ko: '졸린 눈' },
  button: { en: 'Button eyes', ko: '단추 눈' },
  small: { en: 'Small eyes', ko: '작은 눈' },
  big: { en: 'Big eyes', ko: '큰 눈' },
  droopy: { en: 'Droopy eyes', ko: '처진 눈' },
  cat: { en: 'Cat eyes', ko: '고양이 눈' },
  smile: { en: 'Smiling eyes', ko: '웃는 눈' },
  lashes: { en: 'Lashed eyes', ko: '속눈썹 눈' },
};

export const OUTFIT_LABELS: Record<OutfitId, PixelLabel> = {
  'tee-denim': { en: 'Tee + straight denim', ko: '티 + 스트레이트 데님' },
  'hoodie-jogger': { en: 'Oversized hoodie + joggers', ko: '오버핏 후드 + 조거' },
  'stripe-knit-slacks': { en: 'Striped knit + slacks', ko: '스트라이프 니트 + 슬랙스' },
  'tee-overall': { en: 'Tee + denim overalls', ko: '티 + 데님 오버롤' },
  'coach-wide': { en: 'Coach jacket + wide pants', ko: '코치 재킷 + 와이드 팬츠' },
  'blazer-shirt-slacks': { en: 'Blazer + shirt + slacks', ko: '블레이저 + 셔츠 + 슬랙스' },
  'varsity-black-jeans': { en: 'Varsity jacket + black jeans', ko: '바시티 재킷 + 블랙 진' },
  'belted-long-coat': { en: 'Belted long coat', ko: '벨티드 롱코트' },
  'cardigan-shorts': { en: 'Cardigan + shorts', ko: '가디건 + 쇼츠' },
  'track-suit': { en: 'Track suit', ko: '트랙 수트' },
};

/** `BLUSH` 와 같은 순서. */
export const BLUSH_LABELS: readonly PixelLabel[] = [
  { en: 'None', ko: '없음' },
  { en: 'Pink', ko: '핑크' },
  { en: 'Orange', ko: '주황' },
];

// 고양이 (2026-11-15)
export const CAT_PATTERN_LABELS: Record<CatPatternId, PixelLabel> = {
  'tabby-white': { en: 'Tabby & white', ko: '줄무늬 흰 얼굴' },
  tabby: { en: 'Tabby', ko: '줄무늬' },
  tuxedo: { en: 'Tuxedo', ko: '턱시도' },
  solid: { en: 'Solid', ko: '단색' },
};
