"""마스티콘 GIF → Android VectorDrawable 프레임.

받은 GIF 는 메신저를 거치며 재압축돼 경계가 번져 있고(두 색이던 것이 수백 색), 프레임마다
캐릭터가 반 칸씩 움직인다. 그대로 PNG 로 넣으면 위젯에서 흐릿하게 보인다. 그래서 원본 픽셀
격자를 되찾아 칸 단위 사각형으로 다시 그린다 — 벡터라 위젯 크기와 무관하게 선명하다.

격자: 몸통 8칸 = 372px → 한 칸 46.5px. "!" · "z" · 감은 눈은 칸보다 가늘어서 그 1/8
(약 5.8px)을 단위로 잡는다. 모든 GIF 가 같은 480×480 캔버스 · 같은 원점이라, 단위 격자를
캔버스 전체에 한 번 깔고 모든 프레임을 **같은 viewport** 로 자른다 — 모션 세트를 바꿔 끼워도
캐릭터가 튀지 않는다.

    python -I tools/masticon_to_vector.py <GIF 폴더> <res/drawable 출력 폴더> [--ts <TS 출력 파일>]

`--ts` 를 주면 같은 프레임을 react-native-svg 용 TS 모듈로도 쓴다 — 앱 안 이스터에그
"점프점프"(`src/features/jumpjump/`)가 위젯과 똑같은 마스티콘을 그린다. 두 출력은 같은 격자 ·
같은 viewport 에서 나오므로 모양이 어긋날 수 없다.
"""

import os
import sys

from PIL import Image, ImageSequence

UNIT = 46.5 / 8
X0 = 54 - 8 * UNIT  # 몸통 왼쪽 끝(54px)이 단위 경계에 오도록
Y0 = 62 - 10 * UNIT  # 서 있는 프레임의 귀 끝(62px)이 단위 경계에 오도록
COVER = 0.45  # 단위 칸의 이 비율 이상이 켜져 있으면 채운다

# (원본 파일, 출력 이름 접두) — 원본 이름은 받은 그대로라 의미를 여기서 붙인다.
SOURCES = [
    ("KakaoTalk_20261021_001457888_01.gif", "masticon_idle_l"),
    ("KakaoTalk_20261021_001518824_01.gif", "masticon_idle_r"),
    ("KakaoTalk_20261021_001518824.gif", "masticon_sink"),
    ("KakaoTalk_20261021_001525908_01.gif", "masticon_sleep"),
    ("KakaoTalk_20261021_001525908.gif", "masticon_wake"),
]

# 앱(`--ts`)에만 쓰는 프레임 — 위젯 drawable 은 만들지 않는다. viewport 는 위 SOURCES 로만 정해서,
# 여기 프레임을 더해도 위젯 그림이 한 칸도 움직이지 않는다(넘치면 실패시킨다).
TS_ONLY_SOURCES = [
    # 왼쪽을 보며 눈을 가늘게 뜨고 가라앉기 — 내 메시지를 왼쪽으로 끌고 온 뒤 쏙 들어갈 때.
    ("KakaoTalk_20261021_001457888.gif", "masticon_sink_l"),
]


def is_on(rgb):
    r, g, b = rgb
    return g > 120 and r > 100


def frame_cells(frame):
    """단위 격자로 양자화한 켜진 칸 집합 {(col, row)}."""
    f = frame.convert("RGB")
    w, h = f.size
    px = f.load()
    cols = int((w - X0) // UNIT) + 1
    rows = int((h - Y0) // UNIT) + 1
    cells = set()
    for r in range(rows):
        for c in range(cols):
            x_a, x_b = X0 + c * UNIT, X0 + (c + 1) * UNIT
            y_a, y_b = Y0 + r * UNIT, Y0 + (r + 1) * UNIT
            total = on = 0
            for y in range(max(0, int(y_a + 0.5)), min(h, int(y_b + 0.5))):
                for x in range(max(0, int(x_a + 0.5)), min(w, int(x_b + 0.5))):
                    total += 1
                    on += is_on(px[x, y])
            if total and on / total >= COVER:
                cells.add((c, r))
    return cells


def path_data(cells, ox, oy):
    """행마다 이어진 칸을 가로 막대로 묶고, 같은 막대가 이어지는 행은 세로로 합친다."""
    bars = []  # (row, start, length)
    for r in sorted({r for _, r in cells}):
        row = sorted(c for c, rr in cells if rr == r)
        start = prev = row[0]
        for c in row[1:] + [None]:
            if c is not None and c == prev + 1:
                prev = c
                continue
            bars.append((r, start, prev - start + 1))
            if c is not None:
                start = prev = c
    rects = []  # [x, y, w, h]
    open_rects = {}
    for r, start, length in bars:
        key = (start, length)
        rect = open_rects.get(key)
        if rect is not None and rect[1] + rect[3] == r:
            rect[3] += 1
        else:
            rect = [start, r, length, 1]
            rects.append(rect)
            open_rects[key] = rect
    return "".join(f"M{x - ox},{y - oy}h{w}v{h}h{-w}z" for x, y, w, h in rects)


def main():
    src_dir, out_dir = sys.argv[1], sys.argv[2]
    ts_out = sys.argv[sys.argv.index("--ts") + 1] if "--ts" in sys.argv else None
    frames = {}
    for name, prefix in SOURCES:
        im = Image.open(os.path.join(src_dir, name))
        frames[prefix] = [frame_cells(f) for f in ImageSequence.Iterator(im)]
    every = [c for seq in frames.values() for cells in seq for c in cells]
    ox, oy = min(c for c, _ in every), min(r for _, r in every)
    vw = max(c for c, _ in every) - ox + 1
    vh = max(r for _, r in every) - oy + 1
    os.makedirs(out_dir, exist_ok=True)
    for prefix, seq in frames.items():
        for i, cells in enumerate(seq):
            d = path_data(cells, ox, oy)
            # 빈 프레임(다 숨은 장면)도 path 가 하나는 있어야 한다 — VectorDrawable 은 path 가
            # 없으면 "no path defined" 로 inflate 를 거부하고, 위젯 전체가 "로드할 수 없음" 이 된다.
            if d:
                path = f'    <path android:fillColor="@color/masticon_lime" android:pathData="{d}" />\n'
            else:
                path = '    <path android:fillColor="#00000000" android:pathData="M0,0h1v1h-1z" />\n'
            xml = (
                '<?xml version="1.0" encoding="utf-8"?>\n'
                "<!-- masticon_to_vector.py 가 만든 파일 — 손으로 고치지 않는다. -->\n"
                '<vector xmlns:android="http://schemas.android.com/apk/res/android"\n'
                f'    android:width="{vw}dp"\n'
                f'    android:height="{vh}dp"\n'
                f'    android:viewportWidth="{vw}"\n'
                f'    android:viewportHeight="{vh}">\n'
                f"{path}"
                "</vector>\n"
            )
            with open(os.path.join(out_dir, f"{prefix}_{i}.xml"), "w", encoding="utf-8", newline="\n") as fh:
                fh.write(xml)
        print(prefix, len(seq), "frames")
    print("viewport", vw, vh)
    if ts_out:
        for name, prefix in TS_ONLY_SOURCES:
            im = Image.open(os.path.join(src_dir, name))
            seq = [frame_cells(f) for f in ImageSequence.Iterator(im)]
            for cells in seq:
                for c, r in cells:
                    if not (0 <= c - ox < vw and 0 <= r - oy < vh):
                        sys.exit(f"{prefix}: 칸 {(c, r)} 이 viewport 밖 — 위젯 viewport 를 바꾸지 않는다")
            frames[prefix] = seq
            print(prefix, len(seq), "frames (ts only)")
        write_ts(ts_out, frames, ox, oy, vw, vh)


def write_ts(path, frames, ox, oy, vw, vh):
    lines = [
        "// masticon_to_vector.py --ts 가 만든 파일 — 손으로 고치지 않는다.",
        "// 위젯 drawable(masticon_*.xml)과 같은 격자 · 같은 viewport 다.",
        "",
        f"export const MASTICON_VIEWPORT = {{ width: {vw}, height: {vh} }} as const;",
        "",
        "/** 프레임 이름(`idle_l_0` · `sink_3` …) → SVG path. 빈 프레임은 빈 문자열. */",
        "export const MASTICON_FRAMES = {",
    ]
    for prefix, seq in frames.items():
        short = prefix.replace("masticon_", "")
        for i, cells in enumerate(seq):
            lines.append(f"  {short}_{i}: '{path_data(cells, ox, oy)}',")
    lines += ["} as const;", "", "export type MasticonFrame = keyof typeof MASTICON_FRAMES;", ""]
    with open(path, "w", encoding="utf-8", newline="\n") as fh:
        fh.write("\n".join(lines))
    print("ts", path)


if __name__ == "__main__":
    main()
