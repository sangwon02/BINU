/**
 * 답장 인용의 원작자가 **나**일 때 무엇이 그려지는가.
 *
 * ⚠️ 회귀 (2026-08-31): 라이브 1:1 스레드 두 개가 인용 원작자가 나일 때
 * `authorLabel` 을 **일부러 undefined 로** 넘겼다("내 이름을 새로 조회하지 않는다").
 * 그러면 컴포넌트 폴백이 `quote.senderId` — 서버 발급 난수 아이디 — 를 그대로 그렸다.
 * 상대 것을 인용하면 상대 닉네임이 나오는데 내 것만 난수로 남는, 이 앱에서 반복된
 * 그 비대칭이다(단톡 네 곳은 방 명부로 늘 라벨을 넘겨서 구멍이 없었다).
 *
 * 가장 자주 보이는 자리는 **상대가 내 말에 답장한 말풍선**이다 — 내가 뭘 하지 않아도
 * 대화에 남는다.
 *
 * 고침은 호출부가 아니라 컴포넌트 안이다(`useQuoteAuthorLabel`) — 여덟 호출부 중 넷이
 * 이미 빠뜨린 전례가 있어서, 프롭을 꿰는 방식은 다음 화면이 또 빠뜨린다.
 */

import { render } from '@testing-library/react-native';
import React from 'react';

import { ReplyComposerBar, ReplyQuoteBlock } from '@/features/chats/components/reply-quote';
import { useAuthStore } from '@/store/auth-store';

const ME = 'uxe99po2s1p6x';
const PEER = 'bob';

const quoteBy = (senderId: string) => ({ senderId, snippet: '원본 메시지' }) as never;

beforeEach(() => {
  useAuthStore.setState({ username: ME, nickname: '민재' });
});

describe('ReplyQuoteBlock · 인용 원작자가 나', () => {
  it('라벨을 안 넘겨도 내 닉네임을 그린다 — 난수 아이디가 아니다', async () => {
    const view = await render(<ReplyQuoteBlock quote={quoteBy(ME)} mine={false} />);

    expect(view.getByText('Reply to 민재')).toBeTruthy();
    expect(view.queryByText(`Reply to ${ME}`)).toBeNull();

    await view.unmount();
  });

  // 남에 대해서는 예전 계약 그대로 — 호출부가 라벨을 안 주면 senderId 다.
  // (상대 이름은 방을 아는 스레드만 알 수 있어서 여기서 쿼리를 걸지 않는다.)
  it('남의 것은 예전처럼 senderId 로 떨어진다', async () => {
    const view = await render(<ReplyQuoteBlock quote={quoteBy(PEER)} mine={false} />);

    expect(view.getByText(`Reply to ${PEER}`)).toBeTruthy();

    await view.unmount();
  });

  it('호출부가 넘긴 라벨이 언제나 이긴다', async () => {
    const view = await render(
      <ReplyQuoteBlock quote={quoteBy(ME)} mine={false} authorLabel="방에서 부르는 이름" />,
    );

    expect(view.getByText('Reply to 방에서 부르는 이름')).toBeTruthy();

    await view.unmount();
  });

  it('내 닉네임이 비어 있으면 senderId 로 떨어진다', async () => {
    useAuthStore.setState({ username: ME, nickname: '' });
    const view = await render(<ReplyQuoteBlock quote={quoteBy(ME)} mine={false} />);

    expect(view.getByText(`Reply to ${ME}`)).toBeTruthy();

    await view.unmount();
  });
});

describe('ReplyComposerBar · 답장 대상이 나', () => {
  it('"Reply to …" 에도 내 닉네임이 들어간다', async () => {
    const view = await render(<ReplyComposerBar quote={quoteBy(ME)} onCancel={() => undefined} />);

    expect(view.getByText('Reply to 민재')).toBeTruthy();
    expect(view.queryByText(`Reply to ${ME}`)).toBeNull();

    await view.unmount();
  });
});
