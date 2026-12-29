import { endpoints } from '@/api/endpoints';

describe('endpoints (P3 context-gate paths)', () => {
  it('builds the policy / secret-key / per-sender-key / blast paths', () => {
    expect(endpoints.conversationPolicy('r_1a2b3c4d')).toBe('/conversations/r_1a2b3c4d/policy');
    expect(endpoints.conversationSecretKeyMeta('r_1a2b3c4d')).toBe(
      '/conversations/r_1a2b3c4d/secret-key-meta',
    );
    expect(endpoints.conversationPerSenderKeys('r_1a2b3c4d')).toBe(
      '/conversations/r_1a2b3c4d/per-sender-keys',
    );
    expect(endpoints.conversationPerSenderKey('r_1a2b3c4d', 'alice')).toBe(
      '/conversations/r_1a2b3c4d/per-sender-keys/alice',
    );
    expect(endpoints.conversationBlast('r_1a2b3c4d')).toBe('/conversations/r_1a2b3c4d/blast');
  });
});
