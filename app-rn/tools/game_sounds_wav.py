"""앱 소리 6개(`assets/sounds/binu_sound_{1..6}.wav`)를 만든다 — 8비트 '뿅뿅' 1번 ~ 6번.

설정의 '알림'(2026-10-30)에서 **알림음 · 보낼 때 소리 · 받을 때 소리**를 각각 이 여섯 중에서 고른다
(기본은 모두 1번). 고전 아케이드 세 갈래(인베이더 · 갤러그 · 너구리)의 긴 소리와 짧은 소리다:
  1번 인베이더(긴) : 낮게 '둥 둥' 두 번 + 레이저 '퓨웅'(아래로 미끄러진다).
  2번 갤러그(긴)   : 빠르게 올라가는 '띠리링' + 떨리는 비행음.
  3번 너구리(긴)   : 통통 튀는 '뾰잉 뾰잉'(위로 미끄러진다 · 부드러운 삼각파).
  4번 인베이더(짧은): 짧은 '퓽'.
  5번 갤러그(짧은)  : '삑삑'.
  6번 너구리(짧은)  : 짧은 '뾰잉'.

⚠️ 게임 음원을 따오거나 멜로디를 옮기지 않는다 — 고전 아케이드 '느낌'만 살린 **새 효과음**을 표준
라이브러리(wave · struct · math)로 직접 합성한다.

공통: 모노 16비트 · 44100Hz · 최고 크기 0.6. 알림으로 울릴 때는 기기 알림 볼륨이 크기를 정하고, 앱
안에서 보낼 때 · 받을 때는 앱이 재생 볼륨을 작게 곱한다(`send-sound.ts`). 소리 조각마다 앞 3ms 는
서서히 켜고 끝 10ms 는 0 까지 내려 딸깍 소리가 없다. 사각파의 쨍한 고음은 1차 저역 통과(약 6kHz)로
살짝 깎는다. 폰 스피커는 300Hz 아래가 거의 안 나므로 '낮은' 음도 그 위에 둔다.

파일 이름은 바꾸지 않는다 — 서버(push.py `ios_alert_sound` · 안드로이드 채널)와 앱이 이 이름으로
찾는다(안드로이드 리소스 이름 규칙상 소문자 · 숫자 · 밑줄만, 첫 글자는 영문).

사용(app-rn 에서):
  python3 -I tools/game_sounds_wav.py assets/sounds
소리를 바꾸려면 아래 SOUNDS 를 고치고 다시 뽑는다 — wav 를 손으로 고치지 않는다.
"""
import math
import os
import struct
import sys
import wave

SAMPLE_RATE = 44100
LOWPASS_HZ = 6000.0
ATTACK_S = 0.003
RELEASE_S = 0.010
PEAK = 0.6

# 소리 조각: (시작 s, 길이 s, 파형, 시작 Hz, 끝 Hz, 크기, 감쇠/s, 떨림 Hz, 떨림 깊이(비율))
#   파형 — 'pulse12' · 'pulse25' · 'pulse50' 사각파(듀티), 'tri' 삼각파, 'soft' 삼각파 70% + 사각파 30%.
#   시작 → 끝 Hz 는 지수로 미끄러진다(귀에 고르게 들린다). 같으면 한 음.
SOUNDS = {
    # 1번 인베이더(긴)
    "binu_sound_1": (
        PEAK,
        [
            (0.00, 0.075, "pulse50", 196.0, 196.0, 1.0, 8.0, 0.0, 0.0),
            (0.11, 0.075, "pulse50", 174.6, 174.6, 1.0, 8.0, 0.0, 0.0),
            (0.22, 0.200, "pulse12", 1600.0, 260.0, 0.85, 4.0, 0.0, 0.0),
        ],
    ),
    # 4번 인베이더(짧은)
    "binu_sound_4": (
        PEAK,
        [(0.00, 0.090, "pulse12", 1500.0, 420.0, 1.0, 14.0, 0.0, 0.0)],
    ),
    # 2번 갤러그(긴)
    "binu_sound_2": (
        PEAK,
        [
            (0.000, 0.045, "pulse25", 880.0, 880.0, 1.0, 0.0, 0.0, 0.0),
            (0.045, 0.045, "pulse25", 1108.7, 1108.7, 1.0, 0.0, 0.0, 0.0),
            (0.090, 0.045, "pulse25", 1318.5, 1318.5, 1.0, 0.0, 0.0, 0.0),
            (0.135, 0.200, "pulse25", 1760.0, 1640.0, 0.9, 6.0, 18.0, 0.05),
        ],
    ),
    # 5번 갤러그(짧은)
    "binu_sound_5": (
        PEAK,
        [
            (0.000, 0.030, "pulse25", 1760.0, 1760.0, 1.0, 10.0, 0.0, 0.0),
            (0.055, 0.035, "pulse25", 2093.0, 2093.0, 1.0, 10.0, 0.0, 0.0),
        ],
    ),
    # 3번 너구리(긴)
    "binu_sound_3": (
        PEAK,
        [
            (0.00, 0.140, "soft", 330.0, 990.0, 1.0, 5.0, 9.0, 0.02),
            (0.18, 0.180, "soft", 440.0, 1320.0, 1.0, 5.0, 9.0, 0.02),
        ],
    ),
    # 6번 너구리(짧은)
    "binu_sound_6": (
        PEAK,
        [(0.00, 0.090, "soft", 400.0, 1100.0, 1.0, 10.0, 0.0, 0.0)],
    ),
}


def wave_value(kind, phase):
    if kind.startswith("pulse"):
        duty = {"pulse12": 0.125, "pulse25": 0.25, "pulse50": 0.5}[kind]
        # 위 · 아래 높이를 듀티에 맞춰 평균이 0 이 되게 한다(직류 없음 — 시작 · 끝에 딸깍이 없다).
        return (1.0 - duty) if phase < duty else -duty
    tri = 4.0 * abs(phase - 0.5) - 1.0
    if kind == "tri":
        return tri
    if kind == "soft":
        pulse = 0.5 if phase < 0.5 else -0.5
        return 0.7 * tri + 0.3 * pulse
    raise ValueError(kind)


def segment_samples(seg):
    _start, dur, kind, f0, f1, vol, decay, vib_hz, vib_depth = seg
    n = int(SAMPLE_RATE * dur)
    phase = 0.0
    out = []
    for i in range(n):
        t = i / SAMPLE_RATE
        x = t / dur
        freq = f0 * (f1 / f0) ** x if f0 != f1 else f0
        if vib_hz > 0:
            freq *= 1.0 + vib_depth * math.sin(2.0 * math.pi * vib_hz * t)
        phase = (phase + freq / SAMPLE_RATE) % 1.0
        env = vol * math.exp(-decay * t)
        if t < ATTACK_S:
            env *= t / ATTACK_S
        remaining = dur - t
        if remaining < RELEASE_S:
            env *= max(0.0, remaining / RELEASE_S)
        out.append(wave_value(kind, phase) * env)
    return out


def synth(peak, segments):
    total = max(int(SAMPLE_RATE * (s[0] + s[1])) for s in segments) + 1
    mix = [0.0] * total
    for seg in segments:
        offset = int(SAMPLE_RATE * seg[0])
        for i, v in enumerate(segment_samples(seg)):
            mix[offset + i] += v
    alpha = 1.0 - math.exp(-2.0 * math.pi * LOWPASS_HZ / SAMPLE_RATE)
    filtered = 0.0
    out = []
    for v in mix:
        filtered += alpha * (v - filtered)
        out.append(filtered)
    # 최고점을 peak 에 맞춘다.
    top = max(abs(s) for s in out)
    scale = peak / top if top > 0 else 0.0
    out = [s * scale for s in out]
    out[0] = 0.0
    out[-1] = 0.0
    return out


def write(path, samples):
    with wave.open(path, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SAMPLE_RATE)
        w.writeframes(
            b"".join(struct.pack("<h", int(round(max(-1.0, min(1.0, s)) * 32767))) for s in samples)
        )


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("usage: python3 -I tools/game_sounds_wav.py <out-dir>")
    for name, (peak, segments) in SOUNDS.items():
        write(os.path.join(sys.argv[1], name + ".wav"), synth(peak, segments))
