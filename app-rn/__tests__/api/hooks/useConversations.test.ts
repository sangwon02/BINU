/**
 * useConversationList · P2-F · 병합 계약 unit tests.
 *
 * 여기서는 · 순수 · `mergeServerAndLocalConversations` 를 · 검증. 서버(그룹+비밀
 * 1:1) 응답과 · 로컬 파생(정상 1:1) · 를 · concat · dedup · 정렬 · 하는가.
 *
 * React 훅 · 자체는 · 이미 · 존재하던 · useConversations 통합 테스트에서 · 서버
 * 경로가 · 커버되어 있고 · 여기서는 · 새로 · 추가된 · pure 병합만 · 고정한다.
 */

import {
  mergeServerAndLocalConversations,
  overlayLocalGroupActivity,
} from '@/api/hooks/useConversations';
import type { ConversationSummary } from '@/api/schemas/conversations';

function summary(overrides: Partial<ConversationSummary>): ConversationSummary {
  return {
    conversation_id: overrides.conversation_id ?? 'x',
    type: overrides.type ?? 'normal',
    title: overrides.title ?? null,
    participant_user_ids: overrides.participant_user_ids ?? [],
    last_message_preview: overrides.last_message_preview ?? null,
    last_message_at: overrides.last_message_at ?? null,
    unread_count: overrides.unread_count ?? 0,
    receipt_status: overrides.receipt_status ?? null,
    lock_state: overrides.lock_state ?? null,
    secret_visible: overrides.secret_visible ?? null,
    owner_username: overrides.owner_username ?? null,
    notice: overrides.notice ?? null,
    notice_set_at: overrides.notice_set_at ?? null,
    notice_set_by: overrides.notice_set_by ?? null,
    image_url: overrides.image_url ?? null,
    description: overrides.description ?? null,
    is_owner_only_post: overrides.is_owner_only_post ?? null,
    max_members: overrides.max_members ?? null,
    my_role: overrides.my_role ?? null,
    member_count: overrides.member_count ?? null,
  };
}

describe('mergeServerAndLocalConversations', () => {
  it('concatenates server (group + secret 1:1) with local (normal 1:1) rows', () => {
    const server = [
      summary({ conversation_id: 'r_group1', type: 'group' }),
      summary({ conversation_id: 'r_secret1', type: 'secret' }),
    ];
    const local = [summary({ conversation_id: 'bob', type: 'normal' })];
    const merged = mergeServerAndLocalConversations(server, local);
    expect(merged.map((m) => m.conversation_id).sort()).toEqual(['bob', 'r_group1', 'r_secret1']);
  });

  it('sorts by last_message_at DESC with null timestamps trailing', () => {
    const server = [
      summary({
        conversation_id: 'r_group1',
        type: 'group',
        last_message_at: '2026-08-01T10:00:00Z',
      }),
    ];
    const local = [
      summary({
        conversation_id: 'bob',
        type: 'normal',
        last_message_at: '2026-08-03T10:00:00Z',
      }),
      summary({ conversation_id: 'carol', type: 'normal', last_message_at: null }),
    ];
    const merged = mergeServerAndLocalConversations(server, local);
    expect(merged.map((m) => m.conversation_id)).toEqual(['bob', 'r_group1', 'carol']);
  });

  it('dedupes by (type, conversation_id) · server wins on same type · normal vs secret 1:1 with same peer are separate', () => {
    // 동일 · (type, id) · 는 · 서버가 · 이긴다.
    const server = [
      summary({
        conversation_id: 'bob',
        type: 'normal',
        last_message_at: '2026-08-01T10:00:00Z',
      }),
    ];
    const local = [
      summary({
        conversation_id: 'bob',
        type: 'normal',
        last_message_at: '2026-08-03T10:00:00Z',
      }),
      // 같은 peer 이지만 · 다른 type · (정상 1:1 vs 비밀 1:1) · 은 · 별개 방.
      summary({
        conversation_id: 'bob',
        type: 'secret',
        last_message_at: '2026-08-02T10:00:00Z',
      }),
    ];
    const merged = mergeServerAndLocalConversations(server, local);
    expect(merged).toHaveLength(2);
    const normalRow = merged.find((r) => r.type === 'normal');
    const secretRow = merged.find((r) => r.type === 'secret');
    // 서버가 · 이긴 · 정상 방 · 타임스탬프 · 서버 값.
    expect(normalRow?.last_message_at).toBe('2026-08-01T10:00:00Z');
    // 비밀 방 · 로컬 값 그대로.
    expect(secretRow?.last_message_at).toBe('2026-08-02T10:00:00Z');
  });

  it('is stable for identical timestamps via conversation_id ASC tie-break', () => {
    const t = '2026-08-01T10:00:00Z';
    const merged = mergeServerAndLocalConversations(
      [],
      [
        summary({ conversation_id: 'carol', type: 'normal', last_message_at: t }),
        summary({ conversation_id: 'bob', type: 'normal', last_message_at: t }),
        summary({ conversation_id: 'alice', type: 'normal', last_message_at: t }),
      ],
    );
    expect(merged.map((m) => m.conversation_id)).toEqual(['alice', 'bob', 'carol']);
  });

  it('handles empty inputs gracefully', () => {
    expect(mergeServerAndLocalConversations([], [])).toEqual([]);
  });
});

/**
 * 2026-10-21 — "채팅 목록에서 최근 대화 업데이트 안 됨". 서버는 E2EE 단톡 메시지를 못 봐서
 * 단톡 행의 미리보기 · 시각이 서버가 아는 마지막 사건(나감 알림)에 멈춰 있었다.
 */
describe('overlayLocalGroupActivity', () => {
  const g = 'g_' + 'a'.repeat(64);
  const sg = 'sg_' + 'b'.repeat(64);
  const server = [
    summary({
      conversation_id: g,
      type: 'group',
      last_message_preview: '안드로이드님이 나갔습니다',
      last_message_at: '2026-10-20T10:30:00Z',
    }),
    summary({
      conversation_id: sg,
      type: 'secret_group',
      last_message_preview: null,
      last_message_at: '2026-10-20T10:00:00Z',
    }),
  ];
  const at = Date.parse('2026-10-20T14:37:56Z');

  it('기기의 단톡 메시지가 더 최근이면 미리보기 · 시각을 그걸로 바꾼다', () => {
    const out = overlayLocalGroupActivity(
      server,
      [{ groupId: g, lastMessagePreview: '목록-그룹-B', lastMessageAt: at }],
      [],
    );
    expect(out[0]).toMatchObject({
      last_message_preview: '목록-그룹-B',
      last_message_at: new Date(at).toISOString(),
    });
  });

  it('서버 쪽(예: 나감 알림)이 더 최근이면 그대로 둔다', () => {
    const earlier = Date.parse('2026-10-20T09:00:00Z');
    const out = overlayLocalGroupActivity(
      server,
      [{ groupId: g, lastMessagePreview: '옛 메시지', lastMessageAt: earlier }],
      [],
    );
    expect(out[0]?.last_message_preview).toBe('안드로이드님이 나갔습니다');
  });

  it('비밀 단톡은 시각만 맞추고 미리보기 문구는 건드리지 않는다', () => {
    const out = overlayLocalGroupActivity(
      server,
      [],
      [{ groupId: sg, lastMessagePreview: '비밀 내용', lastMessageAt: at }],
    );
    expect(out[1]?.last_message_at).toBe(new Date(at).toISOString());
    expect(out[1]?.last_message_preview).toBeNull();
  });

  it('로컬 기록이 없으면 서버 목록을 그대로(같은 배열로) 돌려준다', () => {
    expect(overlayLocalGroupActivity(server, [], [])).toBe(server);
  });
});
