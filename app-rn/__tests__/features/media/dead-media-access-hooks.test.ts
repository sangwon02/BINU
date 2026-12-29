import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * "무조건 throw 하는 shim" 을 화면이 다시 소비하지 못하게 막는다.
 *
 * `api/hooks/useMedia.ts` 의 `useRequestMediaAccess` · `useApproveMediaAccess` ·
 * `useDenyMediaAccess` 는 Phase 6 에서 서버 경로(`POST /media/{id}/request-access`
 * 등)가 폐기되며 **본문이 `throw` 하나로 바뀐 껍데기**가 됐다. 컴파일만 유지하는
 * 용도인데, 미디어 뷰어(`secure-media-viewer-screen.tsx`)가 [열람 요청] 버튼에서
 * 계속 `useRequestMediaAccess` 를 부르고 있었다 — 누르면 요청은 나가지 않고
 * 스피너만 돌다가 mutation 이 에러로 주저앉는다. 사용자는 요청이 갔다고 믿고
 * 영영 기다린다(2026-08-09 제거).
 *
 * 살아 있는 승인 축은 `features/media/save-request-store.ts` 지만 그쪽은 **갤러리
 * 저장** 승인이고 여기 게이트는 **열람** 승인이라 뜻이 다르다 — 한 버튼에 묶으면
 * "저장을 허용했더니 열람까지 열렸다" 가 된다. 그래서 갈아끼우지 않고 제거했다.
 *
 * 이 테스트는 렌더가 아니라 **소스 스캔**이다. 뷰어를 마운트하려면 pdf · video ·
 * 파일시스템 네이티브가 줄줄이 딸려 오는데, 여기서 지켜야 할 것은 렌더 결과가
 * 아니라 "죽은 훅을 아무도 부르지 않는다" 는 사실 하나다.
 */

// __tests__/features/media → 레포 루트(app-rn) → src
const SRC = join(__dirname, '..', '..', '..', 'src');
const DEAD_HOOKS = ['useRequestMediaAccess', 'useApproveMediaAccess', 'useDenyMediaAccess'];
/** 선언 자체가 있는 파일. 여기 남는 것은 의도된 shim 이다. */
const DECLARATION_FILE = join(SRC, 'api', 'hooks', 'useMedia.ts');

function walk(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...walk(full));
    else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) found.push(full);
  }
  return found;
}

describe('폐기된 미디어 열람-승인 훅', () => {
  it('선언 파일 밖에서는 아무도 부르지 않는다', () => {
    const offenders: string[] = [];
    for (const file of walk(SRC)) {
      if (file === DECLARATION_FILE) continue;
      const text = readFileSync(file, 'utf8');
      for (const hook of DEAD_HOOKS) {
        // **호출**과 **import** 만 잡는다 — 이름을 언급하는 주석까지 막으면 "왜
        // 제거했는가" 를 코드 옆에 적을 수 없게 된다(그 설명이 재도입을 막는다).
        const called = new RegExp(`${hook}\\s*\\(`).test(text);
        const imported = new RegExp(`import[^;]*\\b${hook}\\b[^;]*useMedia`, 's').test(text);
        if (called || imported) offenders.push(`${file} → ${hook}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  // shim 이 정말 죽어 있는지도 같이 못박는다 — 나중에 서버 경로가 살아나면 이 단언이
  // 깨지고, 그때 위 금지 규칙도 함께 걷어내라는 신호가 된다.
  it('shim 은 여전히 호출 즉시 throw 한다', async () => {
    const source = readFileSync(DECLARATION_FILE, 'utf8');
    for (const hook of DEAD_HOOKS) {
      const start = source.indexOf(`export function ${hook}(`);
      expect(start).toBeGreaterThanOrEqual(0);
      const body = source.slice(start, start + 400);
      expect(body).toContain('throw new Error');
    }
  });
});
