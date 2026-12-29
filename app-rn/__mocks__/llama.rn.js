// Jest mock for llama.rn — the real package loads a native TurboModule (llama.cpp) that
// does not exist under jest. Tests that exercise the engine replace `initLlama` with
// their own fake context via `require('llama.rn').initLlama.mockResolvedValue(...)`.
// (Node-module mocks in the root __mocks__ dir are applied automatically.)
/* global jest */

module.exports = {
  initLlama: jest.fn(() => Promise.reject(new Error('llama.rn is not available in tests'))),
  releaseAllLlama: jest.fn(() => Promise.resolve()),
  toggleNativeLog: jest.fn(() => Promise.resolve()),
};
