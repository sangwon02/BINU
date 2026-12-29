/**
 * SelfSecretGroups 스토어 · addGroup / removeGroup / setGroupMembers / snapshot · Jest
 *
 * 정본: self-secret-groups-store.ts 도크 코멘트.
 *
 * 시나리오 커버:
 * - addGroup + snapshot · 참여 등록 · 스냅샷 반환
 * - addGroup 재호출 · 동일 gid · member 배열 덮어쓰기 (idempotent)
 * - removeGroup · 참여 해제 · 스냅샷 비움
 * - setGroupMembers 기존 그룹 · member 배열 갱신
 * - setGroupMembers 미등록 그룹 · noop (계약 위반)
 * - clear · 전체 비움
 * - snapshot · defensive copy · 반환 배열 mutate 무영향
 * - 다중 그룹 · 독립 추적 · 하나 remove · 나머지 유지
 */

import { useSelfSecretGroupsStore } from '../self-secret-groups-store';
import type { GroupId } from '../group-kauthor-session-store';

const GID_A: GroupId = 'group-A' as GroupId;
const GID_B: GroupId = 'group-B' as GroupId;
const GID_C: GroupId = 'group-C' as GroupId;

describe('useSelfSecretGroupsStore · addGroup / removeGroup / setGroupMembers / snapshot / clear', () => {
  beforeEach(() => {
    useSelfSecretGroupsStore.getState().clear();
  });

  afterEach(() => {
    useSelfSecretGroupsStore.getState().clear();
  });

  it('addGroup + snapshot · 하나 등록 · [(gid, memberIds)] 반환', () => {
    useSelfSecretGroupsStore.getState().addGroup(GID_A, ['alice', 'bob']);

    const snap = useSelfSecretGroupsStore.getState().snapshot();
    expect(snap).toHaveLength(1);
    expect(snap[0][0]).toBe(GID_A);
    expect(snap[0][1]).toEqual(['alice', 'bob']);
  });

  it('addGroup 두 번 · 같은 gid · 두 번째 호출이 member 배열 덮어쓰기 (idempotent)', () => {
    useSelfSecretGroupsStore.getState().addGroup(GID_A, ['alice', 'bob']);
    useSelfSecretGroupsStore.getState().addGroup(GID_A, ['carol', 'dave', 'eve']);

    const snap = useSelfSecretGroupsStore.getState().snapshot();
    expect(snap).toHaveLength(1);
    expect(snap[0][0]).toBe(GID_A);
    expect(snap[0][1]).toEqual(['carol', 'dave', 'eve']);
  });

  it('removeGroup · 참여 해제 · 스냅샷 비움', () => {
    useSelfSecretGroupsStore.getState().addGroup(GID_A, ['alice', 'bob']);
    useSelfSecretGroupsStore.getState().removeGroup(GID_A);

    const snap = useSelfSecretGroupsStore.getState().snapshot();
    expect(snap).toHaveLength(0);
  });

  it('setGroupMembers · 기존 그룹 · member 배열 갱신', () => {
    useSelfSecretGroupsStore.getState().addGroup(GID_A, ['alice', 'bob']);
    useSelfSecretGroupsStore.getState().setGroupMembers(GID_A, ['alice', 'bob', 'carol']);

    const snap = useSelfSecretGroupsStore.getState().snapshot();
    expect(snap).toHaveLength(1);
    expect(snap[0][1]).toEqual(['alice', 'bob', 'carol']);
  });

  it('setGroupMembers · 미등록 그룹 · noop (add 없이 set 만 · 계약 위반)', () => {
    useSelfSecretGroupsStore.getState().setGroupMembers(GID_A, ['alice']);

    const snap = useSelfSecretGroupsStore.getState().snapshot();
    expect(snap).toHaveLength(0);
  });

  it('clear · 전체 비움', () => {
    useSelfSecretGroupsStore.getState().addGroup(GID_A, ['alice']);
    useSelfSecretGroupsStore.getState().addGroup(GID_B, ['bob']);
    useSelfSecretGroupsStore.getState().clear();

    const snap = useSelfSecretGroupsStore.getState().snapshot();
    expect(snap).toHaveLength(0);
  });

  it('snapshot · defensive copy · 반환 배열 mutate 해도 store 는 영향 없음', () => {
    useSelfSecretGroupsStore.getState().addGroup(GID_A, ['alice', 'bob']);

    const snap1 = useSelfSecretGroupsStore.getState().snapshot();
    // 반환된 member 배열 · 외부에서 mutate
    snap1[0][1].push('mallory');
    snap1[0][1][0] = 'zzz';

    const snap2 = useSelfSecretGroupsStore.getState().snapshot();
    expect(snap2[0][1]).toEqual(['alice', 'bob']);
    expect(snap2[0][1]).not.toContain('mallory');
  });

  it('다중 그룹 · 독립 추적 · 3개 add · 1개 remove · 나머지 2개 · 그대로 유지', () => {
    useSelfSecretGroupsStore.getState().addGroup(GID_A, ['alice', 'bob']);
    useSelfSecretGroupsStore.getState().addGroup(GID_B, ['carol']);
    useSelfSecretGroupsStore.getState().addGroup(GID_C, ['dave', 'eve', 'frank']);

    useSelfSecretGroupsStore.getState().removeGroup(GID_B);

    const snap = useSelfSecretGroupsStore.getState().snapshot();
    expect(snap).toHaveLength(2);

    const byGid = new Map<GroupId, string[]>(snap);
    expect(byGid.get(GID_A)).toEqual(['alice', 'bob']);
    expect(byGid.get(GID_C)).toEqual(['dave', 'eve', 'frank']);
    expect(byGid.has(GID_B)).toBe(false);
  });
});
