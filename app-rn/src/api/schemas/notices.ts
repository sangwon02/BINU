import { z } from 'zod';

// 서버의 공지 파일 제한과 맞춘다. 시간대가 없는 날짜는 기기마다 달라져 받지 않는다.
const noticeDateTime = z.iso.datetime({ offset: true });

export const noticeSchema = z
  .object({
    id: z.string().min(1).max(128),
    title: z.string().min(1).max(160),
    body: z.string().min(1).max(20_000),
    starts_at: noticeDateTime,
    ends_at: noticeDateTime.nullable(),
  })
  .refine(
    (notice) =>
      notice.ends_at === null || Date.parse(notice.ends_at) > Date.parse(notice.starts_at),
  );

export const activeNoticesResponseSchema = z.object({
  notices: z.array(noticeSchema),
  server_time: noticeDateTime,
});

export type Notice = z.infer<typeof noticeSchema>;
export type ActiveNoticesResponse = z.infer<typeof activeNoticesResponseSchema>;
