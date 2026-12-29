/**
 * 앱 전역 `/ws` 주소 — 1:1 읽음 커서 재생을 받겠다는 표시를 달고 붙는다 (2026-10-27).
 *
 * 서버는 이 표시(`read_cursor_replay=1`)가 있는 소켓에만 기억해 둔 1:1 읽음 커서를 다시 준다
 * (server `wants_peer_read_cursor_replay`). 표시가 빠지면 아무 오류 없이 재생만 멈추므로 여기서
 * 고정한다.
 */

const mockOptions: { url?: string }[] = [];

jest.mock('@/api/ws/socket', () => ({
  ChatSocket: jest.fn().mockImplementation((options: { url: string }) => {
    mockOptions.push(options);
    return {};
  }),
}));

describe('chatSocket 주소', () => {
  const saved = process.env.EXPO_PUBLIC_SERVER_WS_URL;

  afterEach(() => {
    if (saved === undefined) delete process.env.EXPO_PUBLIC_SERVER_WS_URL;
    else process.env.EXPO_PUBLIC_SERVER_WS_URL = saved;
    mockOptions.length = 0;
  });

  it.each([['wss://chat.example.test'], ['wss://chat.example.test/']])(
    '/ws 에 읽음 커서 재생 표시를 단다 (%s)',
    (base) => {
      process.env.EXPO_PUBLIC_SERVER_WS_URL = base;
      jest.isolateModules(() => {
        // 모듈을 읽는 순간 주소를 정한다 — 환경 변수를 바꾼 뒤 새로 읽는다.
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        require('@/api/ws/socket-client');
      });
      expect(mockOptions.map((o) => o.url)).toEqual([
        'wss://chat.example.test/ws?read_cursor_replay=1',
      ]);
    },
  );
});
