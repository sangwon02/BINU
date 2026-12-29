// 생성 파일 — 손으로 고치지 말 것.
// 원본: 고양이 시안 catart/artist-hybrid/cat_sprites.py (HEAD · FACES · EARS · SPR · FRAMES),
// 생성: catart/export_cat_ts.py → npx prettier --write. 그림은 cat-sprite.ts 의 composeCat 이 칠한다.

export type CatFace =
  | 'open'
  | 'half'
  | 'closed'
  | 'happy'
  | 'joy'
  | 'love'
  | 'wink'
  | 'up'
  | 'shout'
  | 'blow'
  | 'wide';
export type CatEars = 'up' | 'down' | 'flick' | 'flat';
export type CatPart =
  | 'sit'
  | 'sitR'
  | 'sit0'
  | 'tailA'
  | 'tailB'
  | 'tailB2'
  | 'tailC'
  | 'tailUp'
  | 'armLift'
  | 'armMid'
  | 'armUpA'
  | 'armUpB'
  | 'armChin'
  | 'armOutA'
  | 'armOutB'
  | 'armCheer'
  | 'paw'
  | 'armMidL'
  | 'armUpAL'
  | 'armUpBL'
  | 'armCheerL'
  | 'heart'
  | 'heartS'
  | 'qmark'
  | 'bang'
  | 'zS'
  | 'zL'
  | 'bowl'
  | 'puff'
  | 'box'
  | 'loafA'
  | 'loafB'
  | 'sleepTail'
  | 'side'
  | 'sideSquash'
  | 'sideStretch'
  | 'stailA'
  | 'stailB'
  | 'stailLow'
  | 'stailHigh'
  | 'legs_stand'
  | 'legs_contactA'
  | 'legs_passA'
  | 'legs_contactB'
  | 'legs_passB'
  | 'legs_squash'
  | 'legs_hang'
  | 'legs_tuck'
  | 'legs_reach'
  | 'legs_gallopA'
  | 'legs_gallopB'
  | 'bow'
  | 'bowL'
  | 'bowR'
  | 'bowTailM'
  | 'bowTailV'
  | 'bowTailL'
  | 'bowTailR';
export type CatFrameId =
  | 'sit_idle_A'
  | 'sit_idle_B'
  | 'sit_idle_B2'
  | 'sit_idle_C'
  | 'sit_blink_half'
  | 'sit_blink_closed'
  | 'sit_ear_down'
  | 'sit_ear_flick'
  | 'wave_raise1'
  | 'wave_raise2'
  | 'wave_A'
  | 'wave_B'
  | 'wave_lower'
  | 'thanks_A'
  | 'thanks_B'
  | 'cheer_A'
  | 'cheer_B'
  | 'laugh_A'
  | 'laugh_B'
  | 'love_A'
  | 'love_B'
  | 'what_A'
  | 'what_B'
  | 'shout'
  | 'pat_A'
  | 'pat_B'
  | 'ok'
  | 'fight_A'
  | 'fight_B'
  | 'blow'
  | 'peek_ears'
  | 'peek_eyes'
  | 'peek_tilt'
  | 'sleep_A'
  | 'sleep_B'
  | 'sleep_flick'
  | 'stand'
  | 'walk_1'
  | 'walk_2'
  | 'walk_3'
  | 'walk_4'
  | 'hop_squash'
  | 'hop_launch'
  | 'hop_apex'
  | 'hop_fall'
  | 'hop_land'
  | 'run_A'
  | 'run_B'
  | 'eat_A'
  | 'eat_B'
  | 'bow_A'
  | 'bow_L'
  | 'bow_W'
  | 'bow_R';
/** 부품 (이름, x, y) 또는 머리 (x, y, 얼굴, 귀, 1 = 오른쪽 반 1px 갸웃). 뒤 레이어가 앞을 덮는다. */
export type CatLayer =
  | readonly ['spr', part: CatPart, x: number, y: number]
  | readonly ['head', x: number, y: number, face: CatFace, ears: CatEars, tilt?: number];
/** 머리 위에 덮어쓰는 칸 (x, y, 글자). null = 지운다. */
export type CatCellEdit = readonly [x: number, y: number, ch: string | null];

export const CAT_HEAD: readonly string[] = [
  '.ff.....ff.',
  '.fpf...fpf.',
  '.fffsfsfff.',
  'fffffsfffff',
  'ffEfffffEff',
  'ffefwkwfeff',
  'sffwkwkwffs',
  'ffffwwwffff',
  '.ffffwffff.',
];
export const CAT_FACES: Readonly<Record<CatFace, readonly CatCellEdit[]>> = {
  open: [],
  half: [
    [2, 4, 'f'],
    [8, 4, 'f'],
    [2, 5, 'E'],
    [8, 5, 'E'],
  ],
  closed: [
    [2, 4, 'f'],
    [2, 5, 'f'],
    [8, 4, 'f'],
    [8, 5, 'f'],
    [1, 5, 'L'],
    [2, 5, 'L'],
    [3, 5, 'L'],
    [7, 5, 'L'],
    [8, 5, 'L'],
    [9, 5, 'L'],
  ],
  happy: [
    [2, 4, 'f'],
    [2, 5, 'f'],
    [8, 4, 'f'],
    [8, 5, 'f'],
    [2, 4, 'L'],
    [1, 5, 'L'],
    [3, 5, 'L'],
    [8, 4, 'L'],
    [7, 5, 'L'],
    [9, 5, 'L'],
  ],
  joy: [
    [2, 4, 'f'],
    [2, 5, 'f'],
    [8, 4, 'f'],
    [8, 5, 'f'],
    [2, 4, 'L'],
    [1, 5, 'L'],
    [3, 5, 'L'],
    [8, 4, 'L'],
    [7, 5, 'L'],
    [9, 5, 'L'],
    [5, 6, 'm'],
    [4, 7, 'k'],
    [5, 7, 'm'],
    [6, 7, 'k'],
  ],
  love: [
    [2, 4, 'f'],
    [2, 5, 'f'],
    [8, 4, 'f'],
    [8, 5, 'f'],
    [2, 4, 'L'],
    [1, 5, 'L'],
    [3, 5, 'L'],
    [8, 4, 'L'],
    [7, 5, 'L'],
    [9, 5, 'L'],
    [1, 6, 'b'],
    [2, 6, 'b'],
    [8, 6, 'b'],
    [9, 6, 'b'],
  ],
  wink: [
    [8, 4, 'f'],
    [8, 5, 'f'],
    [8, 4, 'L'],
    [7, 5, 'L'],
    [9, 5, 'L'],
    [5, 6, 'm'],
  ],
  up: [
    [2, 4, 'f'],
    [8, 4, 'f'],
    [2, 5, 'f'],
    [8, 5, 'f'],
    [3, 3, 'E'],
    [3, 4, 'e'],
    [9, 3, 'E'],
    [9, 4, 'e'],
  ],
  shout: [
    [5, 6, 'm'],
    [4, 7, 'k'],
    [5, 7, 'm'],
    [6, 7, 'k'],
    [5, 8, 'k'],
  ],
  blow: [
    [4, 6, 'w'],
    [6, 6, 'w'],
    [5, 6, 'k'],
    [4, 7, 'w'],
    [5, 7, 'w'],
    [0, 6, 'f'],
    [10, 6, 'f'],
  ],
  wide: [
    [2, 3, 'E'],
    [8, 3, 'E'],
  ],
};
export const CAT_EARS: Readonly<Record<CatEars, readonly CatCellEdit[]>> = {
  up: [],
  down: [
    [8, 0, null],
    [9, 0, null],
    [8, 1, 'f'],
    [9, 1, 'p'],
    [10, 1, 'f'],
    [11, 1, 'f'],
  ],
  flick: [
    [8, 0, null],
    [9, 0, null],
    [9, 0, 'f'],
    [10, 0, 'f'],
    [10, 1, 'f'],
  ],
  flat: [
    [1, 0, null],
    [2, 0, null],
    [8, 0, null],
    [9, 0, null],
    [0, 1, 'f'],
    [10, 1, 'f'],
  ],
};
export const CAT_PARTS: Readonly<Record<CatPart, readonly string[]>> = {
  sit: [
    '.fffffff.',
    '.fwwwwwf.',
    '.fwwwwwf.',
    'ffwwwwwff',
    'ssfwwwfss',
    'ffffwffff',
    'ffffdffff',
    'ffffdffff',
    'qfqqdqqfq',
  ],
  sitR: [
    '.fffffff.',
    '.fwwwwwf.',
    '.fwwwwwf.',
    'ffwwwwwff',
    'ssfwwwfss',
    'ffffwffff',
    'ffffdffff',
    'ffffdffff',
    'qfqqdfffq',
  ],
  sit0: [
    '.fffffff.',
    '.fwwwwwf.',
    '.fwwwwwf.',
    'ffwwwwwff',
    'ssfwwwfss',
    'ffffwffff',
    'fffffffff',
    'fffffffff',
    'qfffffffq',
  ],
  tailA: [
    '...........',
    '...tt......',
    '...ff......',
    '...ss......',
    '...fff.....',
    '....ffsff..',
    '.....ffsfff',
  ],
  tailB: [
    '...........',
    '..tt.......',
    '..ff.......',
    '..ss.......',
    '...fff.....',
    '....ffsff..',
    '.....ffsfff',
  ],
  tailB2: [
    '...........',
    'tt.........',
    '.ff........',
    '..ss.......',
    '..ffff.....',
    '....ffsff..',
    '.....ffsfff',
  ],
  tailC: [
    '...........',
    '.....tt....',
    '....ff.....',
    '...ss......',
    '...fff.....',
    '....ffsff..',
    '.....ffsfff',
  ],
  tailUp: [
    '....tt.....',
    '...ff......',
    '...ss......',
    '...ff......',
    '...fff.....',
    '....ffsff..',
    '.....ffsfff',
  ],
  armLift: ['f.', 'qq', 'qq'],
  armMid: ['...qq', '...qq', '...ff', '..ff.', 'fff..'],
  armUpA: ['...qq', '...pq', '...ff', '...ff', '...ff', '..ff.', 'fff..'],
  armUpB: ['....qq', '....qq', '...ff.', '...ff.', '..ff..', 'fff...'],
  armChin: ['qq.', 'qqf', '.ff', 'ff.'],
  armOutA: ['....qq', '...fqq', 'ffff..', 'ff....'],
  armOutB: ['......', '...f..', 'ffffqq', 'ff..qq'],
  armCheer: ['.....qq', '.....qq', '....ff.', '...ff..', '..ff...', 'fff....'],
  paw: ['qq', 'qq'],
  armMidL: ['qq...', 'qq...', 'ff...', '.ff..', '..fff'],
  armUpAL: ['qq...', 'qp...', 'ff...', 'ff...', 'ff...', '.ff..', '..fff'],
  armUpBL: ['qq....', 'qq....', '.ff...', '.ff...', '..ff..', '...fff'],
  armCheerL: ['qq.....', 'qq.....', '.ff....', '..ff...', '...ff..', '....fff'],
  heart: ['HH.HH', 'HhHHH', 'HHHHH', '.HHH.', '..H..'],
  heartS: ['H.H', 'HHH', '.H.'],
  qmark: ['YYY', '..Y', '.YY', '...', '.Y.'],
  bang: ['Y', 'Y', 'Y', '.', 'Y'],
  zS: ['YYYY', '..YY', '.YY.', 'YYYY'],
  zL: ['YYYYY', '...YY', '..YY.', '.YY..', 'YYYYY'],
  bowl: ['.FFFFFFF.', 'BBBBBBBBB', '.BBBBBBB.', '..BBBBB..'],
  puff: ['.C.', 'C.C', '.C.'],
  box: [
    'F.................F',
    'FF...............FF',
    '.FF.............FF.',
    '..GGGGGGGGGGGGGGG..',
    '..FFFFFFFFFFFFFFF..',
    '..FFFFFFFFFFFFFFF..',
    '..FFFFFFGGGFFFFFF..',
    '..FFFFFFGGGFFFFFF..',
    '..FFFFFFFFFFFFFFF..',
    '..FFFFFFFFFFFFFFF..',
    '..FFFFFFFFFFFFFFF..',
  ],
  loafA: [
    '..............',
    '......ffff....',
    '....fsfffff...',
    '...fsfffffd...',
    '..ffsffffd....',
    '.ffffffffd....',
    '.ffffffffd....',
    'fffffffffd....',
    'fffffffffd....',
    'ffffffffffd...',
    '.fffffffffff..',
  ],
  loafB: [
    '.....ffff.....',
    '....fsffff....',
    '...fsffffff...',
    '...fsfffffd...',
    '..ffsffffd....',
    '.ffffffffd....',
    '.ffffffffd....',
    'fffffffffd....',
    'fffffffffd....',
    'ffffffffffd...',
    '.fffffffffff..',
  ],
  sleepTail: ['.dddddddd...', 'fffffsffftt.', '.ffffsfffff.'],
  side: ['.ffsfffsffff.', 'fffsfffsfffff', 'fffffffffffwf', 'ffffffffffwwf', '.ffffffffffw.'],
  sideSquash: ['.fffsfffsffff.', 'ffffsfffsfffff', 'fffffffffffwwf', '.ffffffffffww.'],
  sideStretch: ['.fffsfffsfffff.', 'ffffsfffsfffwwf', 'fffffffffffwwwf', '.ffffffffffww..'],
  stailA: [
    '..tt....',
    '.ff.....',
    '.ff.....',
    '.ff.....',
    '..fs....',
    '..ff....',
    '...ff...',
    '....ff..',
    '.....ff.',
  ],
  stailB: [
    '........',
    'tt......',
    'ff......',
    '.ff.....',
    '.fs.....',
    '..ff....',
    '...ff...',
    '....ff..',
    '.....ff.',
  ],
  stailLow: [
    '........',
    '........',
    '........',
    '........',
    '........',
    '........',
    'tt......',
    '.ffffsf.',
    '.....fff',
  ],
  stailHigh: [
    '...tt...',
    '..ff....',
    '..ff....',
    '..ff....',
    '..fs....',
    '..ff....',
    '...ff...',
    '....ff..',
    '.....ff.',
  ],
  legs_stand: ['..ffD.......ffD...', '..ffD.......ffD...', '..qqQ.......qqQ...'],
  legs_contactA: ['..ffD.......ffD...', '.ff.DD......Dff...', '.qq.QQ......Qqq...'],
  legs_passA: [
    '..ffD.......ffD...',
    '..ffD.......ffD...',
    '..ffQ.......ffQ...',
    '..qq........qq....',
  ],
  legs_contactB: ['..ffD.......ffD...', '..Dff......ff.DD..', '..Qqq......qq.QQ..'],
  legs_passB: [
    '..ffD.......ffD...',
    '..ffD.......ffD...',
    '..qDD.......qDD...',
    '...QQ........QQ...',
  ],
  legs_squash: ['.qqQ........qqQ...'],
  legs_hang: [
    '..ffD.......ffD...',
    '.ffD........ffD...',
    '.fD.........ffD...',
    'qQ..........qqQ...',
  ],
  legs_tuck: ['..qqQ.......qqQ...'],
  legs_reach: [
    '..ffD.......ffD...',
    '..qqQ........ffD..',
    '.............ffD..',
    '.............qqQ..',
  ],
  legs_gallopA: [
    '..ffD........ffD..',
    '.ffD..........ffD.',
    'ffD............ffD',
    'qQ..............qQ',
  ],
  legs_gallopB: [
    '..ffD.......ffD...',
    '...ffD.....ffD....',
    '....ffD...ffD.....',
    '....qqQ...qqQ.....',
  ],
  bow: [
    '...fff...........',
    '..ffsff..........',
    '.fffffff.........',
    '.ffffdffffsf.....',
    '.fffffdfffffffs..',
    '.ffffff.ffffsffff',
    '..fffd....ffffff.',
    '..Dff......fffff.',
    '..Dff.......ffff.',
    '..Dff......fffff.',
    '..Dff.....ffffff.',
    '..Qqq.....ffffff.',
  ],
  bowL: [
    '..fff............',
    '.ffsff...........',
    'fffffff..........',
    'ffffdffffsff.....',
    'fffffdffffffffs..',
    '.ffffff.ffffsffff',
    '..fffd....ffffff.',
    '..Dff......fffff.',
    '..Dff.......ffff.',
    '..Dff......fffff.',
    '..Dff.....ffffff.',
    '..Qqq.....ffffff.',
  ],
  bowR: [
    '....fff..........',
    '...ffsff.........',
    '..fffffff........',
    '..ffffdffffsf....',
    '..fffffdffffffs..',
    '.ffffff.ffffsffff',
    '..fffd....ffffff.',
    '..Dff......fffff.',
    '..Dff.......ffff.',
    '..Dff......fffff.',
    '..Dff.....ffffff.',
    '..Qqq.....ffffff.',
  ],
  bowTailM: ['..tt....', '..ff....', '..sf....', '...ff...', '...ff...', '....ff..', '.....ff.'],
  bowTailV: ['...tt...', '...ff...', '...sf...', '....ff..', '....ff..', '....ff..', '.....ff.'],
  bowTailL: [
    '.......tt',
    '......ff.',
    '......sf.',
    '.....ff..',
    '.....ff..',
    '.....ff..',
    '.....ff..',
  ],
  bowTailR: [
    'tt........',
    '.ff.......',
    '..sf......',
    '...ff.....',
    '....ff....',
    '.....ff...',
    '......ff..',
  ],
};
export const CAT_FRAME_LAYERS: Readonly<Record<CatFrameId, readonly CatLayer[]>> = {
  sit_idle_A: [
    ['spr', 'tailA', 1, 13],
    ['spr', 'sit', 12, 12],
    ['head', 11, 4, 'open', 'up'],
  ],
  sit_idle_B: [
    ['spr', 'tailB', 1, 13],
    ['spr', 'sit', 12, 12],
    ['head', 11, 4, 'open', 'up'],
  ],
  sit_idle_B2: [
    ['spr', 'tailB2', 1, 13],
    ['spr', 'sit', 12, 12],
    ['head', 11, 4, 'open', 'up'],
  ],
  sit_idle_C: [
    ['spr', 'tailC', 1, 13],
    ['spr', 'sit', 12, 12],
    ['head', 11, 4, 'open', 'up'],
  ],
  sit_blink_half: [
    ['spr', 'tailA', 1, 13],
    ['spr', 'sit', 12, 12],
    ['head', 11, 4, 'half', 'up'],
  ],
  sit_blink_closed: [
    ['spr', 'tailA', 1, 13],
    ['spr', 'sit', 12, 12],
    ['head', 11, 4, 'closed', 'up'],
  ],
  sit_ear_down: [
    ['spr', 'tailA', 1, 13],
    ['spr', 'sit', 12, 12],
    ['head', 11, 4, 'open', 'down'],
  ],
  sit_ear_flick: [
    ['spr', 'tailA', 1, 13],
    ['spr', 'sit', 12, 12],
    ['head', 11, 4, 'open', 'flick'],
  ],
  wave_raise1: [
    ['spr', 'tailA', 1, 13],
    ['spr', 'sitR', 12, 12],
    ['head', 11, 4, 'open', 'up'],
    ['spr', 'armLift', 20, 13],
  ],
  wave_raise2: [
    ['spr', 'tailC', 1, 13],
    ['spr', 'sitR', 12, 12],
    ['head', 11, 4, 'open', 'up'],
    ['spr', 'armMid', 20, 9],
  ],
  wave_A: [
    ['spr', 'tailC', 1, 13],
    ['spr', 'sitR', 12, 12],
    ['head', 11, 4, 'happy', 'up'],
    ['spr', 'armUpA', 20, 7],
  ],
  wave_B: [
    ['spr', 'tailA', 1, 13],
    ['spr', 'sitR', 12, 12],
    ['head', 11, 4, 'happy', 'up'],
    ['spr', 'armUpB', 20, 8],
  ],
  wave_lower: [
    ['spr', 'tailB', 1, 13],
    ['spr', 'sitR', 12, 12],
    ['head', 11, 4, 'open', 'up'],
    ['spr', 'armLift', 20, 13],
  ],
  thanks_A: [
    ['spr', 'tailA', 1, 13],
    ['spr', 'sit', 12, 12],
    ['head', 11, 5, 'happy', 'up'],
  ],
  thanks_B: [
    ['spr', 'tailB', 1, 13],
    ['spr', 'sit', 12, 12],
    ['head', 11, 6, 'closed', 'flat'],
  ],
  cheer_A: [
    ['spr', 'tailUp', 1, 13],
    ['spr', 'sit0', 12, 12],
    ['head', 11, 4, 'joy', 'up'],
    ['spr', 'armCheer', 20, 8],
    ['spr', 'armCheerL', 6, 8],
  ],
  cheer_B: [
    ['spr', 'tailC', 1, 13],
    ['spr', 'sit0', 12, 12],
    ['head', 11, 4, 'joy', 'up'],
    ['spr', 'armUpA', 20, 7],
    ['spr', 'armUpAL', 8, 7],
  ],
  laugh_A: [
    ['spr', 'tailA', 1, 13],
    ['spr', 'sit', 12, 12],
    ['head', 11, 4, 'joy', 'up'],
  ],
  laugh_B: [
    ['spr', 'tailC', 1, 13],
    ['spr', 'sit', 12, 12],
    ['head', 11, 5, 'joy', 'up'],
  ],
  love_A: [
    ['spr', 'tailA', 1, 13],
    ['spr', 'sit0', 12, 12],
    ['head', 11, 4, 'love', 'up'],
    ['spr', 'heart', 14, 14],
    ['spr', 'paw', 12, 15],
    ['spr', 'paw', 19, 15],
  ],
  love_B: [
    ['spr', 'tailC', 1, 13],
    ['spr', 'sit0', 12, 12],
    ['head', 11, 4, 'love', 'up'],
    ['spr', 'heart', 14, 14],
    ['spr', 'paw', 12, 15],
    ['spr', 'paw', 19, 15],
    ['spr', 'heartS', 23, 2],
  ],
  what_A: [
    ['spr', 'tailB', 1, 13],
    ['spr', 'sit', 12, 12],
    ['head', 12, 4, 'up', 'up'],
    ['spr', 'qmark', 24, 1],
  ],
  what_B: [
    ['spr', 'tailUp', 1, 13],
    ['spr', 'sit', 12, 12],
    ['head', 11, 4, 'wide', 'up'],
    ['spr', 'bang', 24, 1],
  ],
  shout: [
    ['spr', 'tailUp', 1, 13],
    ['spr', 'sitR', 12, 12],
    ['head', 11, 4, 'shout', 'flat'],
    ['spr', 'armChin', 19, 10],
    ['spr', 'bang', 25, 2],
  ],
  pat_A: [
    ['spr', 'tailA', 1, 13],
    ['spr', 'sitR', 12, 12],
    ['head', 11, 4, 'happy', 'up'],
    ['spr', 'armOutA', 19, 11],
  ],
  pat_B: [
    ['spr', 'tailB', 1, 13],
    ['spr', 'sitR', 12, 12],
    ['head', 11, 4, 'happy', 'up'],
    ['spr', 'armOutB', 19, 11],
  ],
  ok: [
    ['spr', 'tailC', 1, 13],
    ['spr', 'sitR', 12, 12],
    ['head', 11, 4, 'wink', 'up'],
    ['spr', 'armUpA', 20, 7],
  ],
  fight_A: [
    ['spr', 'tailA', 1, 13],
    ['spr', 'sitR', 12, 12],
    ['head', 11, 5, 'happy', 'up'],
    ['spr', 'armMid', 20, 10],
  ],
  fight_B: [
    ['spr', 'tailUp', 1, 13],
    ['spr', 'sitR', 12, 12],
    ['head', 11, 4, 'joy', 'up'],
    ['spr', 'armUpA', 20, 7],
  ],
  blow: [
    ['spr', 'tailA', 1, 13],
    ['spr', 'sit', 12, 12],
    ['head', 11, 4, 'blow', 'up'],
    ['spr', 'puff', 23, 9],
  ],
  peek_ears: [
    ['head', 11, 10, 'open', 'up'],
    ['spr', 'box', 7, 10],
  ],
  peek_eyes: [
    ['head', 11, 7, 'open', 'up'],
    ['spr', 'box', 7, 10],
    ['spr', 'paw', 23, 12],
  ],
  peek_tilt: [
    ['head', 11, 7, 'open', 'up', 1],
    ['spr', 'box', 7, 10],
    ['spr', 'paw', 23, 12],
  ],
  sleep_A: [
    ['spr', 'loafA', 3, 10],
    ['spr', 'sleepTail', 3, 18],
    ['spr', 'paw', 15, 19],
    ['spr', 'paw', 20, 19],
    ['head', 13, 11, 'closed', 'up'],
    ['spr', 'zS', 25, 6],
  ],
  sleep_B: [
    ['spr', 'loafB', 3, 10],
    ['spr', 'sleepTail', 3, 18],
    ['spr', 'paw', 15, 19],
    ['spr', 'paw', 20, 19],
    ['head', 13, 11, 'closed', 'up'],
    ['spr', 'zL', 25, 2],
  ],
  sleep_flick: [
    ['spr', 'loafA', 3, 10],
    ['spr', 'sleepTail', 3, 18],
    ['spr', 'paw', 15, 19],
    ['spr', 'paw', 20, 19],
    ['head', 13, 11, 'closed', 'flick'],
  ],
  stand: [
    ['spr', 'stailA', 4, 4],
    ['spr', 'legs_stand', 7, 18],
    ['spr', 'side', 9, 13],
    ['head', 18, 6, 'open', 'up'],
  ],
  walk_1: [
    ['spr', 'stailA', 4, 4],
    ['spr', 'legs_contactA', 7, 18],
    ['spr', 'side', 9, 13],
    ['head', 18, 6, 'open', 'up'],
  ],
  walk_2: [
    ['spr', 'stailB', 4, 3],
    ['spr', 'legs_passA', 7, 17],
    ['spr', 'side', 9, 12],
    ['head', 18, 5, 'open', 'up'],
  ],
  walk_3: [
    ['spr', 'stailB', 4, 4],
    ['spr', 'legs_contactB', 7, 18],
    ['spr', 'side', 9, 13],
    ['head', 18, 6, 'open', 'up'],
  ],
  walk_4: [
    ['spr', 'stailA', 4, 3],
    ['spr', 'legs_passB', 7, 17],
    ['spr', 'side', 9, 12],
    ['head', 18, 5, 'open', 'up'],
  ],
  hop_squash: [
    ['spr', 'stailLow', 4, 7],
    ['spr', 'legs_squash', 7, 20],
    ['spr', 'sideSquash', 8, 16],
    ['head', 18, 9, 'happy', 'up'],
  ],
  hop_launch: [
    ['spr', 'stailLow', 4, 2],
    ['spr', 'legs_hang', 7, 16],
    ['spr', 'side', 9, 11],
    ['head', 18, 4, 'joy', 'up'],
  ],
  hop_apex: [
    ['spr', 'stailB', 4, -1],
    ['spr', 'legs_tuck', 7, 13],
    ['spr', 'side', 9, 8],
    ['head', 18, 1, 'joy', 'up'],
  ],
  hop_fall: [
    ['spr', 'stailHigh', 4, 2],
    ['spr', 'legs_reach', 7, 16],
    ['spr', 'side', 9, 11],
    ['head', 18, 4, 'joy', 'up'],
  ],
  hop_land: [
    ['spr', 'stailHigh', 4, 7],
    ['spr', 'legs_squash', 7, 20],
    ['spr', 'sideSquash', 8, 16],
    ['head', 18, 9, 'happy', 'up'],
  ],
  run_A: [
    ['spr', 'stailLow', 4, 4],
    ['spr', 'legs_gallopA', 7, 17],
    ['spr', 'sideStretch', 8, 13],
    ['head', 18, 6, 'happy', 'up'],
  ],
  run_B: [
    ['spr', 'stailB', 4, 3],
    ['spr', 'legs_gallopB', 7, 17],
    ['spr', 'side', 9, 12],
    ['head', 18, 5, 'happy', 'up'],
  ],
  eat_A: [
    ['spr', 'stailA', 4, 4],
    ['spr', 'legs_stand', 7, 18],
    ['spr', 'side', 9, 13],
    ['head', 18, 9, 'happy', 'up'],
    ['spr', 'bowl', 19, 17],
  ],
  eat_B: [
    ['spr', 'stailB', 4, 4],
    ['spr', 'legs_stand', 7, 18],
    ['spr', 'side', 9, 13],
    ['head', 18, 10, 'closed', 'up'],
    ['spr', 'bowl', 19, 17],
  ],
  bow_A: [
    ['spr', 'bowTailM', 2, 2],
    ['spr', 'bow', 4, 9],
    ['head', 18, 11, 'open', 'up'],
    ['spr', 'paw', 19, 19],
    ['spr', 'paw', 25, 19],
  ],
  bow_L: [
    ['spr', 'bowTailL', 1, 2],
    ['spr', 'bowL', 4, 9],
    ['head', 18, 11, 'open', 'up'],
    ['spr', 'paw', 19, 19],
    ['spr', 'paw', 25, 19],
  ],
  bow_W: [
    ['spr', 'bowTailV', 2, 2],
    ['spr', 'bow', 4, 9],
    ['head', 18, 11, 'happy', 'up'],
    ['spr', 'paw', 19, 19],
    ['spr', 'paw', 25, 19],
  ],
  bow_R: [
    ['spr', 'bowTailR', 2, 2],
    ['spr', 'bowR', 4, 9],
    ['head', 18, 11, 'happy', 'up'],
    ['spr', 'paw', 19, 19],
    ['spr', 'paw', 25, 19],
  ],
};
