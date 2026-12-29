"""binu_server.services — ConnectionManager 분해 대상 도메인 믹스인 패키지.

왜: 모놀리스 serverPostgres.py 의 거대한 ConnectionManager 를 도메인별 Mixin 으로
점진 분리한다. 각 Mixin 은 self(런타임에 ConnectionManager 인스턴스)로 해결되는
공유 상태·헬퍼를 그대로 사용하므로 상속만으로 동작이 100% 보존된다.
현재 추출:
- friends.py : 친구 그래프/요청/목록 메서드(FriendsMixin).
"""
