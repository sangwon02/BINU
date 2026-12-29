#!/usr/bin/env bash
# BINU 서버 커밋 게이트 (PROCESS.md §3): ruff -> black -> pytest.
# 점진 리팩토링 전략상 lint 는 리팩토링된 표면(binu_server/, tests/)에만 적용한다.
# 레거시 모놀리스(serverPostgres.py 등)는 binu_server/ 로 추출되는 시점에 편입된다.
# pytest 는 전체 스위트를 실행한다(특성화 테스트가 레거시 동작을 고정).
set -euo pipefail
cd "$(dirname "$0")/.."

# lint 대상: 존재하는 디렉터리만
LINT_DIRS=()
for d in binu_server tests; do
  [ -d "$d" ] && LINT_DIRS+=("$d")
done

echo "==> ruff check ${LINT_DIRS[*]}"
uv run ruff check "${LINT_DIRS[@]}"

echo "==> black --check ${LINT_DIRS[*]}"
uv run black --check "${LINT_DIRS[@]}"

echo "==> pytest"
uv run pytest -q

echo "GATE: PASS"
