import { findLinks } from '@/features/chats/link-util';

const urls = (text: string) => findLinks(text).map((l) => l.url);

describe('findLinks — 글 속 주소', () => {
  it('http · https · www 주소를 찾는다', () => {
    expect(urls('여기 https://binu.app/a?b=1 봐')).toEqual(['https://binu.app/a?b=1']);
    expect(urls('http://example.com')).toEqual(['http://example.com']);
    expect(urls('www.naver.com 가 봐')).toEqual(['https://www.naver.com']);
  });

  it('자리(start · end)는 원문 그대로', () => {
    const text = '링크: www.naver.com';
    const [l] = findLinks(text);
    expect(text.slice(l!.start, l!.end)).toBe('www.naver.com');
  });

  it('한글이 바로 붙어도 주소가 한글을 먹지 않는다', () => {
    expect(urls('https://binu.app이에요')).toEqual(['https://binu.app']);
  });

  it('끝의 문장부호 · 짝 안 맞는 괄호는 뺀다', () => {
    expect(urls('봐 https://binu.app.')).toEqual(['https://binu.app']);
    expect(urls('(https://binu.app)')).toEqual(['https://binu.app']);
    expect(urls('https://ko.wikipedia.org/wiki/A_(B)')).toEqual([
      'https://ko.wikipedia.org/wiki/A_(B)',
    ]);
    expect(urls('진짜? https://binu.app!?')).toEqual(['https://binu.app']);
  });

  it('여러 개', () => {
    expect(urls('https://a.com 그리고 www.b.kr')).toEqual(['https://a.com', 'https://www.b.kr']);
  });

  it('주소가 아닌 것은 링크가 아니다', () => {
    expect(urls('javascript:alert(1)')).toEqual([]);
    expect(urls('https://')).toEqual([]);
    expect(urls('www.')).toEqual([]);
    expect(urls('https://localhost')).toEqual([]);
    expect(urls('file:///etc/passwd')).toEqual([]);
    expect(urls('그냥 글')).toEqual([]);
  });
});
