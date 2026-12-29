"""binu_server.realtime — 실시간 연결/상태를 들고 있는 ConnectionManager 패키지.

왜: 모놀리스 serverPostgres.py 에서 ConnectionManager 클래스 정의와 모듈 레벨
`manager` 인스턴스를 떼어내, serverPostgres 는 라우트/app 만 보유하도록 한다.
ConnectionManager 는 9개의 도메인 Mixin(binu_server.services)을 상속하며,
공유 상태(__init__)만 여기 manager.py 에 남는다. 동작은 그대로 — 순수 이동.
"""
