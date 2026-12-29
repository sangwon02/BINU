/**
 * 비밀방 파일 모아보기의 뷰어 — 목록에서 고른 첨부를 말풍선과 **같은 관문**으로 연다.
 *
 * - 작은 첨부(사진 · 문서 · 보호 파일)는 `SecretMediaModal` 그대로다: 모듈 연결 · 볼트 열림 ·
 *   작성자 K_author 검사, DRM 열람 세션, 저장 승인 요청까지 말풍선을 눌렀을 때와 한 벌이다.
 * - 큰 동영상은 말풍선과 같은 전체 화면 플레이어를 쓰되, 같은 관문(메시지가 잠기지 않았고 모듈 ·
 *   볼트가 열려 있음)을 먼저 본다 — 보호 파일이 아니라는 이유로 비밀방 관문을 건너뛰면 안 된다
 *   (`SecretMediaModal` 의 비 DRM 폴백과 같은 규율).
 */

import { useEffect } from 'react';

import type { ChatFileItem } from '@/features/chats/chat-files-model';
import { LargeVideoViewerModal } from '@/features/chats/components/large-video-bubble';

import { useSecretModuleStore } from '../secret-module-store';
import { useSecretVaultStore } from '../secret-vault-store';
import { SecretMediaModal, type SecretSignalAxis } from './secret-media-modal';

export function SecretChatFileViewer({
  item,
  accessAllowed,
  conversationId,
  selfId,
  signalAxis,
  signalTargetId,
  onClose,
}: {
  item: ChatFileItem;
  /** 이 메시지가 지금도 목록에 있고 잠기지 않았는가 — 스레드가 매 렌더 다시 판정한다. */
  accessAllowed: boolean;
  conversationId: string;
  selfId: string;
  signalAxis: SecretSignalAxis;
  signalTargetId?: string;
  onClose: () => void;
}) {
  if (item.source.type === 'inline') {
    return (
      <SecretMediaModal
        accessAllowed={accessAllowed}
        body={item.source.body}
        messageIdBytes={item.source.messageIdBytes}
        messageIdHex={item.messageId}
        senderId={item.senderId}
        {...(item.source.filename !== undefined && { filename: item.source.filename })}
        conversationId={conversationId}
        selfId={selfId}
        signalAxis={signalAxis}
        {...(signalTargetId !== undefined && { signalTargetId })}
        onClose={onClose}
      />
    );
  }
  return (
    <SecretLargeVideoViewer
      payload={item.source.payload}
      accessAllowed={accessAllowed}
      onClose={onClose}
    />
  );
}

function SecretLargeVideoViewer({
  payload,
  accessAllowed,
  onClose,
}: {
  payload: Extract<ChatFileItem['source'], { type: 'largeVideo' }>['payload'];
  accessAllowed: boolean;
  onClose: () => void;
}) {
  const modulePhase = useSecretModuleStore((s) => s.phase);
  const vaultPhase = useSecretVaultStore((s) => s.phase);
  const blocked = !accessAllowed || modulePhase !== 'ready' || vaultPhase !== 'open';
  useEffect(() => {
    if (blocked) onClose();
  }, [blocked, onClose]);
  return blocked ? null : <LargeVideoViewerModal payload={payload} onClose={onClose} />;
}
