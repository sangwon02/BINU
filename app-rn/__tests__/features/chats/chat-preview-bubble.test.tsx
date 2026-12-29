/** 미리보기 시트는 대화방처럼 그린다 — 봉투 원문이 글자로 새지 않는다. */

import { render } from '@testing-library/react-native';

import { PreviewBubble } from '@/features/chats/components/chat-preview-bubble';
import type { PreviewMessage } from '@/features/chats/components/chat-preview-sheet';
import { encodeMediaBodyText } from '@/features/chats/normal-media-body-codec';
import { encodeReplyBodyText } from '@/features/chats/normal-reply-body-codec';

jest.mock('@/features/chats/components/normal-media-message-bubble', () => {
  const { Text: MockText } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    NormalMediaMessageBubble: ({ filename }: { filename?: string }) => (
      <MockText testID="photo-bubble">{filename}</MockText>
    ),
  };
});
jest.mock('@/features/chats/components/media-album-grid', () => {
  const { Text: MockText } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    MediaAlbumGrid: ({ members }: { members: unknown[] }) => (
      <MockText testID="album-grid">{members.length}</MockText>
    ),
  };
});

const photoBody = encodeMediaBodyText(
  {
    contentType: 'image/jpeg',
    originalSize: 1024,
    attachmentId: 'att',
    digest: new Uint8Array(32),
    mediaKey: new Uint8Array(32),
    mediaNonce: new Uint8Array(12),
  },
  { filename: 'IMG_8446.jpg' },
);

const message = (over: Partial<PreviewMessage>): PreviewMessage => ({
  messageId: 'a'.repeat(32),
  senderId: 'peer',
  bodyText: '사진을 보냈습니다',
  timeLabel: '오전 1:27',
  mine: false,
  ...over,
});

const show = (m: PreviewMessage, veiled = false) =>
  render(
    <PreviewBubble message={m} veiled={veiled} blockDownload={false} resolveName={(id) => id} />,
  );

it('사진은 사진 말풍선으로 그리고 봉투 글자를 찍지 않는다', async () => {
  const screen = await show(message({ raw: photoBody }));
  expect(screen.getByTestId('photo-bubble').props.children).toBe('IMG_8446.jpg');
  expect(screen.queryByText(/MEDIA|album/)).toBeNull();
});

it('묶음은 그리드 하나로 그린다', async () => {
  const members = [
    { messageId: 'm1', bodyText: photoBody },
    { messageId: 'm2', bodyText: photoBody },
  ];
  const screen = await show(message({ raw: photoBody, albumMembers: members }));
  expect(screen.getByTestId('album-grid').props.children).toBe(2);
});

it('눌러서 보기를 켠 방은 사진도 글도 가린다', async () => {
  const screen = await show(message({ raw: photoBody }), true);
  expect(screen.getByTestId(`chat-preview-veil-${'a'.repeat(32)}`)).toBeTruthy();
  expect(screen.queryByTestId('photo-bubble')).toBeNull();
});

it('보호 글(raw 없음)은 문구만 그린다', async () => {
  const screen = await show(message({ raw: null, bodyText: '가려진 메시지' }));
  expect(screen.getByText('가려진 메시지')).toBeTruthy();
});

it('풀 수 없는 봉투는 원문 대신 문구로 떨어진다', async () => {
  const broken = `${photoBody.slice(0, 12)}깨짐`;
  const screen = await show(message({ raw: broken, bodyText: '파일' }));
  expect(screen.queryByText(broken)).toBeNull();
  expect(screen.getByText('파일')).toBeTruthy();
});

it('답장은 인용과 본문으로 그린다', async () => {
  const raw = encodeReplyBodyText({ messageId: 'q', senderId: 'peer', snippet: '원글' }, '답글');
  const screen = await show(message({ raw, bodyText: '답글' }));
  expect(screen.getByText('원글')).toBeTruthy();
  expect(screen.getByText('답글')).toBeTruthy();
});
