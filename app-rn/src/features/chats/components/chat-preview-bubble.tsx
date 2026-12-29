import { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { MediaAlbumGrid } from '@/features/chats/components/media-album-grid';
import { useMyBubbleColors } from '@/features/chats/my-bubble-color';
import {
  decodeMediaBodyText,
  isMediaBodyText,
  messageIdHexToBytes,
} from '@/features/chats/normal-media-body-codec';
import { isReplyBodyText } from '@/features/chats/normal-reply-body-codec';
import { stripTtlBodyText } from '@/features/chats/normal-ttl-body-codec';
import { resolveReplyBody } from '@/features/chats/reply-view-model';
import { GameCard } from '@/features/games/components/game-card';
import { parseGameBody } from '@/features/games/game-body';
import { translate } from '@/features/i18n/language-store';
import { decodeMediaRefPayloadOrNull } from '@/features/media/media-envelope';
import { MEDIA_FILE_KIND, mediaFileKindOf } from '@/features/media/media-file-naming';
import { parseStickerBody } from '@/features/stickers/sticker-body';
import { StickerView } from '@/features/stickers/sticker-view';
import { redesignColors, redesignSurfaces } from '@/theme/redesign';

import {
  BUBBLE_FONT_SIZE,
  BUBBLE_LINE_HEIGHT,
  BUBBLE_PAD_X,
  BUBBLE_PAD_Y,
  BUBBLE_RADIUS,
  BUBBLE_TAIL_RADIUS,
} from '../bubble-metrics';
import { BubbleBody } from './bubble-body';
import type { PreviewMessage } from './chat-preview-sheet';
import { LargeVideoBubble } from './large-video-bubble';
import { NormalMediaMessageBubble } from './normal-media-message-bubble';
import { ReplyQuoteBlock } from './reply-quote';
import { BARE_VEIL_BUBBLE, VeilBlock } from './tap-to-reveal';

/**
 * 미리보기 시트의 말풍선 — 대화방에 보이는 그대로 그린다(사진 · 묶음 · 동영상 · 이모티콘 · 게임 · 답장 ·
 * 카드). 대화방과 같은 부품을 쓰고, 탭하면 사진 뷰어가 열린다. 답장 · 재시도처럼 대화방에서 하는 동작은
 * 없다 — 그건 '대화 열기' 뒤의 일이다.
 *
 * - `veiled`: 눌러서 보기를 켠 방이다. 대화방처럼 가리고, 미리보기에서는 열지 않는다.
 * - `raw` 가 없는 메시지(보호 글)는 `bodyText` 문구만 그린다 — 본문을 풀지 않는다.
 * - 풀 수 없는 봉투는 원문 대신 `bodyText` 문구로 떨어진다.
 */
export function PreviewBubble({
  message,
  veiled,
  blockDownload,
  resolveName,
}: {
  message: PreviewMessage;
  veiled: boolean;
  blockDownload: boolean;
  resolveName: (senderId: string) => string;
}) {
  const myColors = useMyBubbleColors();
  const { mine, albumMembers } = message;
  const raw = message.raw ?? null;
  const stripped = useMemo(() => (raw === null ? '' : stripTtlBodyText(raw)), [raw]);
  const reply = useMemo(() => resolveReplyBody(stripped), [stripped]);
  const largeVideo = useMemo(() => (raw === null ? null : decodeMediaRefPayloadOrNull(raw)), [raw]);
  const media = useMemo(() => {
    if (raw === null || !isMediaBodyText(raw)) return null;
    try {
      const decoded = decodeMediaBodyText(raw);
      const idBytes = messageIdHexToBytes(message.messageId);
      return idBytes === null ? null : { ...decoded, idBytes };
    } catch {
      return null;
    }
  }, [raw, message.messageId]);

  const plain = media === null && largeVideo === null && albumMembers === undefined;
  const sticker = plain ? parseStickerBody(reply.text) : null;
  const game = plain ? parseGameBody(reply.text) : null;
  const unreadable =
    raw === null ||
    (plain && (stripped.startsWith('MEDIA{') || isMediaBodyText(stripped))) ||
    (isReplyBodyText(stripped) && reply.quote === null) ||
    (plain && reply.text === '');
  const bareMedia =
    largeVideo !== null ||
    albumMembers !== undefined ||
    (media !== null &&
      [MEDIA_FILE_KIND.image, MEDIA_FILE_KIND.video].some(
        (kind) => kind === mediaFileKindOf(media.body.contentType),
      ));
  const bare = veiled || bareMedia || sticker !== null || game !== null;
  const textStyle = [styles.text, mine ? { color: myColors.headline } : styles.textTheirs];

  return (
    <View
      testID={`chat-preview-bubble-${message.messageId}`}
      style={[
        styles.bubble,
        mine ? [styles.bubbleMine, { backgroundColor: myColors.background }] : styles.bubbleTheirs,
        bare && BARE_VEIL_BUBBLE,
      ]}
    >
      {veiled ? (
        <VeilBlock mine={mine} testID={`chat-preview-veil-${message.messageId}`} />
      ) : unreadable ? (
        <Text style={textStyle}>{message.bodyText}</Text>
      ) : (
        <>
          {reply.quote !== null ? (
            <ReplyQuoteBlock
              quote={reply.quote}
              mine={mine}
              authorLabel={resolveName(reply.quote.senderId)}
            />
          ) : null}
          {largeVideo !== null ? (
            <LargeVideoBubble
              payload={largeVideo}
              mine={false}
              blockDownload={blockDownload}
              showPreview
            />
          ) : albumMembers !== undefined ? (
            <MediaAlbumGrid members={albumMembers} mine={mine} blockDownload={blockDownload} />
          ) : media !== null ? (
            <NormalMediaMessageBubble
              body={media.body}
              messageId={media.idBytes}
              mine={mine}
              blockDownload={blockDownload}
              {...(media.filename !== undefined && { filename: media.filename })}
            />
          ) : game !== null ? (
            <GameCard
              game={game}
              mine={mine}
              senderName={mine ? translate('Me', '나') : resolveName(message.senderId)}
            />
          ) : sticker !== null ? (
            <StickerView
              sticker={sticker}
              senderId={message.senderId}
              testID={`chat-preview-sticker-${message.messageId}`}
            />
          ) : (
            <BubbleBody text={reply.text} linkify mine={mine} textStyle={textStyle} />
          )}
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  bubble: {
    paddingHorizontal: BUBBLE_PAD_X,
    paddingVertical: BUBBLE_PAD_Y,
    borderRadius: BUBBLE_RADIUS,
  },
  bubbleMine: { borderTopRightRadius: BUBBLE_TAIL_RADIUS },
  // 대화방의 상대 말풍선 색(#232321)은 이 시트의 바탕색과 같아서, 한 단계 밝은 면을 쓴다.
  bubbleTheirs: {
    backgroundColor: redesignSurfaces.raised,
    borderTopLeftRadius: BUBBLE_TAIL_RADIUS,
  },
  text: { fontSize: BUBBLE_FONT_SIZE, lineHeight: BUBBLE_LINE_HEIGHT },
  textTheirs: { color: redesignColors.onDarkPrimary },
});
