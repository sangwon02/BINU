/**
 * 로그아웃 미디어 캐시 정리 판정 (2026-09-13).
 *
 * 배경: 부팅 sweep 은 일반방 캐시(`normal-media-<messageId hex>`)를 **일부러 남긴다**
 * — 그건 곧 히스토리이고 CDN TTL(30일)이 지나면 되찾을 수 없기 때문이다. 그래서
 * 로그아웃 후에도 이전 계정의 **복호된 사진·영상이 디스크에 그대로** 남아 있었다.
 *
 * 로그아웃은 질문 자체가 다르다: "지워도 잃을 것이 없는가" 가 아니라 "이 폰에서 이
 * 계정의 흔적을 지우는가". 남겨 봐야 정작 주인은 못 읽고(키가 함께 지워진다) 다음에
 * 로그인하는 사람만 보게 된다.
 *
 * 이 테스트는 **두 판정이 서로 다르다는 사실 자체**를 못 박는다. 한쪽만 고치고 다른
 * 쪽을 잊으면 조용히 회귀한다.
 */

import {
  isOrphanedNormalMediaName,
  isSignOutPurgedMediaName,
  isSweptTempName,
} from '@/features/media/large-media-transfer';

/** 살아 있는 일반방 캐시 — 이름이 messageId hex 라 재다운로드해도 같은 파일이다. */
const LIVE_NORMAL = 'normal-media-ab12cd34ef5678900011223344556677.jpg';
/** 옛 난수 이름 — 어떤 코드도 다시 계산해 낼 수 없는 고아다. */
const ORPHAN_NORMAL = 'normal-media-1723980000000-482913.jpg';
const SECRET_INLINE = 'secret-media-abcdef.jpg';
const LARGE_TMP = 'secret-large-tmp-1.mp4';
const BLOB_CACHE = 'secret-large-blob-deadbeef';

describe('로그아웃 미디어 정리', () => {
  it('살아 있는 일반방 캐시를 지운다 — 부팅 sweep 이 남기던 바로 그 평문이다', () => {
    expect(isSignOutPurgedMediaName(LIVE_NORMAL)).toBe(true);
    // 부팅 sweep 쪽은 이걸 남긴다. 두 판정이 갈리는 지점이라 함께 못 박는다.
    expect(isSweptTempName(LIVE_NORMAL)).toBe(false);
    expect(isOrphanedNormalMediaName(LIVE_NORMAL)).toBe(false);
  });

  it('비밀방 평문 · 대용량 임시파일도 지운다', () => {
    expect(isSignOutPurgedMediaName(SECRET_INLINE)).toBe(true);
    expect(isSignOutPurgedMediaName(LARGE_TMP)).toBe(true);
  });

  it('암호문 blob 캐시도 지운다 — 로그아웃이면 TTL 을 기다릴 이유가 없다', () => {
    expect(isSignOutPurgedMediaName(BLOB_CACHE)).toBe(true);
    // 부팅 sweep 은 이걸 TTL 로만 다룬다(= 즉시 삭제 대상이 아니다).
    expect(isSweptTempName(BLOB_CACHE)).toBe(false);
  });

  it('고아 이름도 당연히 지운다', () => {
    expect(isSignOutPurgedMediaName(ORPHAN_NORMAL)).toBe(true);
  });

  it('보안 뷰어가 푼 PDF·동영상 평문도 지운다 — 어느 경로로도 안 걷히던 것이다', () => {
    for (const name of [
      'secret-pdf-1723980000000-계약서.pdf',
      'secret-video-1723980000000-a.mp4',
    ]) {
      expect(isSignOutPurgedMediaName(name)).toBe(true);
      // 시작 sweep 도 이제 함께 걷는다 — 크래시로 남은 평문을 다음 부팅이 치워야 한다.
      expect(isSweptTempName(name)).toBe(true);
    }
  });

  it('원본 이름 보존용 디렉터리도 대상이다 — 안에 평문이 들어 있다', () => {
    // 확장자 없는 이름은 파일이 아니라 디렉터리다(`normal-media-<hex>/계약서.hwp`).
    // expo-file-system 의 디렉터리 삭제는 재귀라 안쪽 평문까지 함께 지워진다.
    expect(isSignOutPurgedMediaName('normal-media-ab12cd34ef5678900011223344556677')).toBe(true);
  });

  it('미디어 캐시가 아닌 파일은 건드리지 않는다', () => {
    for (const name of [
      'binu-secret-signal-messages.db',
      'binu-normal-messages.db',
      'ExponentAsset-abc123.png',
      'RCTAsyncLocalStorage',
      // 접두어는 하이픈까지다 — 하이픈 없는 이름은 우리 캐시가 아니다.
      'normal-media',
      'secret-mediafile.jpg',
      '',
    ]) {
      expect(isSignOutPurgedMediaName(name)).toBe(false);
    }
  });
});
