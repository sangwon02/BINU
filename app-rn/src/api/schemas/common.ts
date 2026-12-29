import { z } from 'zod';

/**
 * Shared wire primitives for the frozen app↔server contract.
 *
 * Fidelity rules (mirror the legacy kotlinx Json: ignoreUnknownKeys / isLenient
 * / explicitNulls=false):
 *  - Never use `.strict()`. zod's default object behavior STRIPS unknown keys
 *    (it does not reject them), which matches `ignoreUnknownKeys`. The server
 *    sends extra fields (`todo`, `updated_at`, `created_at`, …) that legacy
 *    clients ignore — so do we.
 *  - Every Kotlin `String? = null` maps to `.nullish()` (optional + nullable):
 *    a value, an explicit null, and an absent key are all accepted.
 *  - Non-null Kotlin defaults map to `.default(x)`.
 */

/** FastAPI `HTTPException` bodies are always `{"detail": "..."}`. */
export const apiErrorSchema = z.object({
  detail: z.string(),
});
export type ApiError = z.infer<typeof apiErrorSchema>;

/**
 * Server datetimes are Python `datetime.isoformat()` strings (e.g.
 * `2026-06-24T10:00:00+00:00`). We keep them as strings on the wire — coercion
 * to `Date` happens at the UI boundary, not here. Kept deliberately lenient
 * (no `.datetime()`) so any valid isoformat variant the server emits is
 * accepted, matching the legacy lenient decoder.
 */
export const isoDateTime = z.string();
