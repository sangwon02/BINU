import { translate } from '@/features/i18n/language-store';

/**
 * Pure logic for the secret-room destructive actions (Leave / Blast), ported from
 * legacy ConversationSettingsSheet danger section + ChatRoomScreen dialogs +
 * ChatRoomViewModel.leaveSecretRoom / blastSecretRoom. Confirmation copy is
 * byte-exact with legacy. Kept free of React/IO so it is unit-testable (#16).
 *
 * Frozen wires (used by the sheet, not invented here): blast = DELETE
 * /conversations/{id}/blast (useBlastSecretRoom); leave = WS `{type:'leave',
 * room_id}` (wsLeave). Local purge = secretMessageStore.clearRoom.
 */
export const DESTRUCTIVE_KIND = {
  blast: 'BLAST',
  leave: 'LEAVE',
} as const;
export type DestructiveKind = (typeof DESTRUCTIVE_KIND)[keyof typeof DESTRUCTIVE_KIND];

/**
 * 같은 사람인가 — username 대소문자 무시 비교. 빈 값은 언제나 false(모르는 사람을
 * 같은 사람으로 취급하면 소유권 판정이 통째로 무너진다).
 *
 * 서버가 username 표기를 항상 같은 케이스로 돌려준다는 보장이 없어, 사용자 동일성을
 * 판단하는 곳은 전부 이 함수를 지나가게 한다.
 */
export function sameUsername(a: string | null | undefined, b: string | null | undefined): boolean {
  return !!a && !!b && a.toLowerCase() === b.toLowerCase();
}

/** Owner = the user who created the secret room (`secretKeyMeta.created_by`). */
export function isSecretRoomOwner(
  createdBy: string | null | undefined,
  currentUsername: string,
): boolean {
  return sameUsername(createdBy, currentUsername);
}

export interface DestructiveAction {
  kind: DestructiveKind;
  buttonLabel: string;
}

/**
 * 위험 섹션에 그릴 액션들 — **나가기와 폭파는 배타가 아니다.**
 *
 * 예전 구현은 둘 중 하나만 골랐다 (`isOwner` 면 폭파, 아니면 나가기). 그래서
 * 비밀 1:1 처럼 누구나 폭파할 수 있는 방에서는 나가기가 통째로 사라졌다. 두
 * 액션은 결과가 다르므로 권한이 있으면 둘 다 있어야 한다:
 *
 *   - **나가기** — 나만 떠난다. 상대는 그대로 대화를 이어간다.
 *   - **폭파** — 방 자체를 없앤다. 모두의 기기에서 지워진다.
 *
 * 규칙:
 *   - 일반방 — 나가기만 (폭파라는 개념이 없다)
 *   - 비밀방 — 나가기는 언제나, 폭파는 권한이 있을 때만
 *     (비밀 1:1 은 누구나 · 비밀 그룹은 방장만)
 *
 * 순서는 나가기가 먼저다. 되돌릴 수 없는 쪽을 아래에 둬서 오조작을 줄인다.
 */
export function resolveDestructiveActions(input: {
  isSecret: boolean;
  canBlast: boolean;
}): DestructiveAction[] {
  if (!input.isSecret) {
    return [
      { kind: DESTRUCTIVE_KIND.leave, buttonLabel: translate('Leave Chat', '대화방 나가기') },
    ];
  }
  const actions: DestructiveAction[] = [
    { kind: DESTRUCTIVE_KIND.leave, buttonLabel: translate('Leave Chat', '대화방 나가기') },
  ];
  if (input.canBlast) {
    actions.push({
      kind: DESTRUCTIVE_KIND.blast,
      buttonLabel: translate('Destroy Chat', '대화방 폭파'),
    });
  }
  return actions;
}

export interface DestructiveConfirm {
  title: string;
  message: string;
  confirmLabel: string;
}

/** Confirmation dialog copy — byte-exact with legacy ChatRoomScreen dialogs. */
export function destructiveConfirmCopy(
  action: DestructiveAction,
  isSecret: boolean,
): DestructiveConfirm {
  if (action.kind === DESTRUCTIVE_KIND.blast) {
    return {
      title: translate('Destroy Chat', '대화방 폭파'),
      message: translate(
        "All messages and keys in this secret chat will be permanently deleted from the server and everyone's devices. This can't be undone.",
        '이 비밀 대화의 모든 메시지와 키가 서버와 모든 참여자의 기기에서 영구히 삭제돼요. 되돌릴 수 없어요.',
      ),
      confirmLabel: translate('Destroy', '폭파'),
    };
  }
  return {
    title: translate('Leave Chat', '대화방 나가기'),
    message: isSecret
      ? translate(
          'You will leave this secret chat. Your key and the messages stored on this device will be permanently deleted. The others can keep chatting.',
          '이 비밀 대화에서 나가요. 내 키와 이 기기에 저장된 메시지가 영구히 삭제돼요. 다른 사람들은 계속 대화할 수 있어요.',
        )
      : translate(
          'You will leave this chat and it will disappear from your chat list. To talk again, start a new chat from Friends.',
          '대화방에서 나가면 채팅 목록에서 사라져요. 다시 대화하려면 친구 탭에서 새 대화를 시작하세요.',
        ),
    confirmLabel: translate('Leave', '나가기'),
  };
}

/**
 * Whether the action wipes this device's local secret ciphertext. Blast (always a
 * secret room) and a secret-room leave both purge (legacy purgeLocalSecretMessages);
 * a normal-room leave keeps nothing encrypted on disk, so no purge.
 */
export function destructivePurgesLocal(action: DestructiveAction, isSecret: boolean): boolean {
  return (
    action.kind === DESTRUCTIVE_KIND.blast || (action.kind === DESTRUCTIVE_KIND.leave && isSecret)
  );
}

export interface DestructiveDeps {
  /** Owner blast → DELETE /blast; calls `onConfirmed` ONLY when the server confirms. */
  blast: (roomId: string, onConfirmed: () => void) => void;
  /** Send the fire-and-forget WS leave frame. */
  leave: (roomId: string) => void;
  /** Wipe this device's local secret ciphertext for the room. */
  clearRoom: (roomId: string) => void;
  /** Dismiss + navigate out of the room. */
  exit: () => void;
}

/**
 * Orchestrate a destructive action — the SINGLE source of truth for the local
 * purge (routed through {@link destructivePurgesLocal}), so the security-relevant
 * wipe can't silently regress (a dropped `clearRoom` fails the seam test).
 *
 * Blast purges + exits ONLY after the server confirms the DELETE (no local wipe on
 * a failed / 403 blast); the echoed room_blast signal handler (#77/#91) is
 * idempotent. Leave sends the WS frame, then purges (secret rooms only) + exits.
 */
export function executeDestructiveAction(
  action: DestructiveAction,
  isSecret: boolean,
  roomId: string,
  deps: DestructiveDeps,
): void {
  const purgeThenExit = () => {
    if (destructivePurgesLocal(action, isSecret)) deps.clearRoom(roomId);
    deps.exit();
  };
  if (action.kind === DESTRUCTIVE_KIND.blast) {
    deps.blast(roomId, purgeThenExit);
    return;
  }
  deps.leave(roomId);
  purgeThenExit();
}
