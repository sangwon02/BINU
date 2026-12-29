import { useLanguageStore } from '@/features/i18n/language-store';
import {
  BIO_MAX_LEN,
  NICKNAME_MAX_LEN,
  validateBio,
  validateHandle,
  validateNickname,
} from '@/features/profile/validation';

/**
 * HandleValidator RN 등가 테스트 — Kotlin `HandleValidatorTest.kt` 와 동일한 케이스.
 * 서버 `validate_handle` 정규식과 1:1 매칭이어야 하므로 스펙 §2.1/§2.2 대로 검증.
 */

describe('validateHandle — 정상 케이스 (spec §2.1)', () => {
  it('accepts simple lowercase', () => {
    const result = validateHandle('yswooseok');
    expect(result.ok).toBe(true);
  });

  it('accepts digits and underscores', () => {
    const result = validateHandle('user_a7b3k9');
    expect(result.ok).toBe(true);
  });

  it('accepts single character', () => {
    expect(validateHandle('a').ok).toBe(true);
  });

  it('accepts 30 character handle', () => {
    expect(validateHandle('a'.repeat(30)).ok).toBe(true);
  });

  it('accepts middle dots', () => {
    expect(validateHandle('a.b.c').ok).toBe(true);
  });

  it('trims surrounding whitespace', () => {
    const result = validateHandle('  abc  ');
    expect(result.ok && result.normalized).toBe('abc');
  });
});

describe('validateHandle — 위반 케이스 (spec §2.1)', () => {
  it('rejects uppercase (no auto-lowercase)', () => {
    // 대문자 자동 변환 없음 — 명시적으로 invalid.
    expect(validateHandle('Yswooseok').ok).toBe(false);
  });

  it('rejects empty', () => {
    expect(validateHandle('').ok).toBe(false);
  });

  it('rejects blank', () => {
    expect(validateHandle('   ').ok).toBe(false);
  });

  it('rejects over 30 characters', () => {
    expect(validateHandle('a'.repeat(31)).ok).toBe(false);
  });

  it('rejects special characters', () => {
    expect(validateHandle('hello!').ok).toBe(false);
    expect(validateHandle('hello world').ok).toBe(false);
    expect(validateHandle('a-b').ok).toBe(false);
  });

  it('rejects leading dot', () => {
    expect(validateHandle('.abc').ok).toBe(false);
  });

  it('rejects trailing dot', () => {
    expect(validateHandle('abc.').ok).toBe(false);
  });

  it('rejects double dots', () => {
    expect(validateHandle('a..b').ok).toBe(false);
  });

  it('rejects korean', () => {
    expect(validateHandle('우석').ok).toBe(false);
  });
});

describe('validateNickname (spec §2.2)', () => {
  it('accepts korean and emoji', () => {
    expect(validateNickname('우석').ok).toBe(true);
    expect(validateNickname('Alex 😎').ok).toBe(true);
  });

  it('rejects empty', () => {
    expect(validateNickname('').ok).toBe(false);
    expect(validateNickname('  ').ok).toBe(false);
  });

  it('rejects over 30 characters', () => {
    expect(validateNickname('가'.repeat(NICKNAME_MAX_LEN + 1)).ok).toBe(false);
  });

  it('trims + normalizes', () => {
    const result = validateNickname('  Alice  ');
    expect(result.ok && result.normalized).toBe('Alice');
  });
});

describe('validateBio', () => {
  it('accepts empty (= 삭제)', () => {
    const result = validateBio('');
    expect(result.ok && result.normalized).toBe('');
  });

  it('accepts null/undefined as empty', () => {
    const r1 = validateBio(null);
    const r2 = validateBio(undefined);
    expect(r1.ok && r1.normalized).toBe('');
    expect(r2.ok && r2.normalized).toBe('');
  });

  it('accepts up to 150 characters', () => {
    expect(validateBio('a'.repeat(BIO_MAX_LEN)).ok).toBe(true);
  });

  it('rejects over 150 characters', () => {
    expect(validateBio('a'.repeat(BIO_MAX_LEN + 1)).ok).toBe(false);
  });
});

describe('검증 문구 — 표시 언어', () => {
  it('영어 표시는 영문 문구 · 사유는 code 로 준다', () => {
    const r = validateHandle('a..b');
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.code).toBe('period-repeat');
      expect(r.message).toBe("An ID can't have two periods (.) in a row.");
    }
    const edge = validateHandle('.abc');
    expect(!edge.ok && edge.code).toBe('period-edge');
  });

  it('한국어 표시는 예전 문구 그대로', () => {
    useLanguageStore.setState({ language: 'ko' });
    const r = validateHandle('a..b');
    expect(!r.ok && r.message).toBe('마침표(.)를 연속으로 사용할 수 없어요.');
    const n = validateNickname('');
    expect(!n.ok && n.message).toBe('닉네임을 입력해 주세요.');
    const b = validateBio('a'.repeat(BIO_MAX_LEN + 1));
    expect(!b.ok && b.message).toBe(`상태메시지는 최대 ${BIO_MAX_LEN}자입니다.`);
  });
});
