"""binu_server — BINU FastAPI 백엔드 (모놀리스 serverPostgres.py 분해 대상 패키지).

리팩토링은 점진적으로 진행된다: 모듈을 하나씩 이 패키지로 추출하면서 특성화
테스트로 전후 동작을 고정한다(CLAUDE.md §4). 현재 추출 완료:
- security/ db/ helpers/ schemas/ serialization/ services/ realtime/ api/ : 분해 완료.

`uvicorn binu_server:app` 으로 기동한다(app factory = binu_server.main.create_app).
"""

from binu_server.main import app, create_app

__all__ = ["app", "create_app"]
