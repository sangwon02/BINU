"""채팅 게임 효과음(`assets/sounds/game_*.wav`)을 만든다 — 아케이드 느낌의 8비트 소리.

합성기는 앱 소리와 같은 것(`game_sounds_wav.py` 의 `synth` · `write`)을 쓴다 — 딸깍 방지 · 저역 통과 ·
크기 규칙이 같다. 아케이드 느낌을 내려고 사각파(펄스)와 **잡음**을 쓴다. 잡음은 이 파일이 합성기에
파형('noise')을 하나 더 얹는다 — 옛 게임기처럼 높이(Hz)마다 값을 새로 뽑는 계단 잡음이다.
  start : '띠리링' — 빠르게 올라가는 4음(시작).
  jump  : '뿅' — 사각파가 위로 미끄러진다(Run 점프).
  flap  : '퐁' — 더 짧고 가볍게(Ship 날갯짓).
  shot  : '뿅' — 레이저가 아래로 미끄러진다(Bug 총알 · 자주 나서 작게).
  pop   : '퍽' — 잡음 폭발(적 맞힘).
  star  : '띠링' — 두 음 위로(Tower 별을 먹을 때만).
  hurt  : '삐융' — 아래로 떨어지는 소리(목숨을 잃을 때).
  clear : '띠리리링' — 올라가는 짧은 음(Tower 다음 층).
  over  : '뿌우우웅' — 떨면서 아래로 + 잡음(끝).
  win   : '빠바바밤!' — 올라가는 팡파르(도전에서 이김 · 비김).
  lose  : '뿌 뿌 뿌우…' — 세 번 내려간다(도전에서 짐).

⚠️ 게임 음원을 따오거나 멜로디를 옮기지 않는다 — 아케이드 '느낌'만 살린 새 효과음이다.

사용(app-rn 에서):
  python3 -I tools/chat_game_sounds_wav.py assets/sounds
"""
import importlib.util
import os
import random
import sys

# -I 는 스크립트 폴더를 sys.path 에 넣지 않는다 — 옆 파일을 경로로 불러온다.
_spec = importlib.util.spec_from_file_location(
    "game_sounds_wav", os.path.join(os.path.dirname(os.path.abspath(__file__)), "game_sounds_wav.py")
)
_base = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_base)

# 계단 잡음 — 위상이 한 바퀴 돌 때마다 새 값. 시드를 고정해 매번 같은 파일이 나온다.
_rng = random.Random(0xB1A0)
_noise = {"value": 0.0, "last": 1.0}
_base_wave = _base.wave_value


def _wave_value(kind, phase):
    if kind != "noise":
        return _base_wave(kind, phase)
    if phase < _noise["last"]:
        _noise["value"] = _rng.uniform(-1.0, 1.0)
    _noise["last"] = phase
    return _noise["value"]


_base.wave_value = _wave_value

PEAK = 0.6

# 소리 조각: (시작 s, 길이 s, 파형, 시작 Hz, 끝 Hz, 크기, 감쇠/s, 떨림 Hz, 떨림 깊이)
C5, E5, G5 = 523.3, 659.3, 784.0
C6, E6, G6, B5 = 1046.5, 1318.5, 1568.0, 987.8
C7 = 2093.0
SOUNDS = {
    "game_start": [
        (0.000, 0.045, "pulse25", C6, C6, 1.0, 0.0, 0.0, 0.0),
        (0.045, 0.045, "pulse25", E6, E6, 1.0, 0.0, 0.0, 0.0),
        (0.090, 0.045, "pulse25", G6, G6, 1.0, 0.0, 0.0, 0.0),
        (0.135, 0.120, "pulse25", C7, C7, 1.0, 8.0, 0.0, 0.0),
    ],
    "game_jump": [(0.00, 0.110, "pulse25", 280.0, 950.0, 1.0, 6.0, 0.0, 0.0)],
    "game_flap": [(0.00, 0.055, "pulse25", 420.0, 820.0, 1.0, 12.0, 0.0, 0.0)],
    "game_shot": [(0.00, 0.070, "pulse12", 1900.0, 520.0, 1.0, 18.0, 0.0, 0.0)],
    "game_pop": [
        (0.00, 0.200, "noise", 6000.0, 700.0, 1.0, 14.0, 0.0, 0.0),
        (0.00, 0.060, "pulse50", 300.0, 90.0, 0.6, 20.0, 0.0, 0.0),
    ],
    "game_star": [
        (0.000, 0.055, "pulse50", B5, B5, 0.8, 0.0, 0.0, 0.0),
        (0.055, 0.180, "pulse50", E6, E6, 0.8, 10.0, 0.0, 0.0),
    ],
    "game_hurt": [
        (0.00, 0.260, "pulse25", 1200.0, 180.0, 1.0, 5.0, 24.0, 0.06),
        (0.02, 0.120, "noise", 3000.0, 600.0, 0.5, 14.0, 0.0, 0.0),
    ],
    "game_clear": [
        (0.000, 0.060, "pulse25", G5, G5, 0.9, 0.0, 0.0, 0.0),
        (0.060, 0.060, "pulse25", C6, C6, 0.9, 0.0, 0.0, 0.0),
        (0.120, 0.060, "pulse25", E6, E6, 0.9, 0.0, 0.0, 0.0),
        (0.180, 0.220, "pulse25", G6, G6, 1.0, 5.0, 0.0, 0.0),
    ],
    "game_over": [
        (0.00, 0.600, "pulse25", 880.0, 110.0, 1.0, 2.5, 18.0, 0.08),
        (0.45, 0.300, "noise", 1800.0, 300.0, 0.5, 8.0, 0.0, 0.0),
    ],
    "game_win": [
        (0.000, 0.070, "pulse25", C5, C5, 0.9, 0.0, 0.0, 0.0),
        (0.075, 0.070, "pulse25", E5, E5, 0.9, 0.0, 0.0, 0.0),
        (0.150, 0.070, "pulse25", G5, G5, 0.9, 0.0, 0.0, 0.0),
        (0.225, 0.070, "pulse25", C6, C6, 0.9, 0.0, 0.0, 0.0),
        (0.300, 0.070, "pulse25", E6, E6, 0.9, 0.0, 0.0, 0.0),
        (0.375, 0.380, "pulse25", G6, G6, 1.0, 3.0, 14.0, 0.015),
    ],
    "game_lose": [
        (0.00, 0.140, "pulse50", 392.0, 392.0, 1.0, 3.0, 0.0, 0.0),
        (0.18, 0.140, "pulse50", 370.0, 370.0, 1.0, 3.0, 0.0, 0.0),
        (0.36, 0.140, "pulse50", 349.2, 349.2, 1.0, 3.0, 0.0, 0.0),
        (0.54, 0.550, "pulse50", 330.0, 300.0, 1.0, 2.0, 7.0, 0.04),
    ],
}

if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("usage: python3 -I tools/chat_game_sounds_wav.py <out-dir>")
    for name, segments in SOUNDS.items():
        _base.write(os.path.join(sys.argv[1], name + ".wav"), _base.synth(PEAK, segments))
