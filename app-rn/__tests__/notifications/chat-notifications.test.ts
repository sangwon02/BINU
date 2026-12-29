import type { WsMessageEvent } from '@/api/ws/events';
import { encodeMediaBodyText } from '@/features/chats/normal-media-body-codec';
import { encodeReplyBodyText } from '@/features/chats/normal-reply-body-codec';
import { encodeTtlBodyText } from '@/features/chats/normal-ttl-body-codec';
import { useLanguageStore } from '@/features/i18n/language-store';
import { encodeMediaRefPayload } from '@/features/media/media-envelope';
import {
  activeConversationIdFromPath,
  buildChatNotification,
  conversationIdFromNotificationData,
  isFriendRequestNotificationData,
  isSecretFromNotificationData,
  isSecretMessageFrame,
  mediaOnlyBody,
  normalMessageChannelName,
  notificationBodyPreview,
  secretMessageBody,
  secretMessageChannelName,
  type BuildChatNotificationDeps,
} from '@/features/notifications/chat-notification-model';

function frame(over: Partial<WsMessageEvent>): WsMessageEvent {
  return { type: 'message', ...over };
}

const DEPS: BuildChatNotificationDeps = {
  currentUsername: 'me',
  activeConversationId: null,
};

describe('isSecretMessageFrame (fail-closed)', () => {
  it('flags a ciphertext envelope', () => {
    expect(isSecretMessageFrame(frame({ ciphertext_body: 'AAAA', body_nonce: 'n' }))).toBe(true);
  });

  it('flags a room key version even without a ciphertext body', () => {
    expect(isSecretMessageFrame(frame({ room_key_version: 3 }))).toBe(true);
  });

  it('does not flag a plain normal-room frame', () => {
    expect(isSecretMessageFrame(frame({ text: 'hi' }))).toBe(false);
  });
});

describe('buildChatNotification', () => {
  it('uses the attachment filename instead of its encrypted media envelope', () => {
    const media = encodeMediaBodyText(
      {
        contentType: 'application/vnd.binu.drm',
        originalSize: 1024,
        attachmentId: 'att1',
        digest: new Uint8Array(32).fill(9),
        mediaKey: new Uint8Array(32).fill(7),
        mediaNonce: new Uint8Array(12).fill(8),
      },
      { filename: '보고서.pdf.binu' },
    );
    const wrapped = encodeTtlBodyText(
      5,
      encodeReplyBodyText({ messageId: 'id', senderId: 'me', snippet: '' }, media),
    );
    expect(notificationBodyPreview(wrapped)).toBe('보고서.pdf');
    expect(
      buildChatNotification(frame({ conversation_id: 'r1', from: 'minjun', text: media }), DEPS)
        ?.body,
    ).toBe('보고서.pdf');
  });

  it('does not expose a token JSON envelope in the notification body', () => {
    expect(notificationBodyPreview('{"token":"ey-secret","filename":"사진.jpg.binu"}')).toBe(
      '사진.jpg',
    );
    expect(notificationBodyPreview('{"token":"ey-secret"}')).toBe('File');
    expect(notificationBodyPreview('안녕')).toBe('안녕');
  });

  it('shows a large attachment name without exposing its file key', () => {
    const raw = encodeMediaRefPayload({
      type: 'video',
      mime: 'video/mp4',
      name: '여행.mp4',
      size: 1024,
      mediaId: 'media1',
      fileKey: new Uint8Array(32).fill(7),
      chunkSize: 1024,
      chunkCount: 1,
    });
    expect(notificationBodyPreview(raw)).toBe('여행.mp4');
  });

  it('builds a notification for an incoming normal message', () => {
    const built = buildChatNotification(
      frame({ conversation_id: 'r1', from: 'minjun', from_nickname: '민준', text: '  안녕  ' }),
      DEPS,
    );
    expect(built).toEqual({ conversationId: 'r1', title: '민준', body: '안녕', isSecret: false });
  });

  it('notifies a secret room with the FIXED content-free body — never the frame text (P0/P1)', () => {
    // Legacy ChatNotificationHelper parity: a bodyless "🔒 새 메시지가 도착했어요".
    // The message content must never appear — even if the frame carries a
    // plaintext `text` field alongside E2EE markers (fail-closed).
    const built = buildChatNotification(
      frame({ conversation_id: 'r_secret', from: 'minjun', ciphertext_body: 'AAAA' }),
      DEPS,
    );
    expect(built).toEqual({
      conversationId: 'r_secret',
      title: 'minjun',
      body: secretMessageBody(),
      isSecret: true,
    });
    const withLeakyText = buildChatNotification(
      frame({ conversation_id: 'r_secret', from: 'minjun', text: 'leak?', room_key_version: 1 }),
      DEPS,
    );
    expect(withLeakyText?.body).toBe(secretMessageBody());
    expect(withLeakyText?.isSecret).toBe(true);
  });

  it('suppresses a secret room already on screen and the sender’s own secret echo', () => {
    expect(
      buildChatNotification(
        frame({ conversation_id: 'r_secret', from: 'minjun', ciphertext_body: 'AAAA' }),
        { ...DEPS, activeConversationId: 'r_secret' },
      ),
    ).toBeNull();
    expect(
      buildChatNotification(
        frame({ conversation_id: 'r_secret', from: 'me', ciphertext_body: 'AAAA' }),
        DEPS,
      ),
    ).toBeNull();
  });

  it('suppresses the sender’s own echoed message', () => {
    expect(
      buildChatNotification(frame({ conversation_id: 'r1', from: 'me', text: 'hi' }), DEPS),
    ).toBeNull();
  });

  it('suppresses a message for the room already on screen (legacy !conversationIsActive)', () => {
    expect(
      buildChatNotification(frame({ conversation_id: 'r1', from: 'minjun', text: 'hi' }), {
        ...DEPS,
        activeConversationId: 'r1',
      }),
    ).toBeNull();
    // ...but a different room still notifies while that room is open.
    expect(
      buildChatNotification(frame({ conversation_id: 'r2', from: 'minjun', text: 'hi' }), {
        ...DEPS,
        activeConversationId: 'r1',
      }),
    ).not.toBeNull();
  });

  it('falls back to a generic body for a media-only message', () => {
    expect(
      buildChatNotification(
        frame({ conversation_id: 'r1', from: 'minjun', media_url: 'https://x/y.jpg' }),
        DEPS,
      )?.body,
    ).toBe('Sent media');
  });

  it('drops a frame with neither text nor media, and one with no room id', () => {
    expect(buildChatNotification(frame({ conversation_id: 'r1', from: 'a' }), DEPS)).toBeNull();
    expect(buildChatNotification(frame({ from: 'a', text: 'hi' }), DEPS)).toBeNull();
  });

  it('resolves the room id as conversation_id → room_id → room', () => {
    expect(
      buildChatNotification(
        frame({ conversation_id: 'c', room_id: 'r', room: 'x', from: 'a', text: 'hi' }),
        DEPS,
      )?.conversationId,
    ).toBe('c');
    expect(
      buildChatNotification(frame({ room_id: 'r', room: 'x', from: 'a', text: 'hi' }), DEPS)
        ?.conversationId,
    ).toBe('r');
    expect(
      buildChatNotification(frame({ room: 'x', from: 'a', text: 'hi' }), DEPS)?.conversationId,
    ).toBe('x');
  });

  it('titles with the sender username when no nickname, else a generic label', () => {
    expect(
      buildChatNotification(frame({ conversation_id: 'r1', from: 'minjun', text: 'hi' }), DEPS)
        ?.title,
    ).toBe('minjun');
    expect(buildChatNotification(frame({ conversation_id: 'r1', text: 'hi' }), DEPS)?.title).toBe(
      'New message',
    );
  });
});

describe('알림 문구 — 표시 언어', () => {
  afterEach(() => useLanguageStore.setState({ language: 'en' }));

  it('영어 모드에는 한국어가 없다', () => {
    expect(secretMessageBody()).toBe('🔒 You have a new message');
    expect(mediaOnlyBody()).toBe('Sent media');
    expect(normalMessageChannelName()).toBe('General chat messages');
    expect(secretMessageChannelName()).toBe('Secret chat messages');
  });

  it('한국어 모드 문구는 예전 그대로다', () => {
    useLanguageStore.setState({ language: 'ko' });
    expect(secretMessageBody()).toBe('🔒 새 메시지가 도착했어요');
    expect(mediaOnlyBody()).toBe('미디어를 보냈습니다');
    expect(normalMessageChannelName()).toBe('일반 채팅 메시지');
    expect(secretMessageChannelName()).toBe('비밀 채팅 메시지');
    expect(notificationBodyPreview('{"token":"ey-secret"}')).toBe('파일');
    expect(buildChatNotification(frame({ conversation_id: 'r1', text: 'hi' }), DEPS)?.title).toBe(
      '새 메시지',
    );
  });
});

describe('activeConversationIdFromPath', () => {
  it('extracts the open normal room', () => {
    expect(activeConversationIdFromPath('/chat/r1')).toBe('r1');
    expect(activeConversationIdFromPath('/chat/r1/')).toBe('r1');
    expect(activeConversationIdFromPath('/chat/a%20b')).toBe('a b');
  });

  it('extracts the open secret-group room — sg_ rooms render at /chat/[id] too', () => {
    expect(activeConversationIdFromPath('/chat/sg_room1')).toBe('sg_room1');
  });

  it('returns null off a chat screen — the gate is a provisioning step, not the thread', () => {
    expect(activeConversationIdFromPath('/')).toBeNull();
    expect(activeConversationIdFromPath('/chats')).toBeNull();
    expect(activeConversationIdFromPath('/gate/r_secret')).toBeNull();
    // Legacy MLS-lite route, deleted in P2-E — must no longer be treated as a thread.
    expect(activeConversationIdFromPath('/secret-group/sg_room1')).toBeNull();
  });
});

describe('isSecretFromNotificationData (tap → gate vs thread)', () => {
  it('reads the secret flag back, defaulting to false for legacy/malformed data', () => {
    expect(isSecretFromNotificationData({ conversationId: 'r1', isSecret: true })).toBe(true);
    expect(isSecretFromNotificationData({ conversationId: 'r1', isSecret: false })).toBe(false);
    expect(isSecretFromNotificationData({ conversationId: 'r1' })).toBe(false);
    expect(isSecretFromNotificationData(null)).toBe(false);
    expect(isSecretFromNotificationData('x')).toBe(false);
  });
});

describe('conversationIdFromNotificationData (tap → open room)', () => {
  it('reads the room id back off the data payload', () => {
    expect(conversationIdFromNotificationData({ conversationId: 'r1' })).toBe('r1');
  });

  it('returns null for anything else, so a malformed tap cannot navigate', () => {
    expect(conversationIdFromNotificationData(undefined)).toBeNull();
    expect(conversationIdFromNotificationData(null)).toBeNull();
    expect(conversationIdFromNotificationData({})).toBeNull();
    expect(conversationIdFromNotificationData({ conversationId: '' })).toBeNull();
    expect(conversationIdFromNotificationData({ conversationId: 42 })).toBeNull();
  });
});

describe('isFriendRequestNotificationData (tap → 받은 친구 요청 화면)', () => {
  it('recognises the server friend-request push', () => {
    const data = { type: 'friend_request', requestId: 'follow-alice-bob' };
    expect(isFriendRequestNotificationData(data)).toBe(true);
    // 방 id 가 없어 채팅방으로는 가지 않는다.
    expect(conversationIdFromNotificationData(data)).toBeNull();
  });

  it('is false for chat pushes and malformed data', () => {
    expect(isFriendRequestNotificationData({ conversationId: 'r1', sender: 'bob' })).toBe(false);
    expect(isFriendRequestNotificationData({ type: 'other' })).toBe(false);
    expect(isFriendRequestNotificationData(undefined)).toBe(false);
    expect(isFriendRequestNotificationData(null)).toBe(false);
    expect(isFriendRequestNotificationData('friend_request')).toBe(false);
  });
});
