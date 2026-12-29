/**
 * Option B · 모듈 번호 · 골든 벡터 + 성질 검사.
 *
 * 이 파일이 지키는 것: **각인된 번호와 앱이 계산하는 번호가 영원히 일치해야 한다.**
 *
 * 번호는 세 곳에서 같은 값이 나와야 한다.
 *
 *   1. 펌웨어 (`module_serial.c`)        — 광고에 실어 보냄
 *   2. 플래싱 스크립트 (`scripts/`)       — 각인용 값을 뽑음
 *   3. 앱 (`module-serial.ts`)           — 사용자 입력을 광고와 대조
 *
 * 셋 중 하나라도 어긋나면 **이미 각인된 제품을 등록할 수 없게 된다.** 알파벳 ·
 * 도메인 문자열 · 바이트 순서 · 모듈로 공간을 골든 벡터로 못박는다.
 */

import {
  normalizeSerial,
  SERIAL_BIN_LEN,
  SERIAL_TEXT_LEN,
  serialBytesToText,
  serialEquals,
  serialFromManufacturerData,
  serialTextToBytes,
} from '@/features/module/option-b/module-serial';
import { SecretModuleRequestError } from '@/features/module/option-b/types';

import { toBase64 } from '@/crypto/encoding';

function hex(b: Uint8Array): string {
  return Array.from(b)
    .map((x) => x.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * 펌웨어 파생과 교차 검증한 값.
 *
 * Python 으로 `SHA-256("binu_ob_serial_v1" ‖ DEVICEID[0] LE ‖ DEVICEID[1] LE)` 의
 * 앞 8B 를 big-endian uint64 로 읽어 `mod 36^6` 한 것 — 구현이 뱉은 값을 그대로
 * 박아 넣은 것이 아니라 **독립 계산으로 얻은 값**이다.
 *
 * 실기기 검증 시 이 표의 DEVICEID 를 가진 보드는 없지만, 플래싱 스크립트가 같은
 * 표를 재현하는지로 3자 일치를 확인할 수 있다.
 */
const GOLDEN = [
  { deviceId: '00000000,00000000', text: '8DXUGF', bin: '1e3a656f' },
  { deviceId: 'DEADBEEF,12345678', text: 'DBUFWA', bin: '3009eafa' },
  { deviceId: 'FFFFFFFF,FFFFFFFF', text: 'SQAQ9R', bin: '678bed7f' },
] as const;

describe('모듈 번호 · 골든 벡터 (펌웨어 ↔ 앱 일치)', () => {
  it.each(GOLDEN)('DEVICEID=$deviceId → 번호 $text / 광고 $bin', ({ text, bin }) => {
    // 각인된 문자열을 입력하면 광고에 실린 바이트가 나와야 한다.
    expect(hex(serialTextToBytes(text))).toBe(bin);
    // 반대 방향도 성립해야 한다 (로그·진단이 이 경로를 쓴다).
    const bytes = new Uint8Array(bin.match(/../g)!.map((h) => parseInt(h, 16)));
    expect(serialBytesToText(bytes)).toBe(text);
  });

  it('왕복 변환이 항상 보존된다', () => {
    // 36^6 공간 전역에서 임의 표본 — 자릿수 올림·내림 실수를 잡는다.
    for (let i = 0; i < 300; i += 1) {
      const v = Math.floor(Math.random() * (36 ** 6 - 1)) + 1;
      const bytes = new Uint8Array([
        (v >>> 24) & 0xff,
        (v >>> 16) & 0xff,
        (v >>> 8) & 0xff,
        v & 0xff,
      ]);
      const text = serialBytesToText(bytes);
      expect(text.length).toBe(SERIAL_TEXT_LEN);
      expect(hex(serialTextToBytes(text))).toBe(hex(bytes));
    }
  });

  it('최댓값(36^6-1)에서 자릿수가 유지된다', () => {
    const max = 36 ** 6 - 1;
    const maxBytes = new Uint8Array([
      (max >>> 24) & 0xff,
      (max >>> 16) & 0xff,
      (max >>> 8) & 0xff,
      max & 0xff,
    ]);
    expect(serialBytesToText(maxBytes)).toBe('ZZZZZZ');
  });

  it('예약값 000000 은 사용자 입력으로 받지 않는다', () => {
    // 펌웨어가 번호 계산에 실패하면 광고 4B 가 0 으로 남기 때문에, 사용자가 이 값을
    // 입력해 등록을 시도하면 실패한 모듈 전체가 같은 번호로 보이는 문제가 생긴다.
    expect(serialBytesToText(new Uint8Array([0, 0, 0, 0]))).toBe('000000');
    expect(() => serialTextToBytes('000000')).toThrow(SecretModuleRequestError);
  });

  it('36^6 범위 밖의 4B 는 표시 번호로 해석하지 않는다', () => {
    expect(() => serialBytesToText(new Uint8Array([0xff, 0xff, 0xff, 0xff]))).toThrow(
      SecretModuleRequestError,
    );
  });
});

describe('모듈 번호 · 입력 정규화', () => {
  it('대소문자 · 공백 · 하이픈을 받아준다', () => {
    expect(normalizeSerial('dbufwa')).toBe('DBUFWA');
    expect(normalizeSerial('DBU-FWA')).toBe('DBUFWA');
    expect(normalizeSerial(' DBU FWA ')).toBe('DBUFWA');
  });

  it('혼동 글자를 치환하지 않는다', () => {
    // ⚠️ base36 에서는 O 와 0, I·L 과 1 이 **모두 유효한 서로 다른 값**이다.
    // 초기화 코드처럼 치환하면 멀쩡한 번호를 다른 번호로 바꿔 버린다.
    expect(normalizeSerial('O00000')).toBe('O00000');
    expect(normalizeSerial('I11111')).toBe('I11111');
    expect(hex(serialTextToBytes('O00000'))).not.toBe(hex(serialTextToBytes('100000')));
    expect(hex(serialTextToBytes('I11111'))).not.toBe(hex(serialTextToBytes('L11111')));
  });

  it('길이가 다르면 던진다', () => {
    expect(() => normalizeSerial('ABC')).toThrow(SecretModuleRequestError);
    expect(() => normalizeSerial('ABCDEFG')).toThrow(SecretModuleRequestError);
  });

  it('알파벳 밖의 글자는 던진다', () => {
    expect(() => normalizeSerial('ABC@EF')).toThrow(SecretModuleRequestError);
    expect(() => normalizeSerial('한글자여섯')).toThrow(SecretModuleRequestError);
  });
});

describe('모듈 번호 · 광고 파싱', () => {
  /** 펌웨어 `adv_mfg_data` 와 같은 배치: [company_lo][company_hi][serial 4B] */
  function mfg(serialHex: string, company: [number, number] = [0xff, 0xff]): string {
    const serial = serialHex.match(/../g)!.map((h) => parseInt(h, 16));
    return toBase64(new Uint8Array([...company, ...serial]));
  }

  it('제조사 데이터에서 번호를 뽑는다', () => {
    const got = serialFromManufacturerData(mfg('3009eafa'));
    expect(got).not.toBeNull();
    expect(serialBytesToText(got!)).toBe('DBUFWA');
  });

  it('회사 식별자가 다르면 무시한다', () => {
    // 주변의 다른 BLE 기기가 우연히 같은 길이의 제조사 데이터를 실어도 걸러야 한다.
    expect(serialFromManufacturerData(mfg('3009eafa', [0x00, 0x4c]))).toBeNull();
  });

  it('번호가 0 이면 무효로 본다', () => {
    // 펌웨어가 번호 계산에 실패하면 0 으로 남는다. 유효하다고 보면 실패한 모듈들이
    // 모두 "000000" 으로 뭉쳐 서로 구분되지 않는다.
    expect(serialFromManufacturerData(mfg('00000000'))).toBeNull();
  });

  it('36^6 범위 밖 번호면 무효로 본다', () => {
    // 펌웨어는 `v %= 36^6` 뒤의 값만 싣는다. 이 범위를 넘는 4B 는 정상 광고가 아니다.
    expect(serialFromManufacturerData(mfg('ffffffff'))).toBeNull();
  });

  it('짧거나 없거나 깨진 입력은 null 이다', () => {
    expect(serialFromManufacturerData(null)).toBeNull();
    expect(serialFromManufacturerData('')).toBeNull();
    expect(serialFromManufacturerData(toBase64(new Uint8Array([0xff, 0xff, 0x01])))).toBeNull();
  });

  it('길이가 남는 데이터는 앞 4B 만 쓴다', () => {
    // 광고 뒤에 다른 필드가 붙어도 파싱이 깨지면 안 된다.
    const padded = toBase64(new Uint8Array([0xff, 0xff, 0x30, 0x09, 0xea, 0xfa, 0x99, 0x99]));
    expect(serialBytesToText(serialFromManufacturerData(padded)!)).toBe('DBUFWA');
  });
});

describe('모듈 번호 · 비교', () => {
  it('같은 값은 같다고 · 다른 값은 다르다고 본다', () => {
    const a = serialTextToBytes('DBUFWA');
    expect(serialEquals(a, serialTextToBytes('DBUFWA'))).toBe(true);
    expect(serialEquals(a, serialTextToBytes('DBUFWB'))).toBe(false);
    expect(serialEquals(a, new Uint8Array(SERIAL_BIN_LEN - 1))).toBe(false);
  });
});
