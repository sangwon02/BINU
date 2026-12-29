import { mediaViewerRoute } from '@/features/media/media-routes';

describe('mediaViewerRoute', () => {
  it('builds the viewer route with messageId + conversationId params', () => {
    expect(mediaViewerRoute('m1', 'c1')).toEqual({
      pathname: '/media/[messageId]',
      params: { messageId: 'm1', conversationId: 'c1' },
    });
  });

  it('carries the ids verbatim (no normalization)', () => {
    const route = mediaViewerRoute('99', 'dm::alice::bob');
    expect(route.params.messageId).toBe('99');
    expect(route.params.conversationId).toBe('dm::alice::bob');
  });
});
