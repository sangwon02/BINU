import type { Translate } from '@/features/i18n/language-store';

import { POLICY_MODULE_STATE, type PolicyModuleState } from '../send/policy-module-state';
import {
  POLICY_FILE_KEY,
  POLICY_HIT_KIND,
  POLICY_SECTION,
  type PolicyHit,
  type PolicyHitKind,
} from '../types';
import { BUILTIN_FORMAT, BUILTIN_FORMAT_LABEL, builtinFormatOf } from './builtin-rules';

/**
 * 입력 중 라임이 한 줄 · 스크린리더 문장 · SEND 확인 창 문구 — 제안서 §5 표 · 설계서 v1.8 9절 "카드와 모듈 상태".
 *
 * 카드 제목 · 형식 이름을 그대로 쓴다. 여럿이 걸리면 맨 앞 하나 + "외 N개". 모듈은 등록한 사람에게만
 * 말한다 — 미등록이면 모듈 · 비밀방을 꺼내지 않는다. 공유 링크는 열어 보지 않으니 단정하지 않는다.
 */

/** 되돌릴 수 없는 것부터 — 형식(① 기본 · 파일) > 파일 형식 > 용어 > 카드(②, 판정 결과). */
const KIND_ORDER: Readonly<Record<PolicyHitKind, number>> = {
  [POLICY_HIT_KIND.format]: 0,
  [POLICY_HIT_KIND.pattern]: 1,
  [POLICY_HIT_KIND.term]: 2,
  [POLICY_HIT_KIND.card]: 3,
};

/** 같은 열쇠는 하나로, 순서는 위 표(같은 종류끼리는 들어온 순서). */
export function orderPolicyHits(hits: readonly PolicyHit[]): PolicyHit[] {
  const unique: PolicyHit[] = [];
  for (const hit of hits) if (!unique.some((h) => h.key === hit.key)) unique.push(hit);
  return unique
    .map((hit, i) => ({ hit, i }))
    .sort((a, b) => KIND_ORDER[a.hit.kind] - KIND_ORDER[b.hit.kind] || a.i - b.i)
    .map((x) => x.hit);
}

/** 걸린 것을 말하는 첫 문장. 걸린 게 없으면 null. */
export function policySubjectText(hits: readonly PolicyHit[], t: Translate): string | null {
  const ordered = orderPolicyHits(hits);
  const top = ordered[0];
  if (top === undefined) return null;
  const more = ordered.length - 1;
  const moreKo = more > 0 ? ` 외 ${more}개` : '';
  const moreEn = more > 0 ? ` and ${more} more` : '';
  const format = builtinFormatOf(top);
  if (format === BUILTIN_FORMAT.link) {
    return t(
      `It contains a "share link"${moreEn}. Anyone who gets the link may be able to open it.`,
      `「공유 링크」${moreKo}가 들어 있어요. 링크를 받은 사람도 열 수 있는 공유 설정일 수 있어요.`,
    );
  }
  switch (top.kind) {
    case POLICY_HIT_KIND.card:
      return top.origin === POLICY_FILE_KEY.base
        ? t(
            `This may fall under "${top.label}"${moreEn}.`,
            `「${top.label}」${moreKo}에 해당할 수 있어요.`,
          )
        : t(
            `This may fall under "${top.label}"${moreEn} in your security file.`,
            `보안 파일의 「${top.label}」${moreKo}에 해당할 수 있어요.`,
          );
    case POLICY_HIT_KIND.term: {
      const check = top.section === POLICY_SECTION.check;
      return t(
        `It contains ${check ? 'an "AI check"' : 'a "Warn now"'} term from your security file${moreEn}.`,
        `보안 파일의 「${check ? 'AI 확인' : '바로 경고'}」 용어${moreKo}가 들어 있어요.`,
      );
    }
    default: {
      const en = format === null ? top.label : BUILTIN_FORMAT_LABEL[format].en;
      return t(
        `It contains something formatted like "${en}"${moreEn}.`,
        `「${top.label}」 형식${more > 0 ? `${moreKo}가` : '이'} 들어 있어요.`,
      );
    }
  }
}

/** 라임이 말풍선 한 줄 — `em` 은 굵게(항목 · 형식 이름), 넘치면 이것만 줄인다. */
export interface PolicyLimeLine {
  lead: string;
  em: string;
  tail: string;
  /** 좁을 때의 앞말 — 라임이 말풍선이 이름 자리를 남기려고 쓴다. 없으면 `lead`. */
  shortLead?: string;
  /** 더 좁을 때의 꼬리 — "외 N개" 를 뺐다. 없으면 `tail`. */
  shortTail?: string;
}

/**
 * ‘이/가’ — 끝 글자 받침으로. 한글이 아니면 숫자(영·일·삼·육·칠·팔)와 영어 글자(L·M·N·R) 읽는 소리로 고르고,
 * 괄호 · 따옴표 같은 꾸밈은 건너뛴다.
 */
export function subjectJosa(word: string): '이' | '가' {
  const chars = Array.from(word.trim());
  for (let i = chars.length - 1; i >= 0; i -= 1) {
    const c = chars[i];
    const code = c.charCodeAt(0);
    if (code >= 0xac00 && code <= 0xd7a3) return (code - 0xac00) % 28 !== 0 ? '이' : '가';
    if (/[0-9]/.test(c)) return '013678'.includes(c) ? '이' : '가';
    if (/[A-Za-z]/.test(c)) return 'LMNRlmnr'.includes(c) ? '이' : '가';
  }
  return '가';
}

/**
 * 라임이 한 줄(입력창 위 라임이 옆) — 줄 높이에 맞춰 짧게. 비밀방 권유 · 모듈 안내는 SEND 확인 창에서 한다.
 * 보안 파일 항목은 "보안 파일의 「…」에 해당해요", 형식 · 용어는 "…가/이 들어 있어요". 여럿이면 "외 N개".
 * 자리가 모자라면 말풍선이 `shortLead`("보안 파일의 " 를 뗀 앞말) · `shortTail`("외 N개" 를 뗀 꼬리)을 쓴다.
 */
export function policyLimeLine(hits: readonly PolicyHit[], t: Translate): PolicyLimeLine | null {
  const ordered = orderPolicyHits(hits);
  const top = ordered[0];
  if (top === undefined) return null;
  const more = ordered.length - 1;
  const moreKo = more > 0 ? ` 외 ${more}개` : '';
  const moreEn = more > 0 ? ` and ${more} more` : '';
  switch (top.kind) {
    case POLICY_HIT_KIND.card: {
      const cardTail = (en: string, ko: string) => t(`"${en}`, `」${ko}에 해당해요`);
      return top.origin === POLICY_FILE_KEY.base
        ? {
            lead: t('Matches "', '「'),
            em: top.label,
            tail: cardTail(moreEn, moreKo),
            shortTail: cardTail('', ''),
          }
        : {
            lead: t('Security file: "', '보안 파일의 「'),
            em: top.label,
            tail: cardTail(moreEn, moreKo),
            shortLead: t('"', '「'),
            shortTail: cardTail('', ''),
          };
    }
    case POLICY_HIT_KIND.term:
      return {
        lead: t('Contains a ', '보안 파일의 '),
        em: t('security file term', '용어'),
        tail: t(moreEn, `${moreKo}가 들어 있어요`),
        shortLead: t('Contains a ', ''),
        shortTail: t('', '가 들어 있어요'),
      };
    default: {
      const format = builtinFormatOf(top);
      const en = format === null ? top.label : BUILTIN_FORMAT_LABEL[format].en;
      return {
        lead: t('Contains ', ''),
        em: t(en, top.label),
        tail: t(moreEn, `${moreKo}${more > 0 ? '가' : subjectJosa(top.label)} 들어 있어요`),
        shortTail: t('', `${subjectJosa(top.label)} 들어 있어요`),
      };
    }
  }
}

/** 입력 중 알림의 온 문장(스크린리더가 읽는다) — 걸린 것 + 모듈 상태별 꼬리. */
export function policyHintText(
  hits: readonly PolicyHit[],
  moduleState: PolicyModuleState,
  t: Translate,
): string | null {
  const subject = policySubjectText(hits, t);
  if (subject === null) return null;
  switch (moduleState) {
    case POLICY_MODULE_STATE.connected:
      return `${subject} ${t('Sending it in a secret chat is recommended.', '비밀방으로 보내는 걸 권해요.')}`;
    case POLICY_MODULE_STATE.detached:
      return `${subject} ${t('Please attach your module.', '모듈을 붙여 주세요.')}`;
    default:
      return subject;
  }
}

export interface PolicySendCardCopy {
  title: string;
  body: string;
  checking: string;
  secretLabel: string;
  anywayLabel: string;
}

/** SEND 카드 — 연결이면 비밀방을 묻고, 떨어졌으면 붙이라 하고, 미등록이면 그대로 보낼지만 묻는다. */
export function policySendCardCopy(
  hits: readonly PolicyHit[],
  moduleState: PolicyModuleState,
  t: Translate,
): PolicySendCardCopy {
  const subject = policySubjectText(hits, t) ?? '';
  const ask =
    moduleState === POLICY_MODULE_STATE.connected
      ? t('Send it in a secret chat?', '비밀방으로 보낼까요?')
      : moduleState === POLICY_MODULE_STATE.detached
        ? t(
            'Attach your module to send it in a secret chat.',
            '모듈을 붙이면 비밀방으로 보낼 수 있어요.',
          )
        : t('Send it anyway?', '그대로 보낼까요?');
  return {
    title: t('Check before sending', '보내기 전에 확인해 주세요'),
    body: subject === '' ? ask : `${subject} ${ask}`,
    checking: t('Checking before sending…', '보내기 전에 확인하고 있어요…'),
    secretLabel: t('Secret chat', '비밀방으로'),
    anywayLabel: t('Send anyway', '그대로 보내기'),
  };
}

/** SEND 때 판정이 1.5초 안에 끝나지 않았을 때. */
export function policyCheckTimeoutText(t: Translate): string {
  return t(
    "Some items couldn't be checked. Send again to send it as is.",
    '일부 항목을 확인하지 못했어요. 다시 보내면 그대로 보내요.',
  );
}

export function policySecretFailedText(t: Translate): string {
  return t(
    "Couldn't open the secret chat. Your draft is still here.",
    '비밀방을 열지 못했어요. 쓰던 글은 그대로 있어요.',
  );
}
