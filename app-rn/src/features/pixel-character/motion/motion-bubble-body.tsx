import type { ComponentProps } from 'react';

import { BubbleBody } from '@/features/chats/components/bubble-body';
import { redesignColors } from '@/theme/redesign';

import { matchInteraction } from './interaction-rules';
import { useMotionStore } from './motion-store';
import { motionTextDigest, replayChatMotion } from './use-chat-motions';

/** 재생한 행만 구독해 프레임 전환이 목록 memo를 깨지 않게 한다. */
export function MotionBubbleBody({
  roomId,
  messageId,
  eligible,
  ...props
}: ComponentProps<typeof BubbleBody> & { roomId: string; messageId: string; eligible: boolean }) {
  const mark = useMotionStore((s) =>
    s.enabled && eligible ? s.rooms[roomId]?.marks[messageId] : undefined,
  );
  const match =
    mark && motionTextDigest(props.text) === mark.digest ? matchInteraction(props.text) : null;
  const played = match !== null && match.kind === mark?.kind;
  return (
    <BubbleBody
      {...props}
      {...(played
        ? {
            highlights: [match],
            highlightStyle: [
              props.highlightStyle,
              { textDecorationLine: 'underline' as const },
              !props.mine && { color: redesignColors.lime },
            ],
            onHighlightPress: () => replayChatMotion(roomId, messageId),
          }
        : {})}
    />
  );
}
