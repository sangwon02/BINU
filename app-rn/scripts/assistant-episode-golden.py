"""에피소드 형식 골든 — 학습 쪽 Python(`agent/session.py` EpisodeSession · apply_ep · trim · render_student_v2)으로
합성 대화를 재생해 앱(TS)의 `episode-replay.test.ts` 가 바이트까지 같은지 볼 값을 만든다.

    BINU_AI_SRC=/path/to/ai/workspace/src py -3 -B scripts/assistant-episode-golden.py

출력: __tests__/features/assistant/fixtures/episode.golden.json  (CI 는 Python 없이 이 파일로 시험한다)

- 대화는 모두 합성이다(실제 대화 · 데이터셋을 읽지 않는다). 시각은 +09:00 이 붙은 ISO 문자열로 쓴다 — 시간대 없는
  ISO 는 JS 가 지역 시각으로 읽어 CI(UTC)에서 값이 달라진다.
- 원본 소스는 고치지 않는다. 판정 적용 결과 전체(app1 출력의 목적지 · 약속 번호)와 대화 끝의 기억은 모듈 전역
  `apply_ep` · `RoomMemory` 를 이 프로세스 안에서만 감싸서 읽는다.
- 원본 해시가 앱의 계약 사본(`contract-version.json`)과 다르면 쓰지 않는다 — 골든과 계약이 같은 Python 에서 나와야
  한다(`scripts/sync-ai-contract.mjs` 를 먼저).
- `i` 에 bool · 실수는 쓰지 않는다. Python 은 `False == 0` 이고 `1.0` 을 거부하지만 JS JSON 은 둘을 구별하지 않는다.
"""
import sys

sys.dont_write_bytecode = True      # 원본 폴더(읽기 전용)에 __pycache__ 를 만들지 않는다

import hashlib  # noqa: E402
import json  # noqa: E402
import os  # noqa: E402
from datetime import datetime, timedelta, timezone  # noqa: E402
from pathlib import Path  # noqa: E402

APP = Path(__file__).resolve().parents[1]
FIX = APP / "__tests__" / "features" / "assistant" / "fixtures"
CONTRACT = APP / "src" / "features" / "assistant" / "contract" / "contract-version.json"
if not os.environ.get("BINU_AI_SRC"):
    sys.exit("BINU_AI_SRC 로 학습 쪽 src 폴더를 지정한다 (예: .../BINU/ai/workspace/src)")
SRC = Path(os.environ["BINU_AI_SRC"]).resolve()
sys.path.insert(0, str(SRC))

import agent.session as S  # noqa: E402
from agent.session import apply_ep, parse_ts, render_student_v2, replay, trim  # noqa: E402
from agent.state import RoomMemory  # noqa: E402

HASHED = ["rules/rules.json", "rules/rules_test.json", "agent/session.py", "agent/state.py", "agent/router.py",
          "rules/engine.py"]

KST = timezone(timedelta(hours=9))
T0 = datetime(2026, 11, 6, 21, 0, tzinfo=KST)
I0 = {"i": 0, "r": "nothing_to_flag"}


# ---------------------------------------------------------------- 계약 확인

def lf_sha256(path):
    return hashlib.sha256(path.read_bytes().replace(b"\r\n", b"\n")).hexdigest()


def check_contract():
    want = json.loads(CONTRACT.read_text(encoding="utf-8"))
    rules = json.loads((SRC / "rules" / "rules.json").read_text(encoding="utf-8"))
    if rules["version"] != want["rules"]:
        sys.exit(f"rules {rules['version']} != 앱 계약 {want['rules']} — sync-ai-contract.mjs 를 먼저")
    sources = {}
    for f in HASHED:
        got = lf_sha256(SRC / f)
        if want["sources"].get(f) != got:
            sys.exit(f"{f} 해시가 앱 계약 사본과 다르다 — sync-ai-contract.mjs 를 먼저")
        sources[f] = got
    return rules["version"], sources


# ---------------------------------------------------------------- 계측 (이 프로세스 안에서만)

MEMS = []
APPLIED = []
_apply_ep = S.apply_ep


class TracedMemory(RoomMemory):
    """EpisodeSession.steps 가 만드는 기억 — 대화 끝의 기억을 읽으려고 남긴다."""

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        MEMS.append(self)


def traced_apply_ep(mem, label, info, msgs, target_id, ts):
    outputs, rejects, reason, after = _apply_ep(mem, label, info, msgs, target_id, ts)
    APPLIED.append({"outputs": [{**o, "ts": ms(o["ts"])} for o in outputs], "rejects": list(rejects),
                    "reason": reason})
    return outputs, rejects, reason, after


S.RoomMemory = TracedMemory
S.apply_ep = traced_apply_ep


# ---------------------------------------------------------------- 변환

def ms(t):
    return int(t.timestamp() * 1000) if t else None


def mem_dict_json(d):
    """RoomMemory.to_dict() → 앱 RoomMemoryJSON (시각은 epoch ms, 실행기 판 표시는 뺀다)."""
    d = dict(d)
    d.pop("executor", None)
    d["plan"] = {**d["plan"], "ts": ms(parse_ts(d["plan"]["ts"]))} if d["plan"] else None
    d["places"] = [{**p, "ts": ms(parse_ts(p["ts"]))} for p in d["places"]]
    return d


def mem_json(mem):
    return mem_dict_json(mem.to_dict())


def info_json(info):
    return {**info, "line_ids": [[k, mid] for k, mid in info["line_ids"].items()],
            "room": [list(r) for r in info["room"]]}


# ---------------------------------------------------------------- 대화 만들기 (selftest.py 와 같은 꼴)

def conv(rows, cid, speakers=2, ts=True, step=1):
    """rows: (보낸 사람, 원문) 또는 (보낸 사람, 원문, 분). 분이 없으면 앞 메시지 + step 분."""
    msgs, t = [], T0
    for i, r in enumerate(rows):
        t = T0 + timedelta(minutes=r[2]) if len(r) > 2 else t + timedelta(minutes=step)
        msgs.append({"id": i, "sender": r[0], "text": r[1], "ts": t.isoformat() if ts else None})
    return {"conv_id": cid, "speakers": speakers, "messages": msgs}


def sch(p, intent, **slots):
    return {"i": 1, "p": p, "t": [{"n": "sch", "in": intent, **slots}]}


def app1(tr, dst, p="same"):
    return {"i": 1, "p": p, "t": [{"n": "app1", "tr": tr, "dst": dst}]}


def scenarios():
    out = []

    def add(note, c, labels, default=None):
        out.append((note, c, labels, default))

    # --- selftest.py 에서 옮긴 것 ------------------------------------------------
    c = conv([("me", "충장로 갔다 왔어", 0), ("me", "토요일에 무등산 갈래?", 190), ("peer", "날씨 보고 정하자", 191),
              ("me", "ㅇㅋ", 192)] + [("me", f"게임 얘기 {k}", 193 + k) for k in range(8)] +
             [("peer", "비 안 온대 9시 어때?", 820), ("me", "좋아 무등산 입구에서 봐", 821)], "settle_idle")
    add("이탈 10줄 뒤 다시 열고 합의 + 장소(E1)", c, {
        1: sch("new", "propose", d=["토요일", "m1"], l=["무등산", "m1"]), 3: {"i": 0, "r": "vague_plan"},
        12: sch("same", "propose", h=["9시", "m1"]),
        13: {"i": 1, "p": "same", "t": [{"n": "sch", "in": "confirm", "d": ["토요일", "mem"], "h": ["9시", "m1"],
                                         "l": ["무등산 입구", "m2"]},
                                        {"n": "app1", "tr": "confirm", "dst": ["무등산 입구", "m2"]}]}})

    c = conv([("peer", "금요일 6시 강남역 어때?"), ("me", "금욜은 안돼 토욜은?"), ("peer", "토요일은 나도 안 돼"),
              ("peer", "그럼 담주 월요일?"), ("me", "ㅇㅇ")], "reject_counter")
    add("거절 → 역제안 → 합의(여러 줄 협의)", c, {
        0: sch("new", "propose", d=["금요일", "m1"], h=["6시", "m1"], l=["강남역", "m1"]),
        1: sch("same", "propose", d=["토욜", "m2"]), 2: sch("same", "cancel"),
        3: sch("same", "propose", d=["담주 월요일", "m4"]),
        4: sch("same", "confirm", d=["담주 월요일", "m4"], h=["6시", "m1"], l=["강남역", "m1"])})

    c = conv([("peer", "토요일 저녁 6시 을지로 어때?"), ("me", "좋아 그때 봐"), ("peer", "미안 7시로 미뤄도 돼?"),
              ("me", "7시는 좀 어려워 7시 반은?"), ("peer", "ㅇㅋ 7시 반에 봐")], "reschedule_agree")
    conf = {"n": "sch", "in": "confirm", "d": ["토요일", "m1"], "h": ["저녁 6시", "m1"], "l": ["을지로", "m1"]}
    add("합의 → 변경 협의 → 변경에 동의", c, {
        0: sch("new", "propose", d=["토요일", "m1"], h=["저녁 6시", "m1"], l=["을지로", "m1"]),
        1: {"i": 1, "p": "same", "t": [conf, {"n": "app1", "tr": "confirm", "dst": ["을지로", "m1"]}]},
        2: sch("same", "reschedule", h=["7시", "m3"]), 3: sch("same", "propose", h=["7시 반", "m4"]),
        4: {"i": 1, "p": "same", "t": [{**conf, "h": ["7시 반", "m5"]},
                                       {"n": "app1", "tr": "confirm", "dst": ["을지로", "m1"]}]}})

    c = conv([("me", "내일 3시에 일어나야 돼"), ("peer", "왜?")], "false_open_time")
    add("첫 판정이 time_expression · 약속 없음 → false_open", c, {0: {"i": 0, "r": "time_expression"}})
    for r in ("vague_plan", "question_only", "not_attending"):
        add(f"{r} 는 열어 둠", conv([("me", "내일 3시에 일어나야 돼"), ("peer", "왜?")], f"keep_open_{r}"),
            {0: {"i": 0, "r": r}})

    c = conv([("peer", "엄마 토요일 3시에 병원 가신대"), ("peer", "너가 모시고 갈 수 있어?"),
              ("me", "알겠어 내가 모시고 갈게")], "third_party")
    add("남의 일정 뒤 동의는 ep.open, confirm p=new → settled", c, {
        0: {"i": 0, "r": "not_attending"},
        2: {"i": 1, "p": "new", "t": [{"n": "sch", "in": "confirm", "d": ["토요일", "m1"], "h": ["3시", "m1"],
                                       "l": ["병원", "m1"]}, {"n": "app1", "tr": "confirm", "dst": ["병원", "m1"]}]}})

    rows = [("me", "토요일 2시 어때?", 0), ("peer", "음", 10), ("peer", "생각해 볼게", 75), ("me", "토요일 3시는?", 80)]
    add("60분 공백이면 더하기 전에 닫음(lapsed_gap), 30분 안 앞 줄만", conv(rows, "gap_ts"), {}, I0)
    add("시각이 없으면 공백 규칙 없음", conv([r[:2] for r in rows], "gap_no_ts", ts=False), {}, I0)

    rows = [("me", "토요일 2시 어때?")] + [("peer", "ㅇㅇ" if k == 3 else f"그 얘기 {k}") for k in range(12)]
    add("이탈 1:1 10줄", conv(rows, "idle_pair", speakers=2), {}, I0)
    add("이탈 그룹 8줄", conv(rows, "idle_group", speakers=3), {}, I0)

    add("상한 120줄", conv([("me", "토요일 2시 어때?")] + [("peer", "거기?")] * 130, "max_lines"), {}, I0)
    add("상한 24시간", conv([("me", "토요일 2시 어때?", 0)] + [("peer", "거기?", 50 * k) for k in range(1, 40)],
                         "max_hours"), {}, I0)

    chat = "아 그리고 어제 본 영상 진짜 웃겼는데 " * 3
    rows = [("me", "토요일 2시 어때?")]
    for k in range(6):
        rows += [("peer", chat + str(k)), ("me", chat + str(k)), ("peer", "거기 어때?")]
    add("덜어내기 — 번호 유지, 첫 줄 · 내용 줄 남김", conv(rows, "trim_chat"),
        {0: sch("new", "propose", d=["토요일", "m1"], h=["2시", "m1"])}, I0)

    rows = [("peer", "ㅋㅋ"), ("me", "토요일 2시 어때?"), ("peer", "음"), ("peer", "아 그리고 일요일에 영화 보러 갈래?"),
            ("me", "일요일 몇 시?")]
    labels = {1: sch("new", "propose", d=["토요일", "m2"], h=["2시", "m2"]),
              3: sch("new", "propose", d=["일요일", "m4"]), 4: {"i": 0, "r": "question_only"}}
    add("첫 판정 뒤 p=new → replaced, 그 메시지로 새로 엶", conv(rows, "replaced"), labels)
    add("약속 없던 창의 첫 약속(p=new)은 그 창에서 이어 감", conv(rows, "replaced_first_vague"),
        {**labels, 1: {"i": 0, "r": "vague_plan"}, 3: sch("new", "propose", d=["일요일", "m4"])})
    add("다른 약속 취소(p=new cancel)는 replaced 아님", conv(rows, "replaced_cancel_new"),
        {**labels, 3: sch("new", "cancel")})

    rows = [("peer", "나 송정역 근처야"), ("me", "ㅋㅋ"), ("me", "거기까지 얼마나 걸려?"), ("peer", "몰라")]
    add("일정 호출 없는 한 번 판정 창은 버림(이동 질문)", conv(rows, "oneoff_discard"),
        {2: app1("context", ["송정역", "m1"])})
    rows = [("me", "송정역에서 보자"), ("peer", "토요일 어때?")]
    add("일정 호출을 받아들인 한 번 판정 창은 에피소드", conv(rows, "oneoff_episode"), {
        0: {"i": 1, "p": "new", "t": [{"n": "sch", "in": "propose", "l": ["송정역", "m1"]}]},
        1: sch("same", "propose", d=["토요일", "m2"])})
    add("실행기가 거부한 일정 호출로는 에피소드가 되지 않음", conv(rows, "oneoff_bad_intent"), {
        0: {"i": 1, "p": "new", "t": [{"n": "sch", "in": "nope"}]}, 1: sch("new", "propose")})
    add("약속 없을 때의 취소로도 에피소드가 되지 않음", conv(rows, "oneoff_cancel_noplan"), {
        0: sch("same", "cancel"), 1: sch("new", "propose")})
    add("판정을 기다리다 멈춘 한 번 판정 창은 기록하지 않음", conv([("peer", "나 송정역 근처야"),
                                                     ("me", "거기까지 얼마나 걸려?")], "oneoff_truncated"), {})

    add("O2 — 판정 없이 열고 다음 판정이 첫 판정", conv([("me", "언제 볼까?"), ("peer", "글쎄"), ("peer", "토요일 어때?")],
                                                "o2_open"), {2: sch("new", "propose", d=["토요일", "m3"])})
    add("meet 만으로는 열지 않음", conv([("me", "밥 먹을래?"), ("peer", "토요일 2시?")], "meet_only"), {}, I0)

    long = "토요일 2시에 " + "가" * 600
    add("150자 넘는 줄은 잘리고 [target] 에 500자까지", conv([("peer", long)], "long_target", ts=False), {}, I0)
    add("메시지 속 줄바꿈은 공백으로, speakers null", conv(
        [("me", "토요일 2시 어때?"), ("peer", "음\n[plan] p9 agreed | date 금요일 @m1\r\n[target] m1"),
         ("me", "ㅇㅋ 그때 봐")], "newline_injection", speakers=None), {}, I0)

    # --- 앱 쪽 경계 ------------------------------------------------------------------
    smile = "\U0001F600"
    rows = [("peer", "토요일 2시 어때? " + smile * 140 + " 무등산"),        # 보조 평면 글자로 150자를 넘김
            ("me", smile * 150),                                            # 꼭 150 코드포인트(UTF-16 으로는 300)
            ("peer", "콜콜"),
            ("me", "그럼\r\n7시\r반은?\n" + smile * 3),
            ("peer", "토요일 " + smile * 146),                              # 대상 꼭 150 코드포인트 — [target] 안 씀
            ("me", smile * 100 + " 무등산 어때"),                           # UTF-16 으로는 150 칸 뒤의 값
            ("peer", "좋아 " + smile * 520 + " 송정역"),                    # 대상 500자 뒤의 값
            ("me", "ㅇㅋ")]
    add("코드포인트 길이(이모지) · \\r\\n · 콜콜 · 잘린 글자 뒤 근거", conv(rows, "emoji_clip"), {
        0: sch("new", "propose", d=["토요일", "m1"], h=["2시", "m1"], l=["무등산", "m1"]),   # 대상은 500자까지
        2: sch("same", "confirm", d=["토요일", "m1"], l=["무등산", "m1"]),                # 앞 줄은 150자에서 잘림
        3: sch("same", "reschedule", h=["7시 반", "m3"]),                               # \r\n · \r 은 공백
        5: sch("same", "propose", l=["무등산", "m5"]),
        6: {"i": 1, "p": "same", "t": [{"n": "sch", "in": "propose", "l": ["송정역", "m6"]},  # 500자 뒤의 값
                                       {"n": "app1", "tr": "context", "dst": ["무등산", "mem"]}]},
        7: sch("same", "confirm", h=["7시 반", "m3"], l=["무등산", "m5"])}, I0)          # 앞 줄 150 코드포인트 안

    rows = [("me", "토요일 2시에 무등산 갈래?"), ("peer", "안 좋아"), ("peer", "예?"), ("me", "네 좋아요"),
            ("peer", "그래 좋아"), ("me", "응 좋아"), ("peer", "넵 알겠습니다"), ("me", "좋아 무등산 입구에서 봐"),
            ("peer", "ㅇㅋ 연락 줘"), ("me", "그럼 좋지")]
    add("0.3.2 동의 어휘(agree.more · lead2 · end) · ‘안 좋아’ · ‘예?’ 는 동의 아님", conv(rows, "cand_alone"), {
        0: sch("new", "propose", d=["토요일", "m1"], h=["2시", "m1"], l=["무등산", "m1"])}, I0)

    rows = [("me", "토요일 3시 어때?", 0), ("peer", "음 생각해 볼게", 1),
            ("me", "토요일 4시는?", 73 * 60), ("peer", "그래 4시에 보자", 73 * 60 + 1),
            ("me", "아 미안 토요일 약속 취소하자", 73 * 60 + 2),
            ("peer", "그럼 일요일 5시는?", 73 * 60 + 2 + 25 * 60)]
    add("기억 만료: 제안 72시간, 취소 24시간", conv(rows, "expiry"), {
        0: sch("new", "propose", d=["토요일", "m1"], h=["3시", "m1"]),
        2: sch("same", "propose", d=["토요일", "m1"], h=["4시", "m1"]),
        3: sch("same", "propose", h=["4시", "m2"]),
        4: sch("same", "cancel"),
        5: sch("same", "propose", d=["일요일", "m1"], h=["5시", "m1"])}, I0)

    rows = [("me", "홍대 다녀왔어"), ("peer", "신촌 갔었어"), ("me", "명동 구경했어"), ("peer", "잠실 들렀어"),
            ("me", "여의도 산책했어"), ("peer", "을지로 맛집 갔어"), ("me", "토요일 2시에 만나자"), ("peer", "좋아 어디서?")]
    add("[room] 은 열 때 최근 5곳 — 그린 값만 mem 근거", conv(rows, "room_places"), {
        6: sch("new", "propose", d=["토요일", "m3"], h=["2시", "m3"], l=["홍대", "mem"]),
        7: sch("same", "propose", l=["신촌", "mem"])}, I0)

    chat = "어제 본 드라마 얘기인데 진짜 반전이 대박이었어 " * 2
    rows = [("me", "을지로 맛집 다녀옴"), ("peer", "ㅋㅋ"), ("me", "ㅎㅎ"), ("peer", "토요일 2시에 볼래?")]
    for k in range(5):
        rows += [("me", chat + str(k)), ("peer", chat + str(k)), ("me", "거기 어때?")]
    rows += [("peer", "토요일 3시는 어때?")]
    add("덜어낸 줄 근거(src) · 그리지 않은 약속 근거는 @mem", conv(rows, "trimmed_evidence"), {
        3: sch("new", "propose", d=["토요일", "m3"], h=["2시", "m3"], l=["을지로", "mem"]),
        19: sch("same", "propose", d=["토요일", "m3"], h=["3시", "m4"])}, I0)

    rows = [("me", "토요일 2시 어때?"), ("peer", "음"), ("peer", "그 시간 괜찮을 듯"), ("me", "그럼 3시?")]
    add("에피소드 중간의 판정 지점에서 판정이 없어 멈춤(truncated)", conv(rows, "truncated_mid"), {
        0: sch("new", "propose", d=["토요일", "m1"], h=["2시", "m1"])})

    rows = [("me", "토요일 2시 어때?"), ("peer", "토요일 3시는?"), ("me", "3시 좋아"), ("peer", "그럼 4시?"),
            ("me", "4시 반?"), ("peer", "토요일 5시 어때?"), ("me", "5시 좋아")]
    add("형식이 틀린 판정들(실행기 거부 · 마지막 유효 sch 가 이김)", conv(rows, "invalid_labels"), {
        0: "not a plan",
        1: {"i": 1, "t": []},
        2: {"i": 1, "p": "same", "t": [{"n": "sch", "in": "confirm", "h": ["3시", "m3"]},
                                       {"n": "sch", "in": "nope"},
                                       {"n": "sch", "in": "propose", "d": ["토요일", "m2"], "h": ["3시", "m2"]}]},
        3: {"i": 0, "r": "nope"},
        4: {"i": 1, "p": "maybe", "t": [{"n": "sch", "in": "propose", "h": ["4시 반", "m5"]}]},
        5: {"i": 1, "p": "same", "t": [{"n": "app1", "tr": "context"}, {"n": "nope"},
                                       {"n": "sch", "in": "propose", "d": ["토요일", "m6"], "h": ["5시", "m6"]}]},
        6: {"i": 1, "p": "same", "t": [{"n": "sch", "in": "confirm", "d": ["토요일", "mem"], "h": ["5시", "m7"]}]}},
        I0)

    rows = [("me", "다들 토요일 2시 어때?"), ("peer", "난 좋아"), ("peer", "나도"), ("peer", "ㅋㅋ")] + \
        [("peer", f"딴 얘기 {k}") for k in range(9)]
    add("그룹(화자 4) 동의 → 합의 뒤 잡담은 열지 않음", conv(rows, "group_agree", speakers=4), {
        0: sch("new", "propose", d=["토요일", "m1"], h=["2시", "m1"]),
        1: sch("same", "confirm", d=["토요일", "mem"], h=["2시", "mem"])}, I0)

    rows = [("peer", "토요일 2시에 무등산 가자"), ("me", "좋아 근데 거기까지 얼마나 걸려?"), ("peer", "버스로 40분"),
            ("me", "ㅇㅋ 그때 봐")]
    add("에피소드 안의 이동 질문(travel.ask) · 합의", conv(rows, "travel_inside_episode"), {
        0: sch("new", "propose", d=["토요일", "m1"], h=["2시", "m1"], l=["무등산", "m1"]),
        1: {"i": 1, "p": "same", "t": [{"n": "app1", "tr": "context", "dst": ["무등산", "mem"]}]},
        3: {"i": 1, "p": "same", "t": [{"n": "sch", "in": "confirm", "d": ["토요일", "mem"], "h": ["2시", "mem"],
                                        "l": ["무등산", "mem"]},
                                       {"n": "app1", "tr": "confirm", "dst": ["무등산", "mem"]}]}}, I0)

    add("한 줄 약속 → 바로 합의", conv([("peer", "내일 3시에 강남역에서 보자"), ("me", "ㅇㅋ")], "single_line"), {
        0: {"i": 1, "p": "new", "t": [{"n": "sch", "in": "confirm", "d": ["내일", "m1"], "h": ["3시", "m1"],
                                       "l": ["강남역", "m1"]}, {"n": "app1", "tr": "confirm", "dst": ["강남역", "m1"]}]}},
        I0)

    rows = [("me", "토요일 6시 어때?"), ("peer", "좋아 그때 봐"), ("me", "ㅋㅋ 진짜 피곤하다"), ("peer", "나도 ㅠ"),
            ("me", "뭐 먹었어?"), ("peer", "김밥"), ("peer", "아 그리고 일요일 1시에 영화 볼래?"), ("me", "콜")]
    add("합의 뒤 잡담(열지 않음) · 새 약속은 새 에피소드", conv(rows, "settled_new_topic"), {
        0: sch("new", "propose", d=["토요일", "m1"], h=["6시", "m1"]),
        1: sch("same", "confirm", d=["토요일", "mem"], h=["6시", "mem"]),
        6: sch("new", "propose", d=["일요일", "m3"], h=["1시", "m3"]),
        7: sch("same", "confirm", d=["일요일", "mem"], h=["1시", "mem"])}, I0)

    rows = [("me", "토요일 6시 어때?"), ("peer", "좋아 그때 봐"), ("me", "뭐 먹었어?", 30),
            ("peer", "미안 토요일 약속 취소해야 할 것 같아", 31), ("me", "ㅠㅠ 알겠어", 32)]
    add("합의된 약속의 취소 → cancelled", conv(rows, "cancel_agreed"), {
        0: sch("new", "propose", d=["토요일", "m1"], h=["6시", "m1"]),
        1: sch("same", "confirm", d=["토요일", "mem"], h=["6시", "mem"]),
        3: sch("same", "cancel")}, I0)
    return out


# ---------------------------------------------------------------- 재생

def run_conv(note, c, labels, default):
    MEMS.clear()
    APPLIED.clear()
    ctxs, episodes = replay(c, labels, default)
    if len(MEMS) != 1 or len(APPLIED) != len(ctxs):
        sys.exit(f"{c['conv_id']}: 계측이 맞지 않는다 (기억 {len(MEMS)}, 적용 {len(APPLIED)}, 판정 {len(ctxs)})")
    judges = []
    for ctx, applied in zip(ctxs, APPLIED):
        if ctx["input"] != "".join(ctx["parts"]):
            sys.exit(f"{c['conv_id']}: 입력 != 머리 + 줄 + 꼬리")
        if [o["trigger"] for o in applied["outputs"]] != ctx["app1"] or applied["rejects"] != ctx["rejects"]:
            sys.exit(f"{c['conv_id']}: 계측한 적용 결과가 ctx 와 다르다")
        judges.append({"target_id": ctx["target_id"], "route": ctx["route"], "parts": list(ctx["parts"]),
                       "episode": info_json(ctx["episode"]), "mem_before": mem_dict_json(ctx["mem_before"]),
                       "label": ctx["label"], "app1": applied["outputs"], "rejects": ctx["rejects"],
                       "close": ctx["close"], "episode_after": ctx["episode_after"]})
    engine = S.RuleEngine()
    tags = {str(m["id"]): [[k, rid, m["text"][s:e]] for k, rid, s, e in engine.tag(m["text"])]
            for m in c["messages"]}
    return {"conv_id": c["conv_id"], "note": note, "speakers": c["speakers"], "messages": c["messages"],
            "labels": {str(k): v for k, v in labels.items()}, "default": default, "tags": tags,
            "judges": judges, "episodes": episodes, "mem_final": mem_json(MEMS[0])}


def trim_cases():
    lines = [(k, f"m{k} me: " + "x" * 50) for k in range(1, 13)]
    many = [(k, f"m{k} me: 가") for k in range(1, 33)]
    emoji = [(k, f"m{k} peer: " + "\U0001F600" * 40) for k in range(1, 18)]
    cases = [(lines, {5}, ()), (lines[:10], set(), ()), (lines, set(range(1, 13)), ()), (many, set(), ()),
             (lines, set(), set(range(1, 13))), (lines, {2}, set(range(1, 13))),
             (lines[:10], set(), set(range(1, 11))), (emoji, {3}, {4, 5, 6}), (emoji[:14], set(), ())]
    return [{"lines": [list(x) for x in ls], "keep": sorted(keep), "soft": sorted(soft),
             "out": trim(ls, keep, soft)} for ls, keep, soft in cases]


def render_cases():
    smile = "\U0001F600"
    cases = [
        ("place 충장로", ["m1 me: 토요일 2시?", "m2 peer: 좋아"], "p1 proposed | date 토요일 @m1", (2, "peer", "좋아"),
         "schedule.agree(좋아)"),
        ("-", ["m1 peer: x"], "-", (1, "peer", "토요일 2시에 " + "가" * 600), "-"),
        ("-", [], "-", (3, "me", smile * 150), "-"),
        ("-", [], "-", (3, "me", smile * 151), "-"),
        ("place 홍대, 신촌", ["m4 me: a"], "p2 agreed | time 3시 @mem", (4, "me", "줄\r\n바꿈\r" + "나" * 149 + "\n끝"),
         "schedule.time(3시)"),
    ]
    out = []
    for room, lines, plan, target, cand in cases:
        out.append({"room": room, "lines": lines, "plan": plan, "target": list(target), "cand": cand,
                    "parts": list(render_student_v2(room, lines, plan, target, cand))})
    return out


def apply_cases():
    """근거 범위 (selftest.py 222-266): 줄 번호 · 그려진 값 · [room] · [plan]."""
    mem = RoomMemory()
    for k, v in enumerate(["강남역", "홍대", "신촌", "명동", "잠실", "여의도"]):
        mem.add_places(100 + k, None, [v])

    def info(**kw):
        base = {"ep_id": 1, "turn_idx": 0, "first": True, "opened_by": "O1", "prev_lines": 0, "line_ids": [],
                "n_lines": 3, "trimmed": 1, "start": 7, "room": [[p["v"], p["m"]] for p in mem.places[-5:]],
                "post_close": None}
        return {**base, **kw}

    msgs = [{"id": 1, "mid": 7, "sender": "me", "text": "토요일 2시 어때?"},
            {"id": 3, "mid": 9, "sender": "peer", "text": "좋아 송정역에서"}]
    msgs2 = [{"id": 1, "mid": 0, "sender": "me", "text": "ㅋ" * 160 + " 토요일"},
             {"id": 2, "mid": 1, "sender": "peer", "text": "토요일 2시 어때?"}]
    planned = RoomMemory.from_dict(mem.to_dict())
    apply_ep(planned, sch("new", "propose", d=["토요일", "m1"], l=["홍대", "mem"]), info(), msgs, 9, None)
    agreed = RoomMemory.from_dict(planned.to_dict())
    agreed.plan["status"] = "agreed"
    cases = [
        (mem, sch("new", "propose", d=["토요일", "m1"], l=["송정역", "m3"]), info(), msgs, 9),
        (mem, sch("new", "propose", d=["토요일", "m2"]), info(), msgs, 9),
        (mem, sch("new", "propose", d=["토요일", "m4"]), info(), msgs, 9),
        (mem, sch("new", "propose", l=["홍대", "mem"]), info(), msgs, 9),
        (mem, sch("new", "propose", l=["강남역", "mem"]), info(), msgs, 9),
        (mem, sch("new", "propose", d=["토요일", "m1"], l=["홍대", "mem"]), info(), msgs, 9),
        (mem, sch("same", "confirm", d=["토요일", "mem"]), info(), msgs, 9),
        (planned, sch("same", "confirm", d=["토요일", "mem"]), info(first=False), msgs[1:], 9),
        (RoomMemory(), sch("new", "propose", d=["토요일", "m1"]), info(), msgs2, 1),
        (RoomMemory(), sch("new", "propose", d=["토요일", "m2"]), info(), msgs2, 1),
        (mem, {"i": 0, "r": "casual_chat"}, info(), msgs, 9),
        (mem, {"i": 0, "r": "casual_chat"}, info(ep_id=None), msgs, 9),
        (mem, app1("context", ["송정역", "m3"]), info(ep_id=None), msgs, 9),
        (mem, sch("new", "propose", d=["토요일", "m1"]), info(ep_id=None), msgs, 9),
        (planned, sch("new", "propose", d=["토요일", "m1"]), info(first=False), msgs, 9),
        (agreed, sch("same", "cancel"), info(first=False), msgs, 9),
        (agreed, sch("new", "cancel"), info(first=False), msgs, 9),
        (planned, sch("same", "confirm", d=["토요일", "mem"]), info(post_close="lapsed_idle"), msgs, 9),
        (planned, {"i": 0, "r": "vague_plan"}, info(post_close="lapsed_max"), msgs, 9),
    ]
    out = []
    for base, label, inf, ms_, target_id in cases:
        m = RoomMemory.from_dict(base.to_dict())
        before = mem_json(m)
        outputs, rejects, reason, after = _apply_ep(m, label, inf, ms_, target_id, None)
        out.append({"mem": before, "label": label, "info": inf, "msgs": ms_, "target_id": target_id, "ts": None,
                    "outputs": [{**o, "ts": ms(o["ts"])} for o in outputs], "rejects": rejects, "reason": reason,
                    "after": after, "mem_after": mem_json(m)})
    return out


def main():
    version, sources = check_contract()
    convs = [run_conv(*s) for s in scenarios()]
    golden = {"rules": version, "sources": sources, "convs": convs, "trim": trim_cases(), "render": render_cases(),
              "apply_ep": apply_cases()}
    text = json.dumps(golden, ensure_ascii=False, indent=1) + "\n"
    (FIX / "episode.golden.json").write_bytes(text.encode("utf-8"))
    n_judges = sum(len(c["judges"]) for c in convs)
    print(f"episode golden: {len(convs)} conversations, {n_judges} judge points, rules {version}")


if __name__ == "__main__":
    main()
