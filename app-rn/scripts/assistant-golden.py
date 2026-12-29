"""앱 AI 파이프라인 골든 — 학습 쪽 Python(규칙 · 라우터 · 방별 기억 · 실행기 · 입력 직렬화)으로 시험 대화를 재생한다.

    py scripts/assistant-golden.py            # 원본: ../ai/workspace/src (BINU_AI_SRC 로 바꿀 수 있다)

입력:  __tests__/features/assistant/fixtures/conversations.json  (메시지 + 메시지별 판정)
출력:  __tests__/features/assistant/fixtures/replay.golden.json  (메시지별 경로 · Agent 입력 · 적용 결과 · 기억)

TS 쪽 `replay.test.ts` 가 같은 대화를 돌려 이 값과 글자까지 같은지 본다. 같은 루프를 `Session.steps` 로도
돌려 (경로, 입력) 순서가 같은지 확인하므로, 학습 쪽 루프가 바뀌면 여기서 먼저 걸린다.
"""
import json
import os
import sys
from datetime import datetime
from pathlib import Path

APP = Path(__file__).resolve().parents[1]
SRC = Path(os.environ.get("BINU_AI_SRC", APP.parent / "ai" / "workspace" / "src")).resolve()
FIX = APP / "__tests__" / "features" / "assistant" / "fixtures"
sys.dont_write_bytecode = True     # 원본 폴더(읽기 전용)에 __pycache__ 를 만들지 않는다
sys.path.insert(0, str(SRC))

from agent.router import Router  # noqa: E402
from agent.session import Session, parse_ts  # noqa: E402
from agent.state import RoomMemory, apply  # noqa: E402
from rules.engine import RuleEngine  # noqa: E402


def ms(t):
    return int(t.timestamp() * 1000) if t else None


def mem_json(mem):
    d = mem.to_dict()
    d.pop("executor", None)     # 앱 기억은 실행기 2판뿐이라 판 표시를 두지 않는다
    d["plan"] = {**d["plan"], "ts": ms(parse_ts(d["plan"]["ts"]))} if d["plan"] else None
    d["places"] = [{**p, "ts": ms(parse_ts(p["ts"]))} for p in d["places"]]
    return d


def replay(session, conv):
    labels = conv.get("labels", {})
    msgs = conv["messages"]
    tags = [session.engine.tag(m["text"]) for m in msgs]
    mem = RoomMemory()
    rows = []
    for i, m in enumerate(msgs):
        ts = parse_ts(m.get("ts"))
        mem.expire(ts)
        kinds = {t[0] for t in tags[i]}
        recent = msgs[max(0, i - 2):i]
        place = any(t[0] == "place" for j in range(max(0, i - 2), i + 1) for t in tags[j]) or mem.has_place()
        route = session.router.route(kinds, mem.plan_status(), place)
        row = {"id": m["id"], "route": route, "input": None, "label": None, "app1": [], "rejects": []}
        if route:
            row["input"] = session.render(m, recent, mem, tags[i])
            label = labels.get(str(m["id"]), {"i": 0, "r": "casual_chat"})
            outputs, rejects = apply(mem, label, m, recent, ts)
            row.update(label=label, rejects=rejects,
                       app1=[{**o, "ts": ms(o["ts"])} for o in outputs])
        mem.add_places(m["id"], ts, [m["text"][s:e] for k, _, s, e in tags[i] if k == "place"])
        row["mem"] = mem_json(mem)
        rows.append(row)
    return rows


def steps_trace(session, conv):
    labels = conv.get("labels", {})
    out, gen = [], session.steps(conv)
    try:
        ctx = next(gen)
        while True:
            out.append((ctx["target_id"], ctx["route"], ctx["input"]))
            ctx = gen.send(labels.get(str(ctx["target_id"]), {"i": 0, "r": "casual_chat"}))
    except StopIteration:
        return out


def main():
    session = Session(RuleEngine(), Router())
    convs = json.loads((FIX / "conversations.json").read_text(encoding="utf-8"))
    golden = {}
    for conv in convs:
        rows = replay(session, conv)
        mine = [(r["id"], r["route"], r["input"]) for r in rows if r["route"]]
        if mine != steps_trace(session, conv):
            sys.exit(f"{conv['conv_id']}: 재생 루프가 Session.steps 와 다르다 — scripts/assistant-golden.py 를 맞춰라")
        golden[conv["conv_id"]] = rows
    (FIX / "replay.golden.json").write_text(json.dumps(golden, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(f"golden: {len(convs)} conversations, {sum(len(v) for v in golden.values())} messages "
          f"(rules {session.engine.version}, {datetime.now():%Y-%m-%d})")


if __name__ == "__main__":
    main()
