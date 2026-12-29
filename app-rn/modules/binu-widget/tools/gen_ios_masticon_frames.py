#!/usr/bin/env python3
"""마스티콘 벡터 프레임 · 미니게임 그림(안드로이드 drawable) → iOS 위젯용 Swift 사각형 목록.

안드로이드 프레임(`masticon_to_vector.py` 산출물)은 전부 `Mx,yhWvHh-Wz` 사각형의 모음이다.
iOS 위젯은 이 사각형을 SwiftUI `Shape` 로 그린다 — 어떤 크기에서도 픽셀이 또렷하고, 잠금화면
위젯처럼 단색으로 칠해야 하는 곳에서도 그대로 쓴다.

    python3 modules/binu-widget/tools/gen_ios_masticon_frames.py

손으로 고치지 말고 프레임을 바꾼 뒤 이 스크립트를 다시 돌린다.
"""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DRAWABLE = ROOT / "android/src/main/res/drawable"
OUT = ROOT.parents[1] / "targets/widget/MasticonFrames.swift"
GAME_OUT = ROOT.parents[1] / "targets/widget/GameSprites.swift"

# 미니게임 "버그 막기" 그림 — 뷰포트 8×8. 색은 원본 그대로(화면이 고른다).
SPRITES = {
    "bug": "game_bug",
    "boom": "game_boom",
    "shot": "game_shot",
    "arrowLeft": "game_arrow_left",
    "arrowRight": "game_arrow_right",
}

# Swift 이름 ← drawable 이름. 위젯은 정지 프레임만 쓴다(README 계약 3).
FRAMES = {
    "idleRight": "masticon_idle_r_0",
    "idleLeft": "masticon_idle_l_0",
    "sleep": "masticon_sleep_0",
    "sleepZ": "masticon_sleep_2",
    "alert": "masticon_wake_1",
    "awake": "masticon_wake_3",
}

RECT = re.compile(r"M([\d.]+),([\d.]+)h([\d.]+)v([\d.]+)h-([\d.]+)z")


def rects(name: str) -> list[tuple[float, float, float, float]]:
    xml = (DRAWABLE / f"{name}.xml").read_text(encoding="utf-8")
    paths = re.findall(r'android:pathData="([^"]*)"', xml)
    if len(paths) != 1:
        sys.exit(f"{name}: path 가 하나여야 한다 ({len(paths)})")
    data = paths[0]
    found = RECT.findall(data)
    if "".join(f"M{x},{y}h{w}v{h}h-{w2}z" for x, y, w, h, w2 in found) != data:
        sys.exit(f"{name}: 사각형이 아닌 경로가 있다")
    return [(float(x), float(y), float(w), float(h)) for x, y, w, h, _ in found]


def num(v: float) -> str:
    return str(int(v)) if v == int(v) else str(v)


def main() -> None:
    lines = [
        "// gen_ios_masticon_frames.py 가 만든 파일 — 손으로 고치지 않는다.",
        "// 원본: modules/binu-widget/android/src/main/res/drawable/masticon_*.xml (뷰포트 68×72)",
        "",
        "import CoreGraphics",
        "",
        "enum MasticonFrame: String, CaseIterable {",
    ]
    lines += [f"    case {key}" for key in FRAMES]
    lines += [
        "",
        "    static let viewport = CGSize(width: 68, height: 72)",
        "",
        "    var rects: [CGRect] {",
        "        switch self {",
    ]
    for key, name in FRAMES.items():
        body = ", ".join(
            f"CGRect(x: {num(x)}, y: {num(y)}, width: {num(w)}, height: {num(h)})" for x, y, w, h in rects(name)
        )
        lines.append(f"        case .{key}: return [{body}]")
    lines += ["        }", "    }", "}", ""]
    OUT.write_text("\n".join(lines), encoding="utf-8")
    print(f"wrote {OUT.relative_to(ROOT.parents[1])}")

    game = [
        "// gen_ios_masticon_frames.py 가 만든 파일 — 손으로 고치지 않는다.",
        "// 원본: modules/binu-widget/android/src/main/res/drawable/game_*.xml (뷰포트 8×8)",
        "",
        "import CoreGraphics",
        "",
        "enum GameSprite: String, CaseIterable {",
    ]
    game += [f"    case {key}" for key in SPRITES]
    game += [
        "",
        "    static let viewport = CGSize(width: 8, height: 8)",
        "",
        "    var rects: [CGRect] {",
        "        switch self {",
    ]
    for key, name in SPRITES.items():
        body = ", ".join(
            f"CGRect(x: {num(x)}, y: {num(y)}, width: {num(w)}, height: {num(h)})" for x, y, w, h in rects(name)
        )
        game.append(f"        case .{key}: return [{body}]")
    game += ["        }", "    }", "}", ""]
    GAME_OUT.write_text("\n".join(game), encoding="utf-8")
    print(f"wrote {GAME_OUT.relative_to(ROOT.parents[1])}")


if __name__ == "__main__":
    main()
