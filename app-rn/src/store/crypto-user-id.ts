/**
 * 서버 identity/prekey 등록에 쓸 사용자 id 를 고른다.
 *
 * ⚠️ auth store 의 `username` 은 **로그인이 진행 중인 동안에는 계정 id 가 아니다.**
 * 로그인 1단계가 전화번호를 표시용 자리표시자로 넣어 두기 때문이다
 * (`auth-actions.ts` 의 login · "canonical username 은 `/login/verify` 응답이 알려 준다").
 *
 * 그 값을 그대로 서버에 보내면 이런 일이 벌어졌다 (2026-09-16 · 에뮬레이터와
 * 아이폰 모두 재현):
 *
 *   1. 로그아웃 → 다시 로그인. `reset()` 으로 크립토가 내려가 있어 부트스트랩이
 *      "아이디가 바뀌었다" 는 신호에 다시 돈다 — 그 순간 username 은 전화번호다.
 *   2. 부트스트랩이 그 전화번호를 user_id 로 **한 번 캡처**해 재시도 클로저에 넣는다.
 *   3. 토큰이 생기면 `POST /identity/register { user_id: "010…" }` — 서버는 body 를
 *      그대로 믿어 전화번호를 키로 한 쓰레기 행을 만든다.
 *   4. 곧이어 prekey 업로드는 JWT 의 진짜 id 로 identity 를 찾는다 → 404. 재등록을
 *      3번 해 봐도 매번 전화번호로 올리니 같은 404. 그 뒤로 60초마다 영원히.
 *   5. 진짜 id 로 등록하려는 `registerServerSide` 는 "재시도 타이머가 이미 있다" 며
 *      매번 빠져나간다 — 그 타이머가 바로 전화번호를 든 클로저다.
 *   6. 상대가 내 번들을 요청하면 "identity not found" → 화면에는
 *      **"상대가 아직 E2EE 키를 등록하지 않았습니다"**. 내가 보낸 건 상대에게 도착하는데
 *      상대는 나에게 답을 못 한다.
 *
 * 토큰이 있다 = 로그인이 끝났다 = username 이 서버가 알려 준 canonical id 다. 그래서
 * **토큰이 없으면 id 도 없다고 답한다.** 그러면 부트스트랩은 서버 등록을 건너뛰고,
 * 토큰이 생기는 순간 `registerServerSide(username)` 이 진짜 id 로 등록한다 — 그
 * 경로는 원래부터 있었고, 가짜 id 를 든 타이머만 없으면 정상 동작한다.
 */
export function serverRegistrationUserId(username: string, token: string | null): string | null {
  if (token === null || token.length === 0) return null;
  const trimmed = username.trim();
  return trimmed.length > 0 ? trimmed : null;
}
