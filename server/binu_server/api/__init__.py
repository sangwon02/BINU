"""binu_server.api — FastAPI route surface (domain routers + shared deps).

#S10: serverPostgres.py 의 33 HTTP 라우트 + /ws 를 도메인별 APIRouter 로 분리한다.
auth/token 런타임 표면은 api.deps 에 모아 라우터들이 공유한다.
"""
