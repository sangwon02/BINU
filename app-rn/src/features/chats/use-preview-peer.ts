import { useMemo } from 'react';

import { useFriends } from '@/api/hooks/useFriends';
import { findFriendByName } from '@/features/friends/friends-model';
import { useAvatarResolver } from '@/features/friends/use-avatar-resolver';
import { useUserDisplayName } from '@/features/friends/use-display-name';
import { useT } from '@/features/i18n/language-store';

import { withPeerDisplayTitle, type ChatRow } from './chats-model';
import type { PreviewPeer } from './components/chat-preview-sheet';

/**
 * 미리보기 시트 상단에 고정되는 상대 정보를 친구 캐시에서 만든다.
 *
 * 왜 화면(라우트) 안이 아니라 훅인가: `chats.tsx` 에는 손으로 메모한 콜백들이 있는데,
 * 그 사이에 새 파생 로직을 끼우면 React Compiler 가 **컴포넌트 전체**를 포기하면서
 * 기존 메모들을 "보존 불가" 로 보고해 `npm run lint` 가 깨진다. 커스텀 훅은 따로
 * 분석되므로 이 자리에서 끊는다.
 *
 * ⚠️ 상태메시지(bio)는 서버가 **친구 목록 요약에 안 담는다**(`friendSummarySchema`
 * 주석 참조). 그래서 대개 비어 있고, 시트는 없으면 그 줄을 아예 안 그린다. 서버가
 * 요약에 bio 를 실어 주면 그날부터 저절로 보인다.
 */
export function usePreviewPeer(row: ChatRow | null): PreviewPeer | null {
  const friends = useFriends();
  const list = friends.data;
  // 친구가 아니어도 사진은 보인다(앱 공용 사진 저장소 · `useAvatarResolver`).
  const resolveAvatarUri = useAvatarResolver();
  // 친구가 아니면 이름도 앱 공용 저장소 · 프로필 조회로 찾는다 — 목록 행 제목과 같은 리졸버
  // (`withPeerDisplayTitle` · 2026-10-27). 내부 아이디가 시트 이름 줄에 뜨지 않게.
  const resolveName = useUserDisplayName();
  const t = useT();

  return useMemo(() => {
    if (row === null) return null;
    // 그룹은 상대가 여럿이라 프로필이 없다 — 목업의 두 줄 자리에 방 제목 + 인원수를 쓴다.
    if (row.isGroup || row.isSecretGroup) {
      const count = row.memberCount ?? 0;
      const note = t(`${count} ${count === 1 ? 'member' : 'members'}`, `${count}명`);
      return { name: row.title, note, imageUri: null, online: false };
    }
    const friend = findFriendByName(list, row.peerUsername ?? row.title);
    return {
      name: friend?.nickname || withPeerDisplayTitle(row, resolveName).title,
      handle: friend?.handle ?? friend?.username ?? row.peerUsername,
      status: friend?.bio ?? null,
      imageUri: resolveAvatarUri(row.peerUsername ?? row.title),
      online: friend?.is_online ?? false,
    };
  }, [row, list, resolveAvatarUri, resolveName, t]);
}
