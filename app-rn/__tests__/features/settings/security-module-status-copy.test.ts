/**
 * 설정의 보안 모듈 카드 문구 — 부트스트랩이 자동 재시도를 멈춘 상태(not_owner · not_bound)에서
 * "찾는 중" 이라고 말하지 않는다 (2026-11-15).
 *
 * 앵커가 없는 폰(안드로이드 재설치 · 새 폰 · 넘긴 모듈)이 다른 폰에 등록된 자기 모듈을 만나면
 * 이제 한 번 붙고 not_owner 로 멈춘다. 그때 카드가 "모듈 찾는 중… · 잠시만 기다려 주세요" 를
 * 계속 보이면 거짓이고, 사용자는 무엇을 해야 하는지 모른다.
 */
import { MODULE_STATUS } from '@/features/module/types';
import { moduleStatusCopy } from '@/features/settings/components/security-module-section';

const ko = (_en: string, k: string) => k;

describe('moduleStatusCopy · 자동 재시도를 멈춘 상태', () => {
  it('not_owner — 다른 폰에 등록됐다고 말하고 할 일을 알린다', () => {
    const copy = moduleStatusCopy(ko, MODULE_STATUS.off, false, null, false, 'not_owner');
    expect(copy.title).toBe('다른 폰에 등록된 모듈');
    expect(copy.body).toContain('옛 초기화 코드');
  });

  it('not_bound — 등록되지 않은 모듈이라고 말한다', () => {
    const copy = moduleStatusCopy(ko, MODULE_STATUS.off, false, null, false, 'not_bound');
    expect(copy.title).toBe('등록되지 않은 모듈');
  });

  it('연결돼 있으면(ready) 지난 오류보다 지금 상태가 먼저다', () => {
    const copy = moduleStatusCopy(ko, MODULE_STATUS.ready, false, null, false, 'not_owner');
    expect(copy.title).toBe('모듈 준비됨');
  });

  it('멈춘 상태가 아니면 예전 그대로다', () => {
    const blocked = moduleStatusCopy(ko, MODULE_STATUS.off, true, null, false, null);
    const legacy = moduleStatusCopy(ko, MODULE_STATUS.off, true, null, false);
    expect(blocked).toEqual(legacy);
  });
});
