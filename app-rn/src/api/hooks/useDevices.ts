import { useMutation, useQuery } from '@tanstack/react-query';

import { apiClient } from '@/api/client';
import { endpoints } from '@/api/endpoints';
import {
  deviceBindingResetResponseSchema,
  devicePublicKeyResponseSchema,
  deviceRegisterRequestSchema,
  deviceRegisterResponseSchema,
  type DeviceBindingResetResponse,
  type DevicePublicKeyResponse,
  type DeviceRegisterRequest,
  type DeviceRegisterResponse,
} from '@/api/schemas/devices';

/**
 * Devices / keys hooks (P4). Server state via TanStack Query; every response is
 * validated through its zod schema before reaching callers.
 */

/** `POST /devices/register` — register/refresh this device's enc public key. */
export function useRegisterDevice() {
  return useMutation<DeviceRegisterResponse, Error, DeviceRegisterRequest>({
    mutationFn: (body) =>
      apiClient.request(endpoints.devicesRegister, {
        method: 'POST',
        body: deviceRegisterRequestSchema.parse(body),
        schema: deviceRegisterResponseSchema,
      }),
  });
}

/** `GET /keys/{deviceId}` — a device's enc/phone public keys. */
export function useDevicePublicKey(deviceId: string) {
  return useQuery<DevicePublicKeyResponse>({
    queryKey: ['devices', 'key', deviceId],
    queryFn: () =>
      apiClient.request(endpoints.deviceKey(deviceId), {
        schema: devicePublicKeyResponseSchema,
      }),
    enabled: deviceId.length > 0,
  });
}

/** `GET /keys/by-user/{username}` — the active device key for a friend (secret wrap). */
export function useDevicePublicKeyByUser(username: string) {
  return useQuery<DevicePublicKeyResponse>({
    queryKey: ['devices', 'key-by-user', username],
    queryFn: () =>
      apiClient.request(endpoints.deviceKeyByUser(username), {
        schema: devicePublicKeyResponseSchema,
      }),
    enabled: username.length > 0,
  });
}

/** `DELETE /devices/binding` — dev-only module-binding reset. */
export function useResetDeviceBinding() {
  return useMutation<DeviceBindingResetResponse, Error, void>({
    mutationFn: () =>
      apiClient.request(endpoints.devicesBinding, {
        method: 'DELETE',
        schema: deviceBindingResetResponseSchema,
      }),
  });
}
