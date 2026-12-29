import { act, renderHook, waitFor } from '@testing-library/react-native';

import {
  useDevicePublicKey,
  useDevicePublicKeyByUser,
  useRegisterDevice,
  useResetDeviceBinding,
} from '@/api/hooks/useDevices';

import { createQueryWrapper, okJson } from './test-query-client';

import deviceRegisterFixture from '../fixtures/rest/device_register.json';
import devicePublicKeyFixture from '../fixtures/rest/device_public_key.json';

/**
 * Devices/keys hooks (P4). Verifies the wire contract each hook produces against
 * the frozen server routes — query path + schema parse, and mutation
 * method/path/body. fetch is mocked; no network. Mutation results are read from
 * the resolved `mutateAsync` value (deterministic), not `result.current.data`.
 */

describe('useRegisterDevice', () => {
  it('POSTs the device body to /devices/register and parses the reply', async () => {
    const fetchMock = jest.fn().mockResolvedValue(okJson(deviceRegisterFixture));
    global.fetch = fetchMock as unknown as typeof fetch;

    const { result } = await renderHook(() => useRegisterDevice(), {
      wrapper: createQueryWrapper(),
    });
    let registered: Awaited<ReturnType<typeof result.current.mutateAsync>> | undefined;
    await act(async () => {
      registered = await result.current.mutateAsync({
        device_name: 'Pixel 8 (software module)',
        device_enc_public_key: 'ENC_PUBLIC_KEY',
        device_id: 'dev_1a2b3c4d',
        module_id: 'software-dev_1a2b3c4d',
        module_public_key_fingerprint: 'ac8d72b1',
      });
    });

    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain('/devices/register');
    expect(init.method).toBe('POST');
    const body = JSON.parse(init.body);
    expect(body.device_name).toBe('Pixel 8 (software module)');
    expect(body.device_id).toBe('dev_1a2b3c4d');
    expect(registered?.device_id).toBe('dev_1a2b3c4d');
    expect(registered?.user_id).toBe('alice');
  });
});

describe('useDevicePublicKey', () => {
  it('GETs /keys/{deviceId} and parses the SPKI public keys', async () => {
    const fetchMock = jest.fn().mockResolvedValue(okJson(devicePublicKeyFixture));
    global.fetch = fetchMock as unknown as typeof fetch;

    const { result } = await renderHook(() => useDevicePublicKey('dev_1a2b3c4d'), {
      wrapper: createQueryWrapper(),
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(String(fetchMock.mock.calls[0][0])).toContain('/keys/dev_1a2b3c4d');
    expect(result.current.data?.device_enc_public_key).toMatch(/^MFkwEwYHKoZIzj0/);
  });

  it('stays disabled (no fetch) for an empty deviceId', async () => {
    const fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;

    const { result } = await renderHook(() => useDevicePublicKey(''), {
      wrapper: createQueryWrapper(),
    });

    expect(result.current.fetchStatus).toBe('idle');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('useDevicePublicKeyByUser', () => {
  it('GETs the active device key at /keys/by-user/{username}', async () => {
    const fetchMock = jest.fn().mockResolvedValue(okJson(devicePublicKeyFixture));
    global.fetch = fetchMock as unknown as typeof fetch;

    const { result } = await renderHook(() => useDevicePublicKeyByUser('alice'), {
      wrapper: createQueryWrapper(),
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(String(fetchMock.mock.calls[0][0])).toContain('/keys/by-user/alice');
    expect(result.current.data?.device_id).toBe('dev_1a2b3c4d');
  });
});

describe('useResetDeviceBinding', () => {
  it('DELETEs /devices/binding and parses the ok body', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValue(okJson({ status: 'ok', message: 'Module binding cleared' }));
    global.fetch = fetchMock as unknown as typeof fetch;

    const { result } = await renderHook(() => useResetDeviceBinding(), {
      wrapper: createQueryWrapper(),
    });
    let reset: Awaited<ReturnType<typeof result.current.mutateAsync>> | undefined;
    await act(async () => {
      reset = await result.current.mutateAsync();
    });

    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain('/devices/binding');
    expect(init.method).toBe('DELETE');
    expect(reset?.status).toBe('ok');
  });
});
