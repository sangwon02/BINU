/**
 * Option B · 앱이 현재 참여 중인 비밀 그룹 목록 · Hall detach fan-out 소스.
 *
 * ## 왜 필요한가
 *
 * P2-E · Alice 자석 뗌 → Hall 센서 감지 → 서버에 · 각 그룹마다 · revoke API 호출 ·
 * 그룹 참여자 전원에게 · WS `group_kauthor_revoked` broadcast. 그러려면 · 앱이
 * 어느 그룹에 참여 중인지 · 즉시 알 수 있어야 한다 (봉인 blob 복호는 module 상태
 * 에 의존 · Hall detach 순간엔 이미 module 뗌 · 조회 불가). 그래서 참여 그룹은
 * · use-secret-group mount 시 · 이 store 에 추가 · unmount 시 · 제거.
 *
 * ## 저장 shape
 *
 * `Map<GroupId, string[]>` · groupId → 최근 알려진 member ID 배열. member 배열
 * 은 revoke 시점 · WS push · recipient_ids 로 사용. use-secret-group 이 mount 및
 * member 목록 변경 시 · setGroupMembers 로 갱신.
 *
 * ## 비영속 · RAM only
 *
 * 앱 종료 시 · 자연 소실. Hall detach 는 실행 중 상태에서만 의미 있음 · 앱 죽어
 * 있으면 어차피 module 이 서버로 즉시 자석뗌 신호를 못 보냄 (앱이 릴레이).
 *
 * ## 왜 별도 store · use-normal-group 안에서 처리하면 안 되는가
 *
 * Hall detach 는 · 특정 그룹 hook 에서 오는 게 아니라 · 앱 전역 (module bootstrap)
 * 에서 온다. 그 시점에 · 마운트된 use-normal-group 인스턴스에 · 브로드캐스트할
 * 수단이 없음. 전역 store 로 · 앱 mount 상태를 · 반영해 두는 게 자연.
 */

import { create } from 'zustand';

import type { GroupId } from './group-kauthor-session-store';

export interface SelfSecretGroupsState {
  /** groupId → 최근 알려진 member ID 배열. */
  groups: Map<GroupId, string[]>;

  /** 참여 등록 · 재-mount 시 · member 배열도 갱신 (idempotent). */
  addGroup(groupId: GroupId, memberIds: string[]): void;

  /** 참여 해제 · unmount / leave. */
  removeGroup(groupId: GroupId): void;

  /** member 배열만 갱신 · 방 정보 업데이트 (초대/이탈). */
  setGroupMembers(groupId: GroupId, memberIds: string[]): void;

  /** 앱 종료 / 로그아웃 시 caller 호출 · 전체 비움. */
  clear(): void;

  /** Hall detach 시 · 배급 대상 스냅샷 · [(groupId, memberIds)]. */
  snapshot(): [GroupId, string[]][];
}

export const useSelfSecretGroupsStore = create<SelfSecretGroupsState>((set, get) => ({
  groups: new Map(),

  /**
   * 참여 등록. **빈 멤버 목록으로 기존 목록을 덮지 않는다.**
   *
   * 방 화면은 첫 mount 에서 멤버가 아직 안 풀린 상태로 이 함수를 부른다. 무조건
   * 덮어쓰면 그 한 번이 이미 알고 있던 멤버를 지워, 이후 자석 뗌·나가기·폭파의
   * 회수 fan-out 이 "수신자 0명" 이 된다 — 상대 화면에서 내 메시지가 안 잠긴다
   * (2026-08-06 실기기 로그에 그 경고가 그대로 찍혔다).
   *
   * 등록 자체(=이 그룹에 참여 중)는 빈 목록으로도 의미가 있으므로 키는 만든다.
   * 멤버가 풀리면 다음 호출이 채운다. 실제 멤버 변경(초대·이탈)은
   * `setGroupMembers` 가 맡는다 — 그쪽은 빈 배열도 그대로 반영한다.
   */
  addGroup(groupId, memberIds): void {
    const { groups } = get();
    const known = groups.get(groupId);
    if (memberIds.length === 0 && known !== undefined && known.length > 0) return;
    const next = new Map(groups);
    next.set(groupId, memberIds.slice());
    set({ groups: next });
  },

  removeGroup(groupId): void {
    const { groups } = get();
    if (!groups.has(groupId)) return;
    const next = new Map(groups);
    next.delete(groupId);
    set({ groups: next });
  },

  setGroupMembers(groupId, memberIds): void {
    const { groups } = get();
    if (!groups.has(groupId)) return; // add 없이 · set 만 하는 건 · 계약 위반 · noop.
    const next = new Map(groups);
    next.set(groupId, memberIds.slice());
    set({ groups: next });
  },

  clear(): void {
    set({ groups: new Map() });
  },

  snapshot(): [GroupId, string[]][] {
    return Array.from(get().groups.entries()).map(([gid, members]) => [gid, members.slice()]);
  },
}));
