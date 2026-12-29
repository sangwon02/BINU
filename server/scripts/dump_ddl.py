"""create_all 이 생성할 DDL 을 결정적으로 덤프한다(리팩토링 동작보존 검증용).

변환 전(declarative_base)과 변환 후(SQLModel)의 출력이 동일하면 테이블 스키마가
바뀌지 않았음을 보증한다. 테이블/인덱스 이름순으로 정렬해 비교를 안정화한다.
"""

from sqlalchemy.dialects import postgresql
from sqlalchemy.schema import CreateIndex, CreateTable

import binu_server.db.models  # noqa: F401  -- 모든 모델을 metadata 에 등록
from binu_server.db.session import Base


def main() -> None:
    dialect = postgresql.dialect()
    chunks: list[str] = []
    for table in sorted(Base.metadata.tables.values(), key=lambda t: t.name):
        chunks.append(str(CreateTable(table).compile(dialect=dialect)).strip())
        for index in sorted(table.indexes, key=lambda i: i.name or ""):
            chunks.append(str(CreateIndex(index).compile(dialect=dialect)).strip())
    print("\n".join(chunks))


if __name__ == "__main__":
    main()
