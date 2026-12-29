import { render } from '@testing-library/react-native';

import {
  MAX_SHOWN,
  ModuleConnectionLogList,
} from '@/features/module/components/module-connection-log-list';
import { useModuleConnectionLog } from '@/features/module/module-connection-log';

/**
 * 설정 화면의 Connection History — 최근 **4줄**까지만 보인다(2026-09-25 요청).
 * 저장은 50개까지 그대로라, 화면에서 잘리는 것이지 기록이 줄어드는 것이 아니다.
 */
describe('<ModuleConnectionLogList />', () => {
  afterEach(() => {
    useModuleConnectionLog.setState({ entries: [] });
  });

  it('기록이 많아도 최근 4줄만 그린다', async () => {
    // 최신이 0번 — 연결/끊김이 번갈아 10개.
    const entries = Array.from({ length: 10 }, (_, i) => ({
      at: 1_000_000 - i * 1000,
      event: i % 2 === 0 ? ('connected' as const) : ('disconnected' as const),
    }));
    useModuleConnectionLog.setState({ entries });

    const view = await render(<ModuleConnectionLogList />);
    expect(MAX_SHOWN).toBe(4);
    expect(view.getAllByText(/^(Connected|Disconnected)$/)).toHaveLength(4);
    // 저장된 기록은 그대로다.
    expect(useModuleConnectionLog.getState().entries).toHaveLength(10);
    await view.unmount();
  });

  it('4개보다 적으면 있는 만큼 그린다', async () => {
    useModuleConnectionLog.setState({
      entries: [
        { at: 2000, event: 'connected' },
        { at: 1000, event: 'disconnected' },
      ],
    });

    const view = await render(<ModuleConnectionLogList />);
    expect(view.getAllByText(/^(Connected|Disconnected)$/)).toHaveLength(2);
    await view.unmount();
  });
});
