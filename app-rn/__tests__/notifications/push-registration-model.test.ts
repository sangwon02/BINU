import {
  toPushRegisterBody,
  type DevicePushTokenLike,
} from '@/features/notifications/push-registration-model';

const DEVICE_ID = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';

function token(over: Partial<DevicePushTokenLike>): DevicePushTokenLike {
  return { type: 'android', data: 'fcm-token-xyz', ...over };
}

describe('toPushRegisterBody', () => {
  it('builds the register body for a native FCM token', () => {
    expect(toPushRegisterBody(token({}), DEVICE_ID)).toEqual({
      token: 'fcm-token-xyz',
      platform: 'android',
      device_id: DEVICE_ID,
    });
  });

  it('accepts ios', () => {
    expect(toPushRegisterBody(token({ type: 'ios', data: 'apns' }), DEVICE_ID)?.platform).toBe(
      'ios',
    );
  });

  it('never sends a username — the server takes it from the Bearer token', () => {
    expect(Object.keys(toPushRegisterBody(token({}), DEVICE_ID) ?? {}).sort()).toEqual([
      'device_id',
      'platform',
      'token',
    ]);
  });

  it('sends the app language when given (2026-10-24) — the server picks the push copy by it', () => {
    expect(toPushRegisterBody(token({}), DEVICE_ID, 'en')).toEqual({
      token: 'fcm-token-xyz',
      platform: 'android',
      device_id: DEVICE_ID,
      language: 'en',
    });
    expect(toPushRegisterBody(token({}), DEVICE_ID, 'ko')?.language).toBe('ko');
    expect(Object.keys(toPushRegisterBody(token({}), DEVICE_ID, 'ko') ?? {}).sort()).toEqual([
      'device_id',
      'language',
      'platform',
      'token',
    ]);
  });

  it('sends the chosen notification sound (2026-10-30 · 1-6) — old apps send none, so the server keeps their old channel', () => {
    expect(toPushRegisterBody(token({}), DEVICE_ID, 'ko', '4')?.notify_sound).toBe('4');
    expect(toPushRegisterBody(token({}), DEVICE_ID, 'ko')).not.toHaveProperty('notify_sound');
  });

  it('rejects an unsupported platform rather than POSTing a 422', () => {
    expect(toPushRegisterBody(token({ type: 'web' }), DEVICE_ID)).toBeNull();
    expect(toPushRegisterBody(token({ type: '' }), DEVICE_ID)).toBeNull();
  });

  it('rejects a non-string / empty token payload (web returns a subscription object)', () => {
    expect(toPushRegisterBody(token({ data: { endpoint: 'https://x' } }), DEVICE_ID)).toBeNull();
    expect(toPushRegisterBody(token({ data: '' }), DEVICE_ID)).toBeNull();
    expect(toPushRegisterBody(token({ data: undefined }), DEVICE_ID)).toBeNull();
  });

  it('rejects a missing device id', () => {
    expect(toPushRegisterBody(token({}), '')).toBeNull();
  });
});
