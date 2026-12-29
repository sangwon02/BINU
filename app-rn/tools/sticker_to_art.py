"""이모티콘 그림(PNG, 검은 배경 픽셀 아트) → 앱이 그리는 칸 데이터(`sticker-art.ts`).

- 80×80 칸(한 칸 ≈ 5px)으로 읽는다. 몸통 블록(40px)은 8칸, 장식(땀 · ? · zzz · 음표)은 1~2칸.
- 배경을 뺀다(누끼): 테두리에서 이어진 검은 칸 = 바깥(투명). 몸 안쪽의 검은 칸(눈 · 입 · 눈물)은 'k'.
- 몸통과 떨어진 캐릭터 색 덩어리는 장식(part)으로 따로 떼어 움직일 수 있게 한다
  (가까운 조각은 한 장식으로 묶는다 — 'z' 하나 · '?' 하나).
- 몸 안쪽 검은 덩어리(hole)도 목록으로 낸다 — 눈 깜빡임 · 눈물에 쓴다.

사용(app-rn 에서):
  python -I tools/sticker_to_art.py assets/stickers tools/sticker-art-map.json > src/features/stickers/sticker-art.ts
손으로 고치지 않는다 — 그림이 바뀌면 다시 뽑는다.
"""
import json
import sys
from collections import deque

from PIL import Image

N = 80


def load(path):
    im = Image.open(path).convert("RGB")
    w, _ = im.size
    px = im.load()
    u = w / N
    grid = [[0] * N for _ in range(N)]  # 0 검정 · 1 캐릭터 색
    colors = {}
    for gy in range(N):
        for gx in range(N):
            x0 = int(gx * u + 1)
            x1 = max(x0 + 1, int((gx + 1) * u - 1))
            y0 = int(gy * u + 1)
            y1 = max(y0 + 1, int((gy + 1) * u - 1))
            tot = cnt = 0
            for yy in range(y0, y1):
                for xx in range(x0, x1):
                    c = px[xx, yy]
                    tot += max(c)
                    cnt += 1
                    if max(c) > 200:
                        colors[c] = colors.get(c, 0) + 1
            grid[gy][gx] = 1 if tot / cnt > 110 else 0
    color = max(colors, key=colors.get)
    return grid, "#%02X%02X%02X" % color


def components(grid, value):
    seen = [[False] * N for _ in range(N)]
    comps = []
    for y in range(N):
        for x in range(N):
            if grid[y][x] != value or seen[y][x]:
                continue
            q = deque([(x, y)])
            seen[y][x] = True
            cells = []
            while q:
                cx, cy = q.popleft()
                cells.append((cx, cy))
                for dx in (-1, 0, 1):
                    for dy in (-1, 0, 1):
                        nx, ny = cx + dx, cy + dy
                        if (dx or dy) and 0 <= nx < N and 0 <= ny < N:
                            if not seen[ny][nx] and grid[ny][nx] == value:
                                seen[ny][nx] = True
                                q.append((nx, ny))
            comps.append(cells)
    return comps


def bbox(cells):
    xs = [c[0] for c in cells]
    ys = [c[1] for c in cells]
    return min(xs), min(ys), max(xs), max(ys)


def group_close(comps, gap):
    """가까운 조각을 하나로 — bbox 사이가 gap 칸 이하면 묶는다."""
    groups = [list(c) for c in comps]
    changed = True
    while changed:
        changed = False
        for i in range(len(groups)):
            for j in range(i + 1, len(groups)):
                a, b = bbox(groups[i]), bbox(groups[j])
                if (
                    a[0] - gap <= b[2]
                    and b[0] - gap <= a[2]
                    and a[1] - gap <= b[3]
                    and b[1] - gap <= a[3]
                ):
                    groups[i] += groups.pop(j)
                    changed = True
                    break
            if changed:
                break
    return groups


def convert(path):
    grid, color = load(path)
    # 바깥 검정 = 테두리에서 이어진 검정(4방향).
    outside = [[False] * N for _ in range(N)]
    q = deque()
    for i in range(N):
        for x, y in ((i, 0), (i, N - 1), (0, i), (N - 1, i)):
            if grid[y][x] == 0 and not outside[y][x]:
                outside[y][x] = True
                q.append((x, y))
    while q:
        x, y = q.popleft()
        for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            nx, ny = x + dx, y + dy
            if 0 <= nx < N and 0 <= ny < N and grid[ny][nx] == 0 and not outside[ny][nx]:
                outside[ny][nx] = True
                q.append((nx, ny))
    fills = components(grid, 1)
    fills.sort(key=len, reverse=True)
    body = set(fills[0])
    parts = group_close(fills[1:], 3)
    part_boxes = [bbox(p) for p in parts]
    inner = [[1 if grid[y][x] == 0 and not outside[y][x] else 0 for x in range(N)] for y in range(N)]

    def in_part_box(x, y):
        return any(b[0] <= x <= b[2] and b[1] <= y <= b[3] for b in part_boxes)

    # 장식 안의 빈칸(음표 · ? 사이)은 몸통 구멍이 아니다 — 장식이 움직이면 같이 가는 투명 칸이다.
    for y in range(N):
        for x in range(N):
            if inner[y][x] and in_part_box(x, y):
                inner[y][x] = 0
    holes = components(inner, 1)
    rows = []
    for y in range(N):
        rows.append("".join("#" if (x, y) in body else ("k" if inner[y][x] else ".") for x in range(N)))
    out_parts = []
    for p in sorted(parts, key=lambda c: (bbox(c)[0], bbox(c)[1])):
        x0, y0, x1, y1 = bbox(p)
        s = set(p)
        prow = ["".join("#" if (x, y) in s else "." for x in range(x0, x1 + 1)) for y in range(y0, y1 + 1)]
        out_parts.append({"x": x0, "y": y0, "rows": prow})
    out_holes = []
    for h in sorted(holes, key=lambda c: (bbox(c)[1], bbox(c)[0])):
        x0, y0, x1, y1 = bbox(h)
        out_holes.append({"x": x0, "y": y0, "w": x1 - x0 + 1, "h": y1 - y0 + 1, "n": len(h)})
    return {"color": color, "body": rows, "parts": out_parts, "holes": out_holes}


HEADER = """// tools/sticker_to_art.py 가 만든 파일 — 손으로 고치지 않는다.
// 그림(assets/stickers/*.png)을 80×80 칸으로 읽어 배경을 뺀 것. `#` 캐릭터 색 · `k` 몸 안 검정 · `.` 투명.

export interface StickerArtPart {
  x: number;
  y: number;
  rows: readonly string[];
}

export interface StickerArtHole {
  x: number;
  y: number;
  w: number;
  h: number;
  /** 칸 수. */
  n: number;
}

export interface StickerArt {
  color: string;
  body: readonly string[];
  /** 몸통과 떨어진 장식(땀 · ? · zzz · 음표) — 왼쪽부터. */
  parts: readonly StickerArtPart[];
  /** 몸 안쪽 검은 덩어리(눈 · 입 · 눈물) — 위에서부터. */
  holes: readonly StickerArtHole[];
}

export const STICKER_ART_GRID = %d;

// prettier-ignore
export const STICKER_ART: Record<string, StickerArt> = """


def main():
    folder = sys.argv[1]
    with open(sys.argv[2], encoding="utf-8") as f:
        mapping = json.load(f)
    out = {key: convert(f"{folder}/{fname}") for key, fname in mapping.items()}
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stdout.write(HEADER % N + json.dumps(out, ensure_ascii=False, indent=2) + ";\n")


if __name__ == "__main__":
    main()
