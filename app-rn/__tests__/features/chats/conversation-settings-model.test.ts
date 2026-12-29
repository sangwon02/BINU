import type { ConversationPolicy } from '@/api/schemas/conversations';
import {
  DISAPPEAR_PRESETS_SEC,
  policyToSettingsState,
  settingsStateToPolicyRequest,
  type ConversationSettingsState,
} from '@/features/chats/conversation-settings-model';

function policy(over: Partial<ConversationPolicy> = {}): ConversationPolicy {
  return {
    conversation_id: 'r1',
    disappearing_enabled: false,
    default_disappear_after_sec: null,
    read_receipt_enabled: true,
    tap_to_reveal_enabled: false,
    screen_lock_required: false,
    block_capture: false,
    block_download: false,
    updated_at: null,
    ...over,
  };
}

describe('policyToSettingsState — seed the sheet from the loaded policy', () => {
  it('maps every field, including block_capture (preserved for pass-through)', () => {
    const state = policyToSettingsState(
      policy({
        disappearing_enabled: true,
        default_disappear_after_sec: 30,
        read_receipt_enabled: false,
        tap_to_reveal_enabled: true,
        screen_lock_required: true,
        block_capture: true,
        block_download: true,
      }),
    );
    expect(state).toEqual<ConversationSettingsState>({
      disappearingEnabled: true,
      defaultDisappearAfterSec: 30,
      readReceiptEnabled: false,
      tapToRevealEnabled: true,
      screenLockRequired: true,
      blockDownload: true,
      blockCapture: true,
    });
  });
});

describe('settingsStateToPolicyRequest — build the PUT body', () => {
  const base: ConversationSettingsState = {
    disappearingEnabled: false,
    defaultDisappearAfterSec: null,
    readReceiptEnabled: true,
    tapToRevealEnabled: false,
    screenLockRequired: false,
    blockDownload: false,
    blockCapture: false,
  };

  it('disappearing OFF → default_disappear_after_sec is null (regardless of stale value)', () => {
    const body = settingsStateToPolicyRequest({
      ...base,
      disappearingEnabled: false,
      defaultDisappearAfterSec: 30,
    });
    expect(body.disappearing_enabled).toBe(false);
    expect(body.default_disappear_after_sec).toBeNull();
  });

  it('disappearing ON with no chosen time → defaults to 10s', () => {
    const body = settingsStateToPolicyRequest({
      ...base,
      disappearingEnabled: true,
      defaultDisappearAfterSec: null,
    });
    expect(body.default_disappear_after_sec).toBe(10);
  });

  it('disappearing ON with a chosen time → preserves it', () => {
    const body = settingsStateToPolicyRequest({
      ...base,
      disappearingEnabled: true,
      defaultDisappearAfterSec: 60,
    });
    expect(body.default_disappear_after_sec).toBe(60);
  });

  it('passes block_capture through unchanged (no toggle in the sheet)', () => {
    expect(settingsStateToPolicyRequest({ ...base, blockCapture: true }).block_capture).toBe(true);
    expect(settingsStateToPolicyRequest({ ...base, blockCapture: false }).block_capture).toBe(
      false,
    );
  });

  it('maps the remaining toggles 1:1', () => {
    const body = settingsStateToPolicyRequest({
      disappearingEnabled: false,
      defaultDisappearAfterSec: null,
      readReceiptEnabled: false,
      tapToRevealEnabled: true,
      screenLockRequired: true,
      blockDownload: true,
      blockCapture: false,
    });
    expect(body).toMatchObject({
      read_receipt_enabled: false,
      tap_to_reveal_enabled: true,
      screen_lock_required: true,
      block_download: true,
    });
  });

  it('round-trips policy → state → request (idempotent for an enabled policy)', () => {
    const p = policy({
      disappearing_enabled: true,
      default_disappear_after_sec: 30,
      block_capture: true,
    });
    const body = settingsStateToPolicyRequest(policyToSettingsState(p));
    expect(body).toEqual({
      disappearing_enabled: true,
      default_disappear_after_sec: 30,
      read_receipt_enabled: true,
      tap_to_reveal_enabled: false,
      screen_lock_required: false,
      block_capture: true,
      block_download: false,
    });
  });
});

describe('DISAPPEAR_PRESETS_SEC', () => {
  it('matches the legacy preset durations (3/10/30/60s)', () => {
    expect(DISAPPEAR_PRESETS_SEC).toEqual([3, 10, 30, 60]);
  });
});
