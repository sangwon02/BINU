import {
  deviceBindingResetResponseSchema,
  devicePublicKeyResponseSchema,
  deviceRegisterResponseSchema,
} from '@/api/schemas/devices';

import keyFixture from '../fixtures/rest/device_public_key.json';
import registerFixture from '../fixtures/rest/device_register.json';

describe('deviceRegisterResponseSchema', () => {
  it('1. parses the real /devices/register response preserving types', () => {
    const parsed = deviceRegisterResponseSchema.parse(registerFixture);
    expect(parsed.device_id).toBe('dev_1a2b3c4d');
    expect(parsed.user_id).toBe('alice');
    expect(parsed.module_public_key_fingerprint).toMatch(/^ac8d72b1/);
    expect(parsed.bound_at).toBe('2026-06-24T10:00:00+00:00');
  });

  it('2. leaves nullish optionals undefined when absent', () => {
    const parsed = deviceRegisterResponseSchema.parse({
      device_id: 'dev_x',
      user_id: 'bob',
      device_name: 'Phone',
    });
    expect(parsed.module_id).toBeUndefined();
    expect(parsed.bound_at).toBeUndefined();
  });

  it('3. tolerates and strips unknown keys', () => {
    const parsed = deviceRegisterResponseSchema.parse({ ...registerFixture, server_extra: 1 });
    expect(parsed).not.toHaveProperty('server_extra');
  });

  it('4. rejects when the required device_id is missing', () => {
    const { device_id: _omit, ...rest } = registerFixture;
    expect(() => deviceRegisterResponseSchema.parse(rest)).toThrow();
  });
});

describe('devicePublicKeyResponseSchema', () => {
  it('1. parses /keys/{id} preserving the SPKI keys', () => {
    const parsed = devicePublicKeyResponseSchema.parse(keyFixture);
    expect(parsed.device_id).toBe('dev_1a2b3c4d');
    expect(parsed.device_enc_public_key).toMatch(/^MFkwEwYHKoZIzj0/);
  });

  it('2. allows null enc/phone keys (unregistered device)', () => {
    const parsed = devicePublicKeyResponseSchema.parse({
      device_id: 'dev_x',
      user_id: 'bob',
      device_enc_public_key: null,
      phone_binding_public_key: null,
    });
    expect(parsed.device_enc_public_key).toBeNull();
  });

  it('3. tolerates and strips unknown keys', () => {
    const parsed = devicePublicKeyResponseSchema.parse({ ...keyFixture, extra: true });
    expect(parsed).not.toHaveProperty('extra');
  });

  it('4. rejects when the required user_id is missing', () => {
    const { user_id: _omit, ...rest } = keyFixture;
    expect(() => devicePublicKeyResponseSchema.parse(rest)).toThrow();
  });
});

describe('deviceBindingResetResponseSchema', () => {
  it('parses the DELETE /devices/binding ok body', () => {
    expect(
      deviceBindingResetResponseSchema.parse({ status: 'ok', message: 'Module binding cleared' }),
    ).toEqual({ status: 'ok', message: 'Module binding cleared' });
  });
});
