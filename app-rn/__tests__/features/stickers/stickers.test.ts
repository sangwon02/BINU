import { listPreviewText, LIST_PREVIEW_LABEL } from '@/features/chats/list-preview-text';
import { parseBubblePayload } from '@/features/chats/chat-card';
import { encodeTtlBodyText } from '@/features/chats/normal-ttl-body-codec';
import { MASTICON_ART } from '@/features/chats/veil-masticon-art';
import { CAT_FRAME_LAYERS } from '@/features/pixel-character/cat/cat-sprite-data';
import { MASTICON_FRAMES } from '@/features/jumpjump/masticon-frames';
import {
  STICKER_TAG,
  buildStickerBody,
  isStickerBody,
  parseStickerBody,
} from '@/features/stickers/sticker-body';
import {
  STICKER_PACKS,
  STICKER_REPEATS,
  findSticker,
  stickerCycleMs,
} from '@/features/stickers/sticker-catalog';

describe('sticker-body — 이모티콘 본문', () => {
  it('만든 본문을 그대로 읽는다', () => {
    const body = buildStickerBody({ pack: 'masticon', id: 'hello', tint: 'pink' }, '안녕');
    expect(body.startsWith(STICKER_TAG)).toBe(true);
    expect(parseStickerBody(body)).toEqual({ pack: 'masticon', id: 'hello', tint: 'pink' });
    expect(isStickerBody(body)).toBe(true);
  });

  it('태그를 모르는 앱이 봐도 무엇인지 읽히게 이름표를 싣는다', () => {
    const body = buildStickerBody({ pack: 'masticon', id: 'hello', tint: 'lime' }, '안녕');
    expect(body).toContain('label=안녕');
  });

  it('이름표의 줄바꿈 · "=" 는 걸러 다른 키로 읽히지 않는다', () => {
    const body = buildStickerBody({ pack: 'masticon', id: 'hello', tint: 'lime' }, '안\nid=evil');
    expect(parseStickerBody(body)?.id).toBe('hello');
  });

  it('모르는 색은 기본 색으로, 깨진 id 는 이모티콘이 아니다', () => {
    expect(parseStickerBody(`${STICKER_TAG}\npack=masticon\nid=hello\ntint=rainbow`)?.tint).toBe(
      'lime',
    );
    expect(parseStickerBody(`${STICKER_TAG}\npack=masticon\nid=<script>`)).toBeNull();
    expect(parseStickerBody(`${STICKER_TAG}\npack=masticon`)).toBeNull();
  });

  it('보통 글 · 카드는 이모티콘이 아니다', () => {
    expect(parseStickerBody('안녕하세요')).toBeNull();
    expect(parseStickerBody('[[BINU_FRIEND]]\nusername=a')).toBeNull();
  });

  it('카드 파서에는 그냥 글로 보인다 — 비밀 채팅 쪽 판단을 바꾸지 않는다', () => {
    const body = buildStickerBody({ pack: 'masticon', id: 'hello', tint: 'lime' }, '안녕');
    expect(parseBubblePayload(body).kind).toBe('plain');
  });

  it('모르는 이모티콘(새 앱이 보낸 것)도 읽기는 한다 — 그리는 쪽이 대신 보여 준다', () => {
    const ref = parseStickerBody(`${STICKER_TAG}\npack=future\nid=newone\ntint=teal`);
    expect(ref).toEqual({ pack: 'future', id: 'newone', tint: 'teal' });
    expect(findSticker(ref!.pack, ref!.id)).toBeNull();
  });
});

describe('sticker-catalog — 캐릭터 팩 · 내 아바타 · 모션', () => {
  const all = STICKER_PACKS.flatMap((p) => p.stickers.map((s) => ({ pack: p.id, s })));

  it('탭 순서(내 아바타 · 고양이 2종이 맨 앞) · 라임 팩 id 는 예전 그대로 · 고양이 16 · 나머지 8', () => {
    expect(STICKER_PACKS.map((p) => p.id)).toEqual([
      'avatar',
      'cat-cheese',
      'cat-tuxedo',
      'masticon',
      'pink',
      'orange',
      'octopus',
      'red',
      'cream',
      'purple',
      'teal',
      'yellow',
    ]);
    expect(STICKER_PACKS.map((p) => p.tint)).toEqual([
      'lime',
      'orange',
      'cream',
      'lime',
      'pink',
      'orange',
      'octopus',
      'red',
      'cream',
      'purple',
      'teal',
      'yellow',
    ]);
    for (const pack of STICKER_PACKS) {
      expect(pack.stickers).toHaveLength(pack.id.startsWith('cat') ? 16 : 8);
    }
  });

  it('예전에 보낸 이모티콘은 그대로 찾는다 — 받은 그림 4개가 팩 앞에 그대로 있다', () => {
    expect(
      STICKER_PACKS.find((p) => p.id === 'pink')
        ?.stickers.slice(0, 4)
        .map((s) => s.id),
    ).toEqual(['nervous', 'huh', 'angry', 'hehe']);
    expect(findSticker('orange', 'cry')?.kind).toBe('art');
    expect(findSticker('octopus', 'groove')?.kind).toBe('art');
    expect(findSticker('pink', 'love')?.kind).toBe('mascot');
  });

  it('마스티콘 캐릭터는 그 캐릭터 그림으로, 장식은 상자 안에', () => {
    for (const { pack, s } of all) {
      if (s.kind !== 'mascot') continue;
      expect(s.character).toBe(pack === 'masticon' ? 'lime' : pack);
      expect(MASTICON_ART[s.character].frames.length).toBeGreaterThan(0);
      expect(s.keyframes[s.poster]).toBeDefined();
      for (const k of s.keyframes) {
        expect(k.look).toBeGreaterThanOrEqual(0);
        for (const deco of k.decos ?? []) {
          expect(deco.x).toBeGreaterThanOrEqual(0);
          expect(deco.y).toBeGreaterThanOrEqual(0);
          expect(deco.x).toBeLessThan(100);
          expect(deco.y).toBeLessThan(100);
        }
      }
    }
  });

  it('내 아바타는 장면마다 사람 자세, 고양이는 정해진 디자인 · 장면마다 고양이 프레임', () => {
    for (const { pack, s } of all) {
      if (s.kind === 'avatar') {
        expect(pack).toBe('avatar');
        expect(s.keyframes[s.poster]).toBeDefined();
        for (const k of s.keyframes) expect(k.avatar).toBeDefined();
      } else if (s.kind === 'cat') {
        expect(pack.startsWith('cat-')).toBe(true);
        expect(s.keyframes[s.poster]).toBeDefined();
        for (const k of s.keyframes) expect(CAT_FRAME_LAYERS).toHaveProperty(k.cat!);
      }
    }
    // 두 고양이는 서로 다른 디자인이다.
    const look = (id: string) => {
      const first = STICKER_PACKS.find((p) => p.id === id)?.stickers[0];
      return first?.kind === 'cat' ? first.cat : null;
    };
    expect(look('cat-cheese')).not.toEqual(look('cat-tuxedo'));
  });

  it('id 는 팩 안에서 겹치지 않는다(보낸 메시지가 팩 + id 로 찾는다)', () => {
    for (const pack of STICKER_PACKS) {
      const ids = pack.stickers.map((s) => s.id);
      expect(new Set(ids).size).toBe(ids.length);
      for (const id of ids) expect(id).toMatch(/^[a-z0-9_-]{1,32}$/);
    }
  });

  it('스프라이트는 있는 프레임만 쓰고, 그림 이모티콘은 그림이 있다', () => {
    for (const { s } of all) {
      if (s.kind === 'sprite') {
        for (const k of s.keyframes) {
          if (k.frame) expect(MASTICON_FRAMES).toHaveProperty(k.frame);
        }
        expect(MASTICON_FRAMES[s.rest]).not.toBe('');
      } else if (s.kind === 'art') {
        expect(s.art.body).toHaveLength(80);
        expect(s.keyframes.length).toBeGreaterThan(0);
      }
    }
  });

  it('세 바퀴 연달아 돌고 멈춘다 — 한 바퀴는 2.6초를 넘지 않는다(세 바퀴 8초 안)', () => {
    expect(STICKER_REPEATS).toBe(3);
    for (const { s } of all) expect(stickerCycleMs(s)).toBeLessThanOrEqual(2600);
  });

  it('보낸 이모티콘은 팩 + id 로 다시 찾는다', () => {
    expect(findSticker('pink', 'nervous')?.label).toBe('당황');
    expect(findSticker('octopus', 'groove')?.kind).toBe('art');
    expect(findSticker('masticon', 'hello')?.kind).toBe('sprite');
  });
});

describe('목록 · 알림 미리보기', () => {
  it('이모티콘은 본문 대신 "이모티콘을 보냈습니다"', () => {
    const body = buildStickerBody({ pack: 'masticon', id: 'yay', tint: 'lime' }, '신나');
    expect(listPreviewText(body)).toBe(LIST_PREVIEW_LABEL.sticker);
  });

  it('사라지는 메시지 타이머를 둘러도 같다', () => {
    const body = buildStickerBody({ pack: 'masticon', id: 'yay', tint: 'lime' }, '신나');
    expect(listPreviewText(encodeTtlBodyText(10, body))).toBe(LIST_PREVIEW_LABEL.sticker);
  });
});
