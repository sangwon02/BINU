/**
 * 픽셀 캐릭터 그림 데이터와 합성 — 팀 시안(BINU 픽셀 캐릭터 v6)의 코드를 그대로 옮긴 것.
 *
 * 그림이 곧 데이터라 줄 하나만 달라져도 캐릭터가 달라진다. 시안과 칸 단위로 같은지
 * `__tests__/pixel-art.test.ts` 의 골든 해시가 지킨다. 저장되는 id 는 ASCII 고, 화면 이름은
 * `pixel-labels.ts` 에 따로 둔다(한글 이름이 저장 값이 되면 이름을 고칠 수 없다).
 */

export type Cell = string | null;
export type PixelGrid = Cell[][];

type Layer = readonly [y0: number, rows: readonly string[]];
type HairStyle = { readonly back: Layer; readonly front: Layer };
type Row = readonly [y: number, row: string];
type EyeStyle = {
  readonly iris: boolean;
  readonly brow: Row;
  readonly open: readonly Row[];
  readonly closed: string;
};
type BodyPainter = ReturnType<typeof body>;
type Outfit = (P: BodyPainter, m: string, sk: string) => void;
type Rope = readonly [x: number, end: number, phase?: number, width?: number];

const W = 24,
  H = 49,
  TOP = 4; // y=0이 머리 윗선. 위로 4칸은 올림머리 여유분.
const INK = '#1d1722';

export { W as GRID_WIDTH, H as GRID_HEIGHT, TOP as GRID_TOP };

export function mix(
  a: string,
  b: string,
  t: number,
  round: (v: number) => number = Math.round,
): string {
  const p = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const [x, y] = [p(a), p(b)];
  return (
    '#' +
    x
      .map((v, i) =>
        round(v + (y[i] - v) * t)
          .toString(16)
          .padStart(2, '0'),
      )
      .join('')
  );
}
const mirror = (r: string) =>
  r.length >= W ? r : r.padEnd(12, '.') + [...r.padEnd(12, '.')].reverse().join('');
const rep = (r: string, n: number): string[] => Array<string>(n).fill(r);

// ── 머리 ─ [시작 y, 줄들]
// h 기본 · H 그림자(결) · j 밝은 결 · g 윤기(천사링). 12칸은 좌우 대칭, 24칸은 그대로.
// lr(왼쪽, 오른쪽): 좌우가 다른 줄. 오른쪽도 왼쪽과 같은 방향(바깥→가운데)으로 적는다.
const lr = (l: string, r: string) => l.padEnd(12, '.') + [...r.padEnd(12, '.')].reverse().join('');
const tailP = (x: number, p: string) => '.'.repeat(x) + p + '.'.repeat(W - x - p.length);

// 정수리: 윗줄에 짧은 윤기 띠, 결 1~2픽셀
const RING = ['.........hhh', '.......hhhhh', '......hgjjhh'];
const CROWN = [...RING, '.....hhhHhhh', '.....hhHhhhh']; // 남성형·풀뱅용(가르마 없음)
const CROWN_F = [...RING, '.....hhhHhh.', '.....hhHhh..']; // 여성형: 가운데 가르마 + 이마 살짝
const SIDE_F = '.....hhh....'; // 옆으로 넘긴 앞머리 끝

// ── 공용 머리 ── u: 짧게 민 부분(머리색과 피부색의 중간)
// 2칸 굵기 로프(드레드)·1칸 굵기 땋은 머리를 줄 단위로 생성
const ropes = (
  n: number,
  list: readonly Rope[],
  pat: readonly string[] = ['hH', 'jH', 'hH', 'Hj'],
) =>
  Array.from({ length: n }, (_, i) => {
    const r = Array(12).fill('.');
    list.forEach(([x, end, ph = 0, w = 2]) => {
      if (i < end) {
        const p = pat[(i + ph) % pat.length];
        for (let k = 0; k < w; k++) r[x + k] = p[k];
      } else if (i === end && w === 1) r[x] = 'g';
    });
    return r.join('');
  });

// prettier-ignore
export const HAIR = {
  feminine: {
    // 귀 넘김 레이어드 롱: 왼쪽은 귀 뒤로 넘기고, 오른쪽은 얼굴선을 따라 내림. 가슴 위에서 끝.
    'long-straight': { back:[5,rep('.....HHHHHHH',8)], front:[0,[...CROWN_F, SIDE_F,
      lr('....h','.....hh'), lr('....h','.....hH'),
      lr('....hh','.....hH'), lr('....hH','.....hH'), lr('....hH','.....hH'), lr('....hH','.....hH'),
      '....hhH.....','....hjH.....','.....hhH....','.....hjH....','.....hhH....','.....hhH....',
      '......hH....','......hH....','......hh....','......h.....','......h.....']] },
    // C컬 롱: 턱까지는 생머리, 아래에서만 안으로 말리는 컬
    'long-c-curl': { back:[5,rep('.....HHHHHHH',8)], front:[0,[...CROWN_F, SIDE_F,
      '.....hh.....', ...rep('.....hH.....',5),
      '....hhH.....','....hjH.....','.....hhH....','.....hhH....','.....hjH....',
      '....hjH.....','....gjh.....','.....jhH....','......hh....','.......h....']] },
    // 허쉬컷(과하지 않게): 광대 옆에 레이어 볼륨, 끝은 가늘게 흩어짐
    'hush-cut': { back:[5,rep('.....HHHHHHH',7)], front:[0,[...CROWN_F, SIDE_F,
      '.....hh.....','.....hH.....','....hhH.....','....jH......','...hhH......','....hH......',
      '....hhH.....','.....hjH....','.....hhH....','......hH....','......h.....']] },
    // C컬 단발: 끝이 턱 아래에서 안으로
    'bob': { back:[5,rep('.....HHHHHHH',7)], front:[0,[...CROWN_F, SIDE_F,
      '.....hh.....', ...rep('.....hH.....',4), '.....hjH....','.....hhhH...','......hhh...']] },
    // 시스루뱅 단발: 앞머리 사이로 이마가 비침
    'see-through-bob': { back:[5,rep('.....HHHHHHH',7)], front:[0,[...RING,'.....hhhHhhh','.....hhHhhhH','.....hh.h..h',
      '.....hh.....', ...rep('.....hH.....',4), '.....hjH....','.....hhhH...','......hhh...']] },
    'ponytail': { back:[2,[tailP(18,'hhh'),tailP(19,'hjh'),tailP(20,'hjh'),tailP(20,'hgh'),...rep(tailP(20,'hjH'),5),tailP(20,'hhH'),tailP(20,'hH'),tailP(20,'hH'),tailP(21,'h')]],
      front:[0,[...CROWN_F,'......hhh...','......hH....','......h.....']] },
    'updo': { back:[0,[]], front:[-3,['..........hh','.........gjh','.........hhH',...CROWN_F,'......hhh...','......hH....','......h.....']] },
  },
  masculine: {
    // 댄디컷: 앞머리 끝을 갈라 결이 보이게
    'dandy': { back:[5,rep('......HHHHHH',3)], front:[0,[...CROWN,'......hhh.h.','......hH....','......h.....']] },
    // 가르마: 왼쪽 가르마, 오른쪽으로 넘긴 결
    'side-part': { back:[5,rep('......HHHHHH',3)], front:[0,[
      '.........hhhhhh.........','.......hhhhhhhhhh.......','......hhgjjhhhhhhh......','......hhhhhhhHhhhh......',
      '......hhjjhhhhHhhh......','......hh..hhhhhhhh......','......hH.......hhh......','......h..........h......']] },
    // 리프컷: 옆머리 끝이 바깥으로 살짝 뻗음
    'leaf-cut': { back:[5,rep('.....HHHHHHH',5)], front:[0,[...CROWN,'.....hhhh.h.','.....hhH....','.....hH.....','.....hH.....','....hhH.....','....h.......']] },
    // 투블럭 업: 위로 세운 결 + 짧게 민 옆머리
    'two-block-up': { back:[0,[]], front:[-1,['.........h.h','.......hhhhh','......hgjhhh','......hhHhHh','......hhhhhh','......HHhh..','......HH....','......H.....']] },
    'buzz-cut': { back:[0,[]], front:[1,['.........HHH','.......HHjHH','......HHHHHH','......HHHH..','......H.....','......H.....']] },
    // 파마머리: 잔컬 결 + 이마로 떨어지는 C컬 앞머리
    'perm': { back:[5,rep('......HHHHHH',3)], front:[-1,['.........hhh','.......hjhhh','......hhhHjh','.....hjhhhhh','.....hhhjhHh','.....hhjhHhh','.....hhhH.h.','.....hH.....','.....hj.....','......h.....']] },
    'shaved': { back:[0,[]], front:[0,[]] },
  },
  unisex: {
    'afro': { back:[0,[]], front:[-3,['.......hhhhh','.....hhhjhhh','...hhhjhhhHh','..hhHhhhhjhh','.hhjhhhHhhhh','.hhhhhjhhhhh','.hHhjhhhhHhh','.hhjhhh.....','.hhhhH......','.hhhh.......','..hhH.......','..hh........','...h........']] },
    'dreads': { back:[5,rep('.....HHHHHHH',8)], front:[0,['.........hhh','.......hhjhh','......hgjhhh','.....hHhhHhh','....hhhhHh..',
      ...ropes(17,[[2,17,0],[5,13,2],[8,1,1]],['hH','jH','hH','Hj'])]] },
    'dreads-up': { back:[-4,[tailP(14,'hH'),tailP(15,'hH')]], front:[-4,['.........hjh','........hHjh','........jhHh','.........hh.',
      '.........hhh','.......hHhHh','......hHhHhh','.....hhHhHhh','.....HhHhh..','.....hh.....','.....hH.....','.....H......']] },
    'reggae-braids': { back:[5,rep('.....HHHHHHH',8)], front:[0,['.........hHh','.......hHhHh','......hHhHhH','.....HhHhHhH','.....hHhHh..','...hhhh.....',
      ...ropes(18,[[1,18,0,1],[3,17,2,1],[5,14,1,1]],['h','j','h','H'])]] },
    'cornrows': { back:[0,[]], front:[0,['.........hHh','.......HhHhH','......hHhHhH','......HhHhHh','......hHhH..','......Hh....','......h.....']] },
    'mohawk': { back:[0,[]], front:[-4,['..........hh','.........hjh','.........hhh','.........hgh','........uhhh','.......uuhjh','......uuuhhh','......uuuhHh','......u..hhh','......u.....']] },
  },
} satisfies Record<string, Record<string, HairStyle>>;
export const ALL_HAIR = { ...HAIR.feminine, ...HAIR.masculine, ...HAIR.unisex };

// ── 얼굴 ─ 머리 높이 11칸(2~12), 폭 12칸. 볼을 살린 둥근 턱
const HEAD: readonly Row[] = [
  [2, '........ssss'],
  [3, '.......sssss'],
  [4, '......ssssss'],
  [5, '......ssssss'],
  [6, '.....Sssssss'],
  [7, '.....Sssssss'],
  [8, '......ssssss'],
  [9, '......ssssss'],
  [10, '......ssssss'],
  [11, '.......sssss'],
  [12, '.........sss'],
  [13, '..........SS'],
];
// prettier-ignore
export const EYES = {
  'soft': { iris:true, brow:[5,'.........BB.'], open:[[7,'........lll.'],[8,'........Wee.'],[9,'.........ii.']], closed:'........lll.' },
  'sharp': { iris:true, brow:[5,'........BBB.'], open:[[7,'.......llll.'],[8,'........Wee.'],[9,'.........ii.']], closed:'.......llll.' },
  'sleepy': { iris:true, brow:[5,'.........BB.'], open:[[7,'........ddd.'],[8,'.......llll.'],[9,'........Wii.']], closed:'.......llll.' },
  'button': { iris:false, brow:[5,'.........BB.'], open:[[8,'.........kk.'],[9,'.........kk.']], closed:'.........kk.' },
  'small': { iris:false, brow:[6,'.........BB.'], open:[[8,'.........k..'],[9,'.........k..']], closed:'........kk..' },
  // 아래 다섯은 시안 이후 추가분이다. 기존 다섯의 순서가 바뀌지 않게 뒤에만 붙인다.
  'big': { iris:true, brow:[5,'........BBB.'], open:[[7,'.......llll.'],[8,'.......Weee.'],[9,'........iii.']], closed:'.......llll.' },
  'droopy': { iris:true, brow:[5,'........BB..'], open:[[7,'........lll.'],[8,'.......lWee.'],[9,'.........ii.']], closed:'.......llll.' },
  'cat': { iris:true, brow:[5,'.........BB.'], open:[[7,'.......l....'],[8,'........lll.'],[9,'........Wee.']], closed:'.......llll.' },
  'smile': { iris:false, brow:[5,'........BB..'], open:[[8,'........kk..'],[9,'.......k..k.']], closed:'.......kkkk.' },
  // 바깥 눈꼬리를 한 칸 더 빼야 속눈썹으로 읽힌다. 감은 줄은 얼굴 끝에 닿아 그대로 둔다.
  'lashes': { iris:true, brow:[5,'.........BB.'], open:[[7,'......lllll.'],[8,'.......lWee.'],[9,'.........ii.']], closed:'.......llll.' },
} satisfies Record<string, EyeStyle>;
export const IRISC: readonly string[] = [
  '#4a3338',
  '#7a4a2c',
  '#17171c',
  '#3f73c4',
  '#3f8f6a',
  '#7d8791',
  '#7a5fc0',
  '#c98a2b',
];

// ── 옷 ─ 남녀 공용. m은 사용자가 고른 메인 색
// 약 3.3등신: 머리 13칸, 전체 43칸 (어깨 14 · 허리 25 · 다리 27~40 · 신발 41~42). 다리는 처음 시안 18칸의 78%
const body = (G: PixelGrid, skin: string) => {
  const put = (x: number, y: number, c: string) => {
    if (x >= 0 && x < W && y >= 0 && y < H) {
      G[y][x] = c;
      G[y][23 - x] = c;
    }
  };
  const fill = (x0: number, x1: number, y0: number, y1: number, c: string) => {
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) put(x, y, c);
  };
  const armX = (y: number) => (y === 15 ? [5, 5] : [4, 5]);
  const P = {
    put,
    fill,
    base() {
      for (let y = 15; y <= 28; y++) {
        const [a, b] = armX(y);
        fill(a, b, y, y, skin);
      }
      fill(4, 5, 29, 30, skin);
      put(5, 31, skin);
      fill(7, 10, 27, 40, skin);
    },
    sleeve(c: string, to = 28) {
      for (let y = 15; y <= to; y++) {
        const [a, b] = armX(y);
        fill(a, b, y, y, c);
      }
    },
    top(c: string, to = 25, boxy = false) {
      fill(6, 11, 14, 17, c);
      fill(boxy ? 6 : 7, 11, 18, to, c);
    },
    pants(c: string, type: 'slim' | 'wide' | 'shorts' | 'jogger' = 'slim', from = 25) {
      fill(7, 11, from, 26, c);
      if (type === 'slim') fill(7, 10, 27, 40, c);
      if (type === 'wide') {
        fill(6, 10, 27, 34, c);
        fill(5, 10, 35, 40, c);
      }
      if (type === 'shorts') fill(6, 10, 27, 32, c);
      if (type === 'jogger') {
        fill(7, 10, 27, 39, c);
        fill(7, 10, 40, 40, mix(c, '#000000', 0.3));
      }
    },
    shoes(c: string, sole = '#f2f0ea') {
      fill(6, 10, 41, 41, c);
      fill(6, 10, 42, 42, sole);
    },
    crew(skinCol: string) {
      fill(10, 11, 14, 14, skinCol);
    },
  };
  return P;
};
// prettier-ignore
export const OUTFIT = {
  'tee-denim': (P,m,sk) => { P.base(); P.pants('#3f5f96'); P.top(m,25); P.sleeve(m,20); P.crew(sk); P.fill(7,11,25,25,mix(m,'#000000',.15)); P.shoes('#f2f0ea','#c9c9ce'); },
  'hoodie-jogger': (P,m,sk) => { P.base(); P.pants('#3a3a42','jogger',26); P.top(m,26,true); P.sleeve(m,29); const d=mix(m,'#000000',.2); P.fill(8,9,13,14,d); P.fill(9,11,14,14,d); P.fill(10,10,15,18,'#f2f0ea'); P.fill(9,11,21,24,d); P.fill(4,5,29,29,d); P.shoes('#f2f0ea','#c9c9ce'); },
  'stripe-knit-slacks': (P,m,sk) => { P.base(); P.pants('#34343c'); P.fill(8,8,27,40,'#27272e'); P.top(m,25); P.sleeve(m,28); for (let y=16;y<=25;y+=3) { P.fill(7,11,y,y,'#f2f0ea'); P.fill(4,5,y,y,'#f2f0ea'); if (y<18) P.fill(6,6,y,y,'#f2f0ea'); } P.crew(sk); P.shoes('#1d1d22','#111114'); },
  'tee-overall': (P,m,sk) => { P.base(); P.top('#f2f0ea',25); P.sleeve('#f2f0ea',20); P.crew(sk); P.pants(m,'slim',19); P.fill(9,9,14,18,m); P.put(9,19,'#f7c948'); P.fill(10,11,22,23,mix(m,'#000000',.18)); P.shoes('#2a2a2e','#111114'); },
  'coach-wide': (P,m,sk) => { P.base(); P.pants('#cdb796','wide'); P.top(m,26,true); P.sleeve(m,29); P.fill(10,11,15,26,'#f2f0ea'); P.crew(sk); P.fill(9,9,14,26,mix(m,'#000000',.22)); P.shoes('#1d1d22','#111114'); },
  'blazer-shirt-slacks': (P,m,sk) => { P.base(); P.pants(m); P.top(m,27,true); P.sleeve(m,28); const d=mix(m,'#000000',.25); P.fill(10,11,14,16,'#f2f0ea'); P.fill(11,11,17,20,'#f2f0ea'); P.fill(9,9,14,17,d); P.fill(10,10,17,20,d); P.put(11,23,d); P.shoes('#1d1d22','#111114'); },
  'varsity-black-jeans': (P,m,sk) => { P.base(); P.pants('#23232a'); P.top(m,26,true); P.sleeve('#f2f0ea',28); P.fill(6,11,25,26,'#23232a'); P.fill(4,5,28,28,'#23232a'); P.fill(7,11,14,14,'#23232a'); P.fill(11,11,15,24,'#f2f0ea'); P.fill(8,9,18,19,'#f2f0ea'); P.shoes('#f2f0ea','#c9c9ce'); },
  'belted-long-coat': (P,m,sk) => { P.base(); P.pants('#23232a'); P.top(m,35,true); P.sleeve(m,28); const d=mix(m,'#000000',.24); P.fill(10,11,14,16,'#23232a'); P.fill(9,9,14,18,d); P.fill(6,11,23,24,d); P.fill(11,11,25,35,d); P.shoes('#3a2a22','#1d1d22'); },
  'cardigan-shorts': (P,m,sk) => { P.base(); P.pants('#9a9478','shorts'); P.top(m,25); P.sleeve(m,28); P.fill(10,11,14,25,'#f2f0ea'); P.crew(sk); P.fill(9,9,14,25,mix(m,'#000000',.2)); P.fill(7,10,37,40,'#f2f0ea'); P.shoes('#2a2a2e','#f2f0ea'); },
  'track-suit': (P,m,sk) => { P.base(); P.pants(m); P.fill(7,7,27,40,'#f2f0ea'); P.top(m,26,true); P.sleeve(m,28); P.fill(4,4,16,28,'#f2f0ea'); P.fill(6,6,18,26,'#f2f0ea'); P.fill(11,11,14,26,'#f2f0ea'); P.fill(9,11,14,14,mix(m,'#000000',.2)); P.shoes('#f2f0ea','#c9c9ce'); },
} satisfies Record<string, Outfit>;

export type HairId = keyof typeof ALL_HAIR;
export type EyeId = keyof typeof EYES;
export type OutfitId = keyof typeof OUTFIT;

/** 합성에 필요한 선택값. 시안의 예시 조합(PRESETS)은 블러셔가 없어서 선택이고, 없으면 1. */
export type PixelLook = {
  skin: number;
  hair: HairId;
  hairC: number;
  eye: EyeId;
  iris: number;
  outfit: OutfitId;
  cloth: number;
  tile: number;
  blush?: number;
};

export const HAIR_IDS = Object.keys(ALL_HAIR) as HairId[];
export const EYE_IDS = Object.keys(EYES) as EyeId[];
export const OUTFIT_IDS = Object.keys(OUTFIT) as OutfitId[];

export const SKIN: readonly string[] = ['#fbdcc8', '#f3c6a5', '#dfa47b', '#ae7350', '#70493a'];
export const HAIRC: readonly string[] = [
  '#1d1d22',
  '#1f2a4d',
  '#4a2f26',
  '#8a5a3c',
  '#d8b36a',
  '#b5455f',
  '#7a5fc0',
  '#c4c6cc',
];
export const CLOTH: readonly string[] = [
  '#2b3350',
  '#7aa39d',
  '#cdb796',
  '#8a2f45',
  '#dcf563',
  '#3a3a42',
  '#6f93d6',
  '#f2f0ea',
];
// 블러셔: 피부색에 섞어서 어느 피부에서도 자연스럽게. 이름은 pixel-labels.ts
export const BLUSH: readonly { readonly tint: string | null; readonly amount: number }[] = [
  { tint: null, amount: 0 },
  { tint: '#ff5d7a', amount: 0.2 },
  { tint: '#ff6a12', amount: 0.32 },
];
export const TILE: readonly string[] = [
  '#b5b0d6',
  '#dcf563',
  '#c98f73',
  '#9fd7c4',
  '#f3ead7',
  '#f4b6c8',
];
// prettier-ignore
export const PRESETS: readonly PixelLook[] = [
  {skin:0,hair:'long-straight',hairC:0,eye:'soft',iris:1,outfit:'cardigan-shorts',cloth:2,tile:4},
  {skin:1,hair:'bob',hairC:1,eye:'button',iris:0,outfit:'tee-overall',cloth:1,tile:0},
  {skin:3,hair:'ponytail',hairC:2,eye:'sharp',iris:0,outfit:'track-suit',cloth:3,tile:4},
  {skin:1,hair:'long-c-curl',hairC:3,eye:'sleepy',iris:4,outfit:'belted-long-coat',cloth:2,tile:5},
  {skin:1,hair:'dandy',hairC:0,eye:'small',iris:0,outfit:'stripe-knit-slacks',cloth:0,tile:3},
  {skin:2,hair:'leaf-cut',hairC:2,eye:'sleepy',iris:1,outfit:'varsity-black-jeans',cloth:3,tile:1},
  {skin:4,hair:'two-block-up',hairC:0,eye:'button',iris:0,outfit:'coach-wide',cloth:0,tile:2},
  {skin:0,hair:'side-part',hairC:7,eye:'sharp',iris:3,outfit:'blazer-shirt-slacks',cloth:5,tile:0},
];

function paintRows(G: PixelGrid, y0: number, rows: readonly string[], pal: Record<string, string>) {
  rows.forEach((r, i) => {
    const row = mirror(r);
    for (let x = 0; x < W; x++) {
      const c = pal[row[x]];
      if (row[x] !== '.' && c) {
        const y = y0 + i + TOP;
        if (y >= 0 && y < H) G[y][x] = c;
      }
    }
  });
}
export function compose(st: PixelLook, closed = false): PixelGrid {
  const G = Array.from({ length: H }, () => Array<Cell>(W).fill(null));
  const G2 = Array.from({ length: H }, () => Array<Cell>(W).fill(null));
  const sk = SKIN[st.skin],
    hc = HAIRC[st.hairC],
    m = CLOTH[st.cloth];
  const hp = {
    h: hc,
    H: mix(hc, '#000000', 0.28),
    j: mix(hc, '#ffffff', 0.13),
    g: mix(hc, '#ffffff', 0.3),
    u: mix(hc, sk, 0.55),
  };
  const hair = ALL_HAIR[st.hair];
  paintRows(G, hair.back[0], hair.back[1], hp);
  // 얼굴
  const sp = { s: sk, S: mix(sk, '#000000', 0.13) };
  HEAD.forEach(([y, r]) => paintRows(G, y, [r], sp));
  const e = EYES[st.eye];
  const ic = IRISC[st.iris];
  const fp = {
    B: mix(hc, sk, 0.3),
    l: INK,
    k: INK,
    W: '#ffffff',
    e: mix(ic, '#000000', 0.25),
    i: mix(ic, '#ffffff', 0.12),
    d: mix(sk, '#000000', 0.12),
  };
  paintRows(G, e.brow[0], [e.brow[1]], fp);
  if (closed) paintRows(G, 9, [e.closed], fp);
  else e.open.forEach(([y, r]) => paintRows(G, y, [r], fp));
  const bl = BLUSH[st.blush ?? 1];
  if (bl.tint) paintRows(G, 10, ['.......pp...'], { p: mix(sk, bl.tint, bl.amount) });
  G[10 + TOP][12] = mix(sk, '#000000', 0.12);
  const mouth = mix(sk, '#b5304f', 0.34);
  G[11 + TOP][11] = mouth;
  G[11 + TOP][12] = mouth;
  // 몸 (y=TOP 만큼 내려서 그린다)
  const P = body(G2, sk);
  OUTFIT[st.outfit](P, m, sk);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const c = G2[y][x];
      if (c && y + TOP < H) G[y + TOP][x] = c === '.' ? null : c;
    }
  paintRows(G, hair.front[0], hair.front[1], hp);
  return finish(G);
}

/** 입체감 + 컬러 외곽선. 고양이(cat/cat-sprite.ts)도 같은 마무리를 쓴다(반올림만 시안에 맞춰 넘긴다). */
export function finish(G: PixelGrid, round?: (v: number) => number): PixelGrid {
  const H = G.length,
    W = G[0].length;
  // 입체감: 오른쪽·아래 가장자리를 살짝 어둡게
  const S2 = G.map((r) => r.slice());
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const cell = G[y][x];
      if (!cell) continue;
      const r = x + 1 < W ? G[y][x + 1] : null,
        d = y + 1 < H ? G[y + 1][x] : null;
      if (!r || !d) S2[y][x] = mix(cell, '#241a2e', 0.15, round);
    }
  // 외곽선: 이웃 색을 어둡게 눌러 만든 컬러 외곽선
  const O = S2.map((r) => r.slice());
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      if (S2[y][x]) continue;
      const n =
        (y > 0 && S2[y - 1][x]) ||
        (y + 1 < H && S2[y + 1][x]) ||
        (x > 0 && S2[y][x - 1]) ||
        (x + 1 < W && S2[y][x + 1]);
      if (n) O[y][x] = mix(n, '#17121f', 0.74, round);
    }
  return O;
}
