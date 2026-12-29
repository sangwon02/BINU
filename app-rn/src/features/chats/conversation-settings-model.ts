import type {
  ConversationPolicy,
  UpdateConversationPolicyRequest,
} from '@/api/schemas/conversations';

/**
 * Pure mapping between the loaded conversation policy and the settings-sheet
 * state, ported from the legacy `ConversationSettingsSheet` / `applyConversationPolicy`.
 * Kept React/IO-free so the apply logic is unit-testable.
 *
 * FROZEN contract: the policy fields are reproduced exactly. `block_capture` has
 * NO toggle in the sheet, so it is preserved (pass-through) from the loaded policy.
 */

/** Disappearing-message preset durations (seconds), matching legacy `presetDurations`. */
export const DISAPPEAR_PRESETS_SEC = [3, 10, 30, 60] as const;

/** Fallback applied when disappearing is enabled but no duration was chosen (legacy `?: 10`). */
export const DEFAULT_DISAPPEAR_SEC = 10;

export interface ConversationSettingsState {
  disappearingEnabled: boolean;
  defaultDisappearAfterSec: number | null;
  readReceiptEnabled: boolean;
  tapToRevealEnabled: boolean;
  screenLockRequired: boolean;
  blockDownload: boolean;
  /** Pass-through only — the sheet has no toggle for it (preserved from the policy). */
  blockCapture: boolean;
}

/** Seed the sheet state from the loaded policy. */
export function policyToSettingsState(policy: ConversationPolicy): ConversationSettingsState {
  return {
    disappearingEnabled: policy.disappearing_enabled,
    defaultDisappearAfterSec: policy.default_disappear_after_sec ?? null,
    readReceiptEnabled: policy.read_receipt_enabled,
    tapToRevealEnabled: policy.tap_to_reveal_enabled,
    screenLockRequired: policy.screen_lock_required,
    blockDownload: policy.block_download,
    blockCapture: policy.block_capture,
  };
}

/**
 * Build the `PUT /conversations/{id}/policy` body from the sheet state. Disappearing
 * OFF forces the duration to null; ON with no chosen time defaults to 10s (legacy
 * apply rule). `block_capture` is passed through unchanged.
 */
export function settingsStateToPolicyRequest(
  state: ConversationSettingsState,
): UpdateConversationPolicyRequest {
  return {
    disappearing_enabled: state.disappearingEnabled,
    default_disappear_after_sec: state.disappearingEnabled
      ? (state.defaultDisappearAfterSec ?? DEFAULT_DISAPPEAR_SEC)
      : null,
    read_receipt_enabled: state.readReceiptEnabled,
    tap_to_reveal_enabled: state.tapToRevealEnabled,
    screen_lock_required: state.screenLockRequired,
    block_capture: state.blockCapture,
    block_download: state.blockDownload,
  };
}
