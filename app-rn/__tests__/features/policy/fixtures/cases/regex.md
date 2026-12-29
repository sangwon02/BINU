# 보안 파일
이름: 정규식 시험

## AI 확인
- 형식: 뒤쪽 = (?<=a)b
- 형식: 뒤쪽 부정 = (?<!a)b
- 형식: 이름 그룹 = (?P<x>a)
- 형식: 이름 그룹2 = (?<x>a)
- 형식: 이름 참조 = (a)\k<x>
- 형식: 역참조 = (a)\1
- 형식: 중첩 = (a+)+
- 형식: 중첩 별 = (ab*)*b
- 형식: 중첩 중괄호 = (x+){2}
- 형식: 안 닫힘 = [a-z
- 형식: 괄호 = (abc
- 형식: 등호 없음
- 형식:  = abc
- 형식: 가나다라마바사아자차카타파하가나다라마바사 = abc
- 형식: 스무 자 이름은 되는 거예요 정말로요 = abc
- 형식: 긴 정규식 = aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
- 형식: 이모지 정규식 = aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa😀
- 형식: 빈 정규식 =
- 형식: 앞쪽 조건 = a(?=b)
- 형식: 묶음 = (?:ab)+c
- 형식: 사번 = E\d{6}
- 형식: 등호 둘 = a=b
## 바로 경고
- 형식: 문서번호 = DOC-\d{4}-\d{4}
- 형식: 카드 = [0-9]{4}(?:-[0-9]{4}){3}
