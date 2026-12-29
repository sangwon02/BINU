/**
 * 여러 장 사진 묶음 — 봉투 표식 · 화면 묶기 · 그리드 배치.
 */

import { listPreviewText } from '@/features/chats/list-preview-text';
import {
  albumGridChunks,
  albumGridRows,
  collapseMediaAlbums,
  newMediaAlbumId,
} from '@/features/chats/media-album';
import {
  decodeMediaBodyText,
  encodeMediaBodyText,
  mediaAlbumOf,
} from '@/features/chats/normal-media-body-codec';

const BODY = {
  contentType: 'image/jpeg',
  originalSize: 2048,
  attachmentId: 'att1',
  digest: new Uint8Array(32).fill(9),
  mediaKey: new Uint8Array(32).fill(7),
  mediaNonce: new Uint8Array(12).fill(8),
};

function photo(id: string, sender: string, album?: { id: string; index: number; count: number }) {
  return {
    messageId: id,
    senderId: sender,
    bodyText: encodeMediaBodyText(BODY, album ? { album } : undefined),
  };
}

function text(id: string, sender: string) {
  return { messageId: id, senderId: sender, bodyText: '안녕' };
}

describe('album tag in the media envelope', () => {
  it('round-trips the tag and keeps the media body intact', () => {
    const wire = encodeMediaBodyText(BODY, {
      filename: 'a.jpg',
      album: { id: 'abc123', index: 2, count: 5 },
    });
    const decoded = decodeMediaBodyText(wire);
    expect(decoded.filename).toBe('a.jpg');
    expect(decoded.body.attachmentId).toBe('att1');
    expect(mediaAlbumOf(wire)).toEqual({ id: 'abc123', index: 2, count: 5 });
  });

  it('single photos carry no tag, exactly like before', () => {
    const wire = encodeMediaBodyText(BODY, { filename: 'a.jpg' });
    expect(wire).not.toContain('album');
    expect(mediaAlbumOf(wire)).toBeNull();
  });

  it('ignores malformed tags instead of trusting them', () => {
    const forge = (album: unknown) =>
      '\x1EMEDIA\x1E' +
      JSON.stringify({ ...JSON.parse(encodeMediaBodyText(BODY).slice(7)), album });
    for (const bad of [
      { id: 'x', index: 3, count: 3 },
      { id: 'x', index: 0, count: 1 },
      { id: 'x', index: 0, count: 11 },
      { id: 'has space', index: 0, count: 2 },
      { id: 'x', index: 1.5, count: 2 },
      'nope',
    ]) {
      expect(mediaAlbumOf(forge(bad))).toBeNull();
    }
    expect(mediaAlbumOf('그냥 텍스트')).toBeNull();
  });

  it('chat list shows the photo count for an album', () => {
    const wire = encodeMediaBodyText(BODY, {
      filename: '74.png.binu',
      album: { id: 'abc', index: 0, count: 4 },
    });
    expect(listPreviewText(wire)).toBe('4 photos');
  });

  it('new album ids are random hex', () => {
    const a = newMediaAlbumId();
    expect(a).toMatch(/^[0-9a-f]{16}$/);
    expect(newMediaAlbumId()).not.toBe(a);
  });
});

describe('collapseMediaAlbums (newest first, like the inverted list)', () => {
  const tag = (index: number, count = 3) => ({ id: 'al1', index, count });

  it('folds adjacent photos of one album into the newest row, in picked order', () => {
    const list = [photo('p3', 'me', tag(2)), photo('p2', 'me', tag(1)), photo('p1', 'me', tag(0))];
    const { rows, membersOf } = collapseMediaAlbums(list);
    expect(rows.map((m) => m.messageId)).toEqual(['p3']);
    expect(membersOf.get('p3')?.map((m) => m.messageId)).toEqual(['p1', 'p2', 'p3']);
  });

  it('keeps conversation order: a message in between splits the album', () => {
    const list = [
      photo('p3', 'me', tag(2)),
      text('t', 'you'),
      photo('p2', 'me', tag(1)),
      photo('p1', 'me', tag(0)),
    ];
    const { rows, membersOf } = collapseMediaAlbums(list);
    expect(rows.map((m) => m.messageId)).toEqual(['p3', 't', 'p2']);
    expect(membersOf.has('p3')).toBe(false); // a lone photo renders as a normal bubble
    expect(membersOf.get('p2')?.map((m) => m.messageId)).toEqual(['p1', 'p2']);
  });

  it('never mixes senders or different albums', () => {
    const list = [
      photo('b2', 'you', { id: 'al1', index: 1, count: 2 }),
      photo('a2', 'me', { id: 'al1', index: 1, count: 2 }),
      photo('a1', 'me', { id: 'al1', index: 0, count: 2 }),
      photo('c2', 'me', { id: 'al2', index: 1, count: 2 }),
      photo('c1', 'me', { id: 'al2', index: 0, count: 2 }),
    ];
    const { rows, membersOf } = collapseMediaAlbums(list);
    expect(rows.map((m) => m.messageId)).toEqual(['b2', 'a2', 'c2']);
    expect(membersOf.get('a2')?.map((m) => m.messageId)).toEqual(['a1', 'a2']);
    expect(membersOf.get('c2')?.map((m) => m.messageId)).toEqual(['c1', 'c2']);
  });

  it('only groups what the room allows', () => {
    const list = [photo('p2', 'me', tag(1, 2)), photo('p1', 'me', tag(0, 2))];
    const { rows, membersOf } = collapseMediaAlbums(list, (m) => m.messageId !== 'p1');
    expect(rows.map((m) => m.messageId)).toEqual(['p2', 'p1']);
    expect(membersOf.size).toBe(0);
  });

  it('a partially failed album still groups what arrived', () => {
    const list = [photo('p3', 'me', tag(2, 5)), photo('p1', 'me', tag(0, 5))];
    expect(
      collapseMediaAlbums(list)
        .membersOf.get('p3')
        ?.map((m) => m.messageId),
    ).toEqual(['p1', 'p3']);
  });
});

describe('collapseMediaAlbums at the page edge (30-row paging)', () => {
  const tag = (index: number, count = 3) => ({ id: 'al1', index, count });

  it('holds back an album cut by the page edge until the older page arrives', () => {
    // 30통 쪽의 가장 오래된 끝에 묶음의 최신 1장만 걸렸다 — 나머지 2장은 아직 안 읽은 쪽.
    const page = [text('t2', 'you'), photo('p3', 'me', tag(2))];
    const cut = collapseMediaAlbums(page, undefined, { olderNotLoaded: true });
    expect(cut.rows.map((m) => m.messageId)).toEqual(['t2']);
    expect(cut.membersOf.size).toBe(0);

    // 위 쪽을 읽으면 묶음이 처음부터 다 모여 그리드로 한 번에 그려진다.
    const full = [...page, photo('p2', 'me', tag(1)), photo('p1', 'me', tag(0)), text('t1', 'you')];
    const loaded = collapseMediaAlbums(full, undefined, { olderNotLoaded: true });
    expect(loaded.rows.map((m) => m.messageId)).toEqual(['t2', 'p3', 't1']);
    expect(loaded.membersOf.get('p3')?.map((m) => m.messageId)).toEqual(['p1', 'p2', 'p3']);
  });

  it('keeps an edge album that already has its first photo', () => {
    const page = [text('t2', 'you'), photo('p2', 'me', tag(1, 2)), photo('p1', 'me', tag(0, 2))];
    const { rows, membersOf } = collapseMediaAlbums(page, undefined, { olderNotLoaded: true });
    expect(rows.map((m) => m.messageId)).toEqual(['t2', 'p2']);
    expect(membersOf.get('p2')?.map((m) => m.messageId)).toEqual(['p1', 'p2']);
  });

  it('draws whatever is there once the whole room is loaded', () => {
    // 방의 맨 처음까지 다 읽었으면 첫 장이 없어도(실패 등) 있는 것만 그린다 — 기다릴 쪽이 없다.
    const page = [text('t2', 'you'), photo('p3', 'me', tag(2))];
    expect(collapseMediaAlbums(page).rows.map((m) => m.messageId)).toEqual(['t2', 'p3']);
    expect(
      collapseMediaAlbums(page, undefined, { olderNotLoaded: false }).rows.map((m) => m.messageId),
    ).toEqual(['t2', 'p3']);
  });

  it('only looks at the oldest edge — a cut album in the middle is not touched', () => {
    const page = [
      photo('p3', 'me', tag(2)),
      text('t', 'you'),
      photo('q1', 'me', { id: 'al2', index: 0, count: 2 }),
    ];
    const { rows } = collapseMediaAlbums(page, undefined, { olderNotLoaded: true });
    expect(rows.map((m) => m.messageId)).toEqual(['p3', 't', 'q1']);
  });
});

describe('albumGridRows', () => {
  it.each([
    [2, [2]],
    [3, [3]],
    [4, [2, 2]],
    [5, [3, 2]],
    [6, [3, 3]],
    [7, [3, 2, 2]],
    [8, [3, 3, 2]],
    [9, [3, 3, 3]],
    [10, [3, 3, 2, 2]],
  ])('%i photos → %j', (count, rows) => {
    expect(albumGridRows(count)).toEqual(rows);
    expect(rows.reduce((a, b) => a + b, 0)).toBe(count);
  });
});

describe('albumGridChunks', () => {
  it('splits tiles row by row in picked order', () => {
    expect(albumGridChunks([1, 2, 3, 4, 5, 6, 7])).toEqual([
      [1, 2, 3],
      [4, 5],
      [6, 7],
    ]);
    expect(albumGridChunks([])).toEqual([]);
  });
});
