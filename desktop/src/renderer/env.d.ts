import type { BinuApi } from '../preload/index';

declare global {
  interface Window {
    binu: BinuApi;
  }
}
