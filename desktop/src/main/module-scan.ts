/**
 * 내 모듈이 이 PC 곁에 붙어 있는지 — 휴대폰 앱이 꺼져 있어도 상대가 내 글을 볼 수 있게(2026-12-11).
 *
 * 모듈은 자석에 붙어 있고 아무도 연결하지 않았을 때 자기 번호를 계속 광고한다. PC 는 그 광고를 **듣기만**
 * 하고 절대 연결하지 않는다(연결하면 휴대폰이 못 붙는다). 휴대폰이 모듈을 잡고 있는 동안에는 광고가 없어
 * 안 보이는데, 그때는 휴대폰이 알린다.
 *
 * Electron main 에는 블루투스가 없어 화면(Web Bluetooth)의 기기 고르기를 빌려 쓴다 — 고르기 창은 안 뜨고,
 * 목록에 내 번호가 나타나면 본 것으로 치고 취소한다.
 */

import type { BrowserWindow } from 'electron';

const SERVICE_UUID = 'a1b2c3d4-5e6f-7890-1234-567890abcdef'; // 모듈 펌웨어의 광고(앱 real-secret-module-client.ts 와 같다)
const COMPANY_ID = 0xffff;
const SCAN_MS = 6_000;
const EVERY_MS = 20_000;
const OFF_MS = 60_000; // 블루투스가 꺼졌거나 권한이 없을 때
const MISSES = 2; // 한 번 놓친 것은 떨어진 게 아닐 수 있다

/** 한 번 듣는다. 들으면 true, 못 들으면 false, 들을 수 없으면(꺼짐 · 권한 없음) null. */
async function scan(win: BrowserWindow, serial: string): Promise<boolean | null> {
  const page = win.webContents;
  const bytes = [...Buffer.from(serial, 'hex')].join(',');
  let seen = false;
  let timedOut = false;
  let cancel: (() => void) | null = null;
  const onList = (e: Electron.Event, list: Electron.BluetoothDevice[], choose: (id: string) => void) => {
    e.preventDefault();
    if (list.length > 0) seen = true;
    // 한 번만 답할 수 있다 — 두 번 부르면 Electron 이 오류창을 띄운다.
    if (seen || timedOut) {
      cancel = null;
      choose('');
    } else cancel = () => choose('');
  };
  page.on('select-bluetooth-device', onList);
  const timer = setTimeout(() => {
    timedOut = true;
    cancel?.();
  }, SCAN_MS);
  try {
    // 두 번째 인자 = 사용자가 누른 것으로 친다(Web Bluetooth 의 조건).
    await page.executeJavaScript(
      `navigator.bluetooth.requestDevice({filters:[{services:['${SERVICE_UUID}'],manufacturerData:[{companyIdentifier:${COMPANY_ID},dataPrefix:new Uint8Array([${bytes}])}]}]}).then(()=>0,()=>0)`,
      true,
    );
  } catch {
    // 화면을 다시 읽는 중 — 다음에 다시 듣는다.
  } finally {
    clearTimeout(timer);
    page.off('select-bluetooth-device', onList);
  }
  return seen ? true : timedOut ? false : null;
}

/** `serial()` 이 번호를 주는 동안(null = 들을 필요 없음) 가끔 듣고, 결과를 알린다. 창이 닫히면 멈춘다. */
export async function watchModule(
  win: BrowserWindow,
  serial: () => string | null,
  report: (attached: boolean) => void,
): Promise<void> {
  let attached = false;
  let misses = 0;
  while (!win.isDestroyed()) {
    const mine = serial();
    const seen = mine === null ? null : await scan(win, mine);
    if (seen === true && serial() === mine) {
      attached = true;
      misses = 0;
      report(true); // 서버가 90초만 믿는다 — 붙어 있는 동안 계속 알린다
    } else if (seen === false && attached && ++misses >= MISSES) {
      attached = false;
      report(false);
    }
    await new Promise((r) => setTimeout(r, mine !== null && seen === null ? OFF_MS : EVERY_MS));
  }
}
