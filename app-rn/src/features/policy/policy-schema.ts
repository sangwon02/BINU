import { z } from 'zod';

import { POLICY_FILE_KEY, POLICY_JOBS, POLICY_SECTION, PRESET_JOBS } from './types';

/**
 * 저장한 정책을 다시 읽을 때의 모양 검사 — 저장분을 믿지 않는다(앱 판이 바뀌었거나 깨졌으면 버린다).
 * 타입은 `types.ts` 가 정본이고, 여기는 그 모양을 그대로 따라간다.
 */

const sectionSchema = z.enum([POLICY_SECTION.now, POLICY_SECTION.check]);
const hexHash = z.string().regex(/^[0-9a-f]{64}$/);

export const cardVectorSetSchema = z.object({
  modelId: z.string().min(1),
  dims: z.number().int().positive(),
  cardIds: z.array(z.string()),
  counts: z.array(z.number().int().min(0)),
  data: z.string(),
});

const policyCardSchema = z.object({
  id: z.string().min(1),
  title: z.string(),
  rule: z.string(),
  origin: z.enum([POLICY_FILE_KEY.base, POLICY_FILE_KEY.my]),
  passages: z.array(z.string()).max(3),
});

const termSetSchema = z.object({
  hashes: z.array(hexHash),
  lengths: z.array(z.number().int().positive()),
});

const noteSchema = z.object({ line: z.number().int().min(0), message: z.string() });

// 11/14 전에 저장한 정책에는 없다 — 없어도 받는다.
const skipSummarySchema = z.object({
  total: z.number().int().min(0),
  first: z.array(noteSchema).max(20),
});

const sourceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('preset'), job: z.enum(PRESET_JOBS) }),
  z.object({ kind: z.literal('file'), fileName: z.string() }),
]);

export const compiledPolicySchema = z.object({
  v: z.literal(1),
  name: z.string(),
  job: z.enum(POLICY_JOBS),
  version: z.number().int().positive(),
  source: sourceSchema,
  importedAt: z.number(),
  saltId: z.string().regex(/^[0-9a-f]{16}$/),
  cards: z.array(policyCardSchema),
  terms: z.object({ now: termSetSchema, check: termSetSchema }),
  patterns: z.array(z.object({ section: sectionSchema, name: z.string(), regex: z.string() })),
  vectors: cardVectorSetSchema.nullable(),
  skipped: skipSummarySchema.optional(),
});
