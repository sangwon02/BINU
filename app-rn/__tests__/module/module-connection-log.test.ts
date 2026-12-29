import { useLanguageStore } from '@/features/i18n/language-store';
import {
  connectionEventForTransition,
  formatConnectionTime,
  useModuleConnectionLog,
} from '@/features/module/module-connection-log';
import { MODULE_STATUS } from '@/features/module/types';

describe('connectionEventForTransition', () => {
  it('logs "connected" on reaching READY', () => {
    expect(connectionEventForTransition(MODULE_STATUS.authenticating, MODULE_STATUS.ready)).toBe(
      'connected',
    );
    expect(connectionEventForTransition(MODULE_STATUS.off, MODULE_STATUS.ready)).toBe('connected');
  });

  it('logs "disconnected" on leaving READY for OFF/ERROR', () => {
    expect(connectionEventForTransition(MODULE_STATUS.ready, MODULE_STATUS.off)).toBe(
      'disconnected',
    );
    expect(connectionEventForTransition(MODULE_STATUS.ready, MODULE_STATUS.error)).toBe(
      'disconnected',
    );
  });

  it('ignores intermediate / non-edge transitions', () => {
    expect(connectionEventForTransition(MODULE_STATUS.off, MODULE_STATUS.discovering)).toBeNull();
    // error→off is not a fresh disconnect (we already logged it leaving READY).
    expect(connectionEventForTransition(MODULE_STATUS.error, MODULE_STATUS.off)).toBeNull();
    expect(connectionEventForTransition(MODULE_STATUS.ready, MODULE_STATUS.ready)).toBeNull();
    expect(
      connectionEventForTransition(MODULE_STATUS.connecting, MODULE_STATUS.authenticating),
    ).toBeNull();
    // Awaiting enrollment is not a connect.
    expect(
      connectionEventForTransition(MODULE_STATUS.authenticating, MODULE_STATUS.awaitingEnrollment),
    ).toBeNull();
  });
});

describe('useModuleConnectionLog.append', () => {
  beforeEach(() => useModuleConnectionLog.setState({ entries: [], hydrated: true }));

  it('prepends newest first', () => {
    const { append } = useModuleConnectionLog.getState();
    append('connected', 1000);
    append('disconnected', 2000);
    expect(useModuleConnectionLog.getState().entries).toEqual([
      { at: 2000, event: 'disconnected' },
      { at: 1000, event: 'connected' },
    ]);
  });

  it('collapses a consecutive duplicate event', () => {
    const { append } = useModuleConnectionLog.getState();
    append('disconnected', 1000);
    append('disconnected', 2000); // dup — ignored
    expect(useModuleConnectionLog.getState().entries).toEqual([
      { at: 1000, event: 'disconnected' },
    ]);
  });

  it('caps history at 50 entries (newest kept)', () => {
    const { append } = useModuleConnectionLog.getState();
    for (let i = 0; i < 60; i += 1) append(i % 2 === 0 ? 'connected' : 'disconnected', i);
    const { entries } = useModuleConnectionLog.getState();
    expect(entries).toHaveLength(50);
    expect(entries[0]?.at).toBe(59);
    expect(entries[49]?.at).toBe(10);
  });
});

describe('formatConnectionTime', () => {
  const now = new Date(2026, 6, 14, 15, 0, 0).getTime(); // 2026-07-14 15:00 local

  it('shows Today / Yesterday / month-day in English mode', () => {
    expect(formatConnectionTime(new Date(2026, 6, 14, 9, 5, 0).getTime(), now)).toBe('Today 09:05');
    expect(formatConnectionTime(new Date(2026, 6, 13, 22, 30, 0).getTime(), now)).toBe(
      'Yesterday 22:30',
    );
    expect(formatConnectionTime(new Date(2026, 6, 10, 14, 23, 0).getTime(), now)).toBe(
      'Jul 10 14:23',
    );
  });

  describe('Korean mode', () => {
    beforeEach(() => {
      useLanguageStore.setState({ language: 'ko' });
    });

    it('shows 오늘 for the same day', () => {
      expect(formatConnectionTime(new Date(2026, 6, 14, 9, 5, 0).getTime(), now)).toBe(
        '오늘 09:05',
      );
    });

    it('shows 어제 for the previous day', () => {
      expect(formatConnectionTime(new Date(2026, 6, 13, 22, 30, 0).getTime(), now)).toBe(
        '어제 22:30',
      );
    });

    it('shows month/day for older entries', () => {
      expect(formatConnectionTime(new Date(2026, 6, 10, 14, 23, 0).getTime(), now)).toBe(
        '7월 10일 14:23',
      );
    });
  });
});
