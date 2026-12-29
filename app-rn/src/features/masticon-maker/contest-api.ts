import type { MasticonId } from '@/features/chats/veil-masticon';
import { translate } from '@/features/i18n/language-store';

import { isValidCells, type MakerCells } from './maker-grid';

/**
 * 마스티콘 콘테스트 지원 — **지금은 목업이다.** 받아 둘 서버(테이블 · 엔드포인트 · 누가 지원작을
 * 보나)는 팀이 정할 일이라(CLAUDE.md "사람이 결정하는 것") 아직 없다. 서버가 생기면
 * `submitContestEntry` 안만 실제 요청으로 바꾸면 된다 — 화면은 이 함수만 부른다.
 *
 * 목업은 아무 데도 저장하지 않는다(콘솔에만 남긴다). 폰에 쌓아 두면 팀원이 볼 수도 없으면서
 * 로그아웃 정리 대상만 늘어난다.
 */

export const CONTEST_NAME_MAX = 20;
export const CONTEST_DESCRIPTION_MAX = 200;

export interface ContestEntry {
  /** 마스티콘 이름 — 필수. */
  name: string;
  /** 하고 싶은 말 — 선택. */
  description: string;
  /** 10×10 판(`#` 칠함 · `.` 빔). */
  cells: MakerCells;
  /** 고른 색 — 정해 둔 9색 중 하나. */
  color: MasticonId;
  /** 기본 마스티콘을 골라 색만 바꿨으면 그 캐릭터. 직접 그렸으면 null. */
  basedOn: MasticonId | null;
}

export interface ContestReceipt {
  id: string;
  submittedAt: string;
}

export class ContestSubmitError extends Error {}

export async function submitContestEntry(entry: ContestEntry): Promise<ContestReceipt> {
  const name = entry.name.trim();
  if (name.length === 0 || name.length > CONTEST_NAME_MAX) {
    throw new ContestSubmitError(
      translate('Check the Masticon name.', '마스티콘 이름을 확인해 주세요.'),
    );
  }
  if (entry.description.length > CONTEST_DESCRIPTION_MAX) {
    throw new ContestSubmitError(translate('The description is too long.', '설명이 너무 길어요.'));
  }
  if (!isValidCells(entry.cells) || !entry.cells.some((r) => r.includes('#'))) {
    throw new ContestSubmitError(translate('The drawing is empty.', '그림이 비어 있어요.'));
  }

  // TODO(server): POST /masticon-contest/entries — 스키마 · 인증 정책이 정해지면.
  await new Promise((resolve) => setTimeout(resolve, 600));
  const receipt = {
    id: `mock-${Date.now().toString(36)}`,
    submittedAt: new Date().toISOString(),
  };
  console.info('[masticon-contest] mock submit', {
    ...receipt,
    name,
    color: entry.color,
    basedOn: entry.basedOn,
  });
  return receipt;
}
