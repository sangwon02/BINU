import { detectLang } from '@/features/translate/detect-lang';

describe('detectLang', () => {
  it.each([
    ['안녕하세요', 'ko'],
    ['ok 알겠어', 'ko'],
    ['BINU 모듈 연결해', 'ko'],
    ['See you tomorrow', 'en'],
    ["Let's meet at 강남역", 'en'],
    ["I'm at 강남", 'en'],
    ['ありがとう', 'ja'],
    ['明日会いましょう', 'ja'],
    ['東京駅で待ってるね', 'ja'],
    ['谢谢你', 'zh'],
    ['我们明天见面吧', 'zh'],
    ['مرحبا كيف حالك', 'ar'],
    ['شكرا', 'ar'],
  ])('%s → %s', (text, lang) => {
    expect(detectLang(text)).toBe(lang);
  });

  it.each(['😀😀', 'ㅋㅋㅋ', 'ㅇㅋ', 'k', '123', ''])('leaves %p alone', (text) => {
    expect(detectLang(text)).toBeNull();
  });

  it('ignores links and mentions when counting', () => {
    expect(detectLang('여기 봐 https://example.com/some/long/english/path')).toBe('ko');
    expect(detectLang('@someone_with_long_name 고마워')).toBe('ko');
  });

  it('한자만 쓴 짧은 일본어는 중국어로 잡힌다(알려진 한계)', () => {
    expect(detectLang('了解')).toBe('zh');
  });
});
