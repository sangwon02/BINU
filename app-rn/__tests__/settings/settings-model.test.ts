import { useLanguageStore } from '@/features/i18n/language-store';
import { MODULE_STATUS } from '@/features/module/types';
import {
  LOGOUT_ERROR_MESSAGE,
  buildSettingsView,
  logoutErrorMessage,
  moduleEntryLabel,
  moduleEntryMode,
  moduleFailureDisplayText,
  moduleStatusLabel,
  moduleStatusLabelWhileSearching,
  performLogout,
  shouldShowEnrollmentDialog,
} from '@/features/settings/settings-model';

describe('moduleStatusLabel', () => {
  it('labels every module status in Korean', () => {
    expect(moduleStatusLabel(MODULE_STATUS.off)).toBe('모듈 꺼짐');
    expect(moduleStatusLabel(MODULE_STATUS.ready)).toBe('모듈 준비됨');
    expect(moduleStatusLabel(MODULE_STATUS.awaitingEnrollment)).toBe('모듈 등록 대기');
    expect(moduleStatusLabel(MODULE_STATUS.error)).toBe('모듈 오류');
  });
});

describe('moduleStatusLabelWhileSearching', () => {
  it('OFF/ERROR read as 검색 중 while the auto-scan loop is active', () => {
    expect(moduleStatusLabelWhileSearching(MODULE_STATUS.off)).toBe('모듈 검색 중…');
    expect(moduleStatusLabelWhileSearching(MODULE_STATUS.error)).toBe('모듈 검색 중…');
  });
  it('other states keep their own label', () => {
    expect(moduleStatusLabelWhileSearching(MODULE_STATUS.ready)).toBe('모듈 준비됨');
    expect(moduleStatusLabelWhileSearching(MODULE_STATUS.connecting)).toBe('모듈 연결 중…');
    expect(moduleStatusLabelWhileSearching(MODULE_STATUS.awaitingEnrollment)).toBe(
      '모듈 등록 대기',
    );
  });
  it('buildSettingsView honors autoSearching', () => {
    const base = { username: 'a', nickname: 'A', moduleStatus: MODULE_STATUS.off };
    expect(buildSettingsView({ ...base, autoSearching: true }).moduleStatusLabel).toBe(
      '모듈 검색 중…',
    );
    expect(buildSettingsView(base).moduleStatusLabel).toBe('모듈 꺼짐');
  });
});

describe('shouldShowEnrollmentDialog', () => {
  it('is true only while awaiting enrollment', () => {
    expect(shouldShowEnrollmentDialog(MODULE_STATUS.awaitingEnrollment)).toBe(true);
    for (const s of [MODULE_STATUS.off, MODULE_STATUS.ready, MODULE_STATUS.connecting]) {
      expect(shouldShowEnrollmentDialog(s)).toBe(false);
    }
  });
});

describe('moduleEntryMode', () => {
  it('앵커가 없으면 등록이다', () => {
    expect(moduleEntryMode({ hasAnchor: false, moduleUnbound: false })).toBe('register');
    expect(moduleEntryLabel(moduleEntryMode({ hasAnchor: false, moduleUnbound: false }))).toBe(
      'Register Module',
    );
  });

  it('앵커가 있고 모듈이 주인을 부정하지 않으면 초기화다', () => {
    expect(moduleEntryMode({ hasAnchor: true, moduleUnbound: false })).toBe('reset');
    expect(moduleEntryLabel(moduleEntryMode({ hasAnchor: true, moduleUnbound: false }))).toBe(
      'Reset Module',
    );
  });

  it('모듈이 NOT_BOUND 로 답하면 앵커가 남아 있어도 등록이다', () => {
    // 초기화 명령이 모듈에는 닿았는데 응답을 못 받은 상태 — 모듈은 주인 없음,
    // 폰에는 앵커가 그대로. 여기서 "초기화" 라고 적히면 지울 주인이 없는 자리를
    // 누르게 된다 (2026-09-09 실기기 `0x73` 타임아웃).
    expect(moduleEntryMode({ hasAnchor: true, moduleUnbound: true })).toBe('register');
    expect(moduleEntryLabel(moduleEntryMode({ hasAnchor: true, moduleUnbound: true }))).toBe(
      'Register Module',
    );
  });

  it('한국어 표시에서는 예전 이름 그대로다', () => {
    useLanguageStore.setState({ language: 'ko' });
    expect(moduleEntryLabel('register')).toBe('모듈 등록');
    expect(moduleEntryLabel('reset')).toBe('모듈 초기화');
  });
});

describe('buildSettingsView', () => {
  it('prefers nickname for display, derives the @handle, and surfaces module state', () => {
    const view = buildSettingsView({
      username: 'alice',
      nickname: 'Alice',
      moduleStatus: MODULE_STATUS.awaitingEnrollment,
      moduleFailureMessage: '연결 실패',
    });
    expect(view.displayName).toBe('Alice');
    expect(view.handle).toBe('@alice');
    expect(view.moduleStatusLabel).toBe('모듈 등록 대기');
    expect(view.moduleFailureMessage).toBe('연결 실패');
    expect(view.showEnrollmentDialog).toBe(true);
  });

  it('falls back to username then "Me" when nickname is empty', () => {
    expect(
      buildSettingsView({ username: 'bob', nickname: '', moduleStatus: MODULE_STATUS.off })
        .displayName,
    ).toBe('bob');
    expect(
      buildSettingsView({ username: '', nickname: '', moduleStatus: MODULE_STATUS.off })
        .displayName,
    ).toBe('Me');
    expect(
      buildSettingsView({ username: '', nickname: '', moduleStatus: MODULE_STATUS.off }).handle,
    ).toBe('');
  });

  it('prefers profile handle over username when both are present', () => {
    // 스펙 §0: handle 이 있으면 우선. 없으면 username 으로 fallback.
    const view = buildSettingsView({
      username: 'alice',
      nickname: 'Alice',
      handle: 'ali.ce_1',
      moduleStatus: MODULE_STATUS.off,
    });
    expect(view.handle).toBe('@ali.ce_1');
  });
});

describe('performLogout (legacy GlobalSettingsViewModel.logout order)', () => {
  function spyDeps(calls: string[]) {
    return {
      unregisterPush: async () => {
        calls.push('unregisterPush');
      },
      resetModule: () => calls.push('resetModule'),
      clearQueries: () => calls.push('clearQueries'),
      clearMediaCache: () => calls.push('clearMediaCache'),
      signOut: async () => {
        calls.push('signOut');
      },
    };
  }

  // 저장된 대화(비밀 저장소 포함)는 지우지 않는다 (2026-10-20) — 같은 계정이 다시 로그인하면
  // 그대로 쓴다. 다른 계정 로그인 때 auth store 가 전체 삭제한다.
  it('clears module + caches + RAM media BEFORE signing out — saved chats stay', async () => {
    const calls: string[] = [];
    await performLogout(spyDeps(calls));
    expect(calls).toEqual([
      // unregisterPush first: it needs the Bearer token, which signOut clears (#34).
      'unregisterPush',
      'resetModule',
      'clearQueries',
      'clearMediaCache',
      'signOut',
    ]);
  });

  it('runs every cleanup in its OWN try/catch — one throw never skips the rest', async () => {
    const calls: string[] = [];
    const deps = spyDeps(calls);
    await performLogout({
      ...deps,
      resetModule: () => {
        throw new Error('module reset failed');
      },
    });
    // resetModule threw, yet the remaining wipes + signOut all still ran.
    expect(calls).toEqual(['unregisterPush', 'clearQueries', 'clearMediaCache', 'signOut']);
  });

  it('signs out even when the push-token unregister rejects (offline logout)', async () => {
    const calls: string[] = [];
    const deps = spyDeps(calls);
    await performLogout({
      ...deps,
      unregisterPush: async () => {
        throw new Error('network down');
      },
    });
    // A dead network must never strand the user signed-in.
    expect(calls).toEqual(['resetModule', 'clearQueries', 'clearMediaCache', 'signOut']);
  });
});

/**
 * 로그아웃 실패 토스트는 문구가 두 개고, 사용자가 **할 수 있는 일이 다르다**.
 * 끊긴 게 아닌데 "인터넷을 확인하라"고 하면 엉뚱한 곳을 고치게 되므로, 판정이
 * 안 되면 일반 문구로 떨어져야 한다.
 */
describe('logoutErrorMessage', () => {
  it('RN fetch 의 오프라인 throw 는 연결 문구다', () => {
    expect(logoutErrorMessage(new TypeError('Network request failed'))).toBe(
      LOGOUT_ERROR_MESSAGE.offline,
    );
    expect(logoutErrorMessage(new Error('Failed to fetch'))).toBe(LOGOUT_ERROR_MESSAGE.offline);
    expect(logoutErrorMessage(new Error('request timed out'))).toBe(LOGOUT_ERROR_MESSAGE.offline);
  });

  it('그 밖에는 일반 문구다 — 끊기지 않았는데 인터넷을 탓하지 않는다', () => {
    expect(logoutErrorMessage(new Error('SecureStore delete failed'))).toBe(
      LOGOUT_ERROR_MESSAGE.unknown,
    );
    expect(logoutErrorMessage('boom')).toBe(LOGOUT_ERROR_MESSAGE.unknown);
    expect(logoutErrorMessage(undefined)).toBe(LOGOUT_ERROR_MESSAGE.unknown);
    expect(logoutErrorMessage(null)).toBe(LOGOUT_ERROR_MESSAGE.unknown);
  });

  it('두 문구는 목업이 못 박은 값 그대로다', () => {
    expect(LOGOUT_ERROR_MESSAGE.offline).toBe('Check your internet connection and try again.');
    expect(LOGOUT_ERROR_MESSAGE.unknown).toBe('Something went wrong. Please try again later.');
  });
});

describe('moduleFailureDisplayText — 저장된 모듈 실패 문장은 그릴 때 옮긴다', () => {
  it('영어 화면: 아는 문장은 영어, 모르는 한국어 원문은 일반 안내, 영어 원문은 그대로', () => {
    expect(moduleFailureDisplayText('보안 모듈 연결이 끊어졌습니다.')).toBe(
      'The secure module was disconnected.',
    );
    expect(moduleFailureDisplayText('세션 복호화 실패 (GCM 태그 검증 실패)')).toBe(
      'Something went wrong. Try reconnecting.',
    );
    expect(moduleFailureDisplayText('timeout')).toBe('timeout');
  });

  it('한국어 화면: 저장된 문장을 그대로 보여 준다', () => {
    useLanguageStore.setState({ language: 'ko' });
    expect(moduleFailureDisplayText('보안 모듈 연결이 끊어졌습니다.')).toBe(
      '보안 모듈 연결이 끊어졌습니다.',
    );
    expect(moduleFailureDisplayText('세션 복호화 실패 (GCM 태그 검증 실패)')).toBe(
      '세션 복호화 실패 (GCM 태그 검증 실패)',
    );
  });
});
