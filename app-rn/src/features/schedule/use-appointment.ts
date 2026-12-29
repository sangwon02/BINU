import { useMemo } from 'react';

import { findAppointment, wallClockOf, type FoundAppointment } from './appointment-parser';

/**
 * 말풍선 · 입력창 글에서 약속을 찾는다. `text` 가 null 이면(미디어 · 카드 · 잠긴 메시지 ·
 * 비밀 스레드) 찾지 않는다.
 *
 * "지금" 은 글이 바뀔 때만 다시 잡는다 — 분 단위로 다시 그릴 이유가 없다(지난 약속인지만 가린다).
 */
export function useAppointment(text: string | null): FoundAppointment | null {
  return useMemo(() => (text ? findAppointment(text, wallClockOf(new Date())) : null), [text]);
}
