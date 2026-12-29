import { z } from 'zod';

/** 한 플랫폼의 버전 안내 — 서버가 못 읽은 값은 null(안내 안 함). */
export const platformVersionSchema = z.object({
  latest: z.string().nullable(),
  min: z.string().nullable(),
  url: z.string(),
});

export const appVersionResponseSchema = z.object({
  ios: platformVersionSchema,
  android: platformVersionSchema,
});

export type PlatformVersion = z.infer<typeof platformVersionSchema>;
export type AppVersionResponse = z.infer<typeof appVersionResponseSchema>;
