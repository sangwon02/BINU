import { conversationOpenRoute } from '@/features/chats/entry-routes';
import { isSecretRoomId } from '@/features/share/share-intake-model';

const EPOCH_DIRECT = `se_${'a'.repeat(32)}`;
const EPOCH_GROUP = `sg_e_${'b'.repeat(64)}`;

it.each([EPOCH_DIRECT, EPOCH_GROUP])('%s is a secret room for sharing and routing', (room) => {
  expect(isSecretRoomId(room)).toBe(true);
  expect(conversationOpenRoute(room, false)).toMatchObject({ params: { secret: '1' } });
});

it.each(['bob', 'g_abc', 'seoul', 'se'])('%s stays a normal room', (room) => {
  expect(isSecretRoomId(room)).toBe(false);
});
