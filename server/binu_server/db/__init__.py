"""binu_server.db — 데이터베이스 인프라 (엔진·세션·ORM 모델·스키마 도구).

플랫 레이아웃의 최상위 ``database.py`` / ``models.py`` / ``schema_tools.py`` 를
패키지 정식 위치로 이전한 것이다. 기존 ``from database import ...`` 등은 최상위
얇은 재export 셰임(shim) 모듈로 계속 해석된다.
"""
