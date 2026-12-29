#!/usr/bin/env python3
"""앱 설정의 마스티콘 9종(가림 무늬) → iOS 위젯용 Swift 사각형 목록.

정본은 앱의 `src/features/chats/veil-masticon-art.ts`(그림) · `veil-masticon.ts`(색)다. 위젯은 사용자가
설정에서 고른 캐릭터를 그대로 그린다(2026-10-31 위젯 시안). 첫 모습(frames[0]) 한 장만 쓴다 — 위젯은
프레임 애니메이션을 못 한다.

칠한 칸을 줄마다 이어진 덩어리로 묶고, 그림이 있는 칸만 남기도록 잘라 낸다(뷰포트 = 잘라 낸 크기).
9종의 격자 크기가 달라(라임 32칸 · 나머지 40칸) 칸 단위가 아니라 **시안 1픽셀** 단위로 맞춘다.

    python3 modules/binu-widget/tools/gen_ios_masticon_characters.py

손으로 고치지 말고 그림을 바꾼 뒤 이 스크립트를 다시 돌린다.
"""
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
ART = ROOT / "src/features/chats/veil-masticon-art.ts"
COLORS = ROOT / "src/features/chats/veil-masticon.ts"
OUT = ROOT / "targets/widget/MasticonCharacters.swift"

DEFAULT_PIXEL = 4


def parse_art(src: str) -> dict:
    body = src[src.index("export const MASTICON_ART"):]
    out = {}
    for m in re.finditer(r"^  (\w+): \{\n(.*?)^  \},", body, re.S | re.M):
        name, block = m.group(1), m.group(2)
        pixel = re.search(r"pixel: (\d+)", block)
        frames = block[block.index("frames: [") :]
        first = frames[frames.index("[", len("frames: [")) :]
        first = first[: first.index("]")]
        rows = re.findall(r"'([.#]+)'", first)
        out[name] = (int(pixel.group(1)) if pixel else DEFAULT_PIXEL, rows)
    return out


def parse_colors(src: str) -> dict:
    block = src[src.index("export const MASTICON_COLOR") :]
    block = block[: block.index("};")]
    return dict(re.findall(r"(\w+): '#([0-9A-Fa-f]{6})'", block))


def rects(rows: list[str]) -> tuple[list[tuple[int, int, int, int]], int, int]:
    filled = [(x, y) for y, row in enumerate(rows) for x, ch in enumerate(row) if ch == "#"]
    x0 = min(x for x, _ in filled)
    y0 = min(y for _, y in filled)
    x1 = max(x for x, _ in filled) + 1
    y1 = max(y for _, y in filled) + 1
    out = []
    for y, row in enumerate(rows):
        for m in re.finditer(r"#+", row):
            out.append((m.start() - x0, y - y0, len(m.group(0)), 1))
    return out, x1 - x0, y1 - y0


def fmt(n: float) -> str:
    return str(int(n)) if n == int(n) else f"{n:g}"


def main() -> None:
    art = parse_art(ART.read_text(encoding="utf-8"))
    colors = parse_colors(COLORS.read_text(encoding="utf-8"))
    assert set(art) == set(colors), (sorted(art), sorted(colors))

    lines = [
        "// gen_ios_masticon_characters.py 가 만든 파일 — 손으로 고치지 않는다.",
        "// 원본: src/features/chats/veil-masticon-art.ts (frames[0]) · veil-masticon.ts (색)",
        "",
        "import CoreGraphics",
        "",
        "enum MasticonCharacter: String, CaseIterable {",
    ]
    for name in art:
        lines.append(f"    case {name}")
    lines += ["", "    /// 잘라 낸 그림 크기(시안 1픽셀 = 1).", "    var viewport: CGSize {", "        switch self {"]
    shapes = {}
    for name, (pixel, rows) in art.items():
        rs, w, h = rects(rows)
        shapes[name] = (pixel, rs)
        lines.append(f"        case .{name}: return CGSize(width: {fmt(w / pixel)}, height: {fmt(h / pixel)})")
    lines += ["        }", "    }", "", "    var hex: UInt32 {", "        switch self {"]
    for name in art:
        lines.append(f"        case .{name}: return 0x{colors[name].upper()}")
    lines += ["        }", "    }", "", "    var rects: [CGRect] {", "        switch self {"]
    for name, (pixel, rs) in shapes.items():
        items = ", ".join(
            f"CGRect(x: {fmt(x / pixel)}, y: {fmt(y / pixel)}, width: {fmt(w / pixel)}, height: {fmt(h / pixel)})"
            for x, y, w, h in rs
        )
        lines.append(f"        case .{name}: return [{items}]")
    lines += ["        }", "    }", "}", ""]
    OUT.write_text("\n".join(lines), encoding="utf-8")
    print(f"wrote {OUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
