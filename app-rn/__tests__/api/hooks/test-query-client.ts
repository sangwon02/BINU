import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';

/**
 * Shared test utilities for the api hooks suites.
 *
 * A fresh QueryClient per test keeps suites isolated, so two things kill the
 * open-handle / act() warnings without any afterEach teardown:
 *  - the synchronous notifyManager scheduler installed in jest.setup.ts removes
 *    React Query's setTimeout(0) notification timer;
 *  - `gcTime: Infinity` on BOTH queries and mutations stops React Query from
 *    scheduling a cache-GC `setTimeout` on unmount (`isValidTimeout(Infinity)`
 *    is false). This matters most for mutations, whose default 5-minute gcTime
 *    otherwise leaves a long-lived timer pending after each mutation test —
 *    exactly the "Jest did not exit" open handle. The per-test client is
 *    discarded after the test, so nothing is retained across tests.
 *
 * NOTE: this file is intentionally NOT a test suite. Jest's default testMatch
 * collects every `*.ts` under `__tests__/`, so it is excluded via
 * `testPathIgnorePatterns` in package.json to avoid a "no tests" failure.
 */
export function createTestQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Infinity },
      mutations: { retry: false, gcTime: Infinity },
    },
  });
}

/** renderHook `wrapper` bound to a fresh (or supplied) QueryClient. */
export function createQueryWrapper(client: QueryClient = createTestQueryClient()) {
  return ({ children }: { children: React.ReactNode }) =>
    React.createElement(QueryClientProvider, { client }, children);
}

/** Mock `fetch` 2xx JSON response. */
export function okJson(body: unknown) {
  return { ok: true, status: 200, json: async () => body };
}

/** Mock `fetch` non-2xx response carrying a FastAPI `{detail}` error body. */
export function errJson(status: number, detail: string) {
  return { ok: false, status, json: async () => ({ detail }) };
}
