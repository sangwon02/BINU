import { render } from '@testing-library/react-native';
import { processColor } from 'react-native';

import { LUCIDE_ICON_NAMES, LucideIcon, type LucideIconName } from '@/components/icons/lucide-icon';
import { UI_ICON_NAMES } from '@/components/icons/ui-icons';

/**
 * lucide 보충 세트 가드.
 *
 * 여기서 잡으려는 것: (1) **정책 위반** — lucide 가 손으로 그린 세트에 이미 있는
 * 아이콘을 덮어쓰는 것. lucide 는 "없는 것만" 채우기로 했고, 겹치기 시작하면 같은
 * 뜻의 아이콘이 화면마다 다른 모양으로 나온다. (2) lucide 기본값(strokeWidth 2,
 * stroke="currentColor")이 그대로 새어 나오는 것 — RN 은 currentColor 를 모른다.
 * (3) testID 회귀 — lucide 는 `testID` 를 웹용 `data-testid` 로 바꿔 달기 때문에
 * View 로 감싸 두었는데, 그 래퍼가 사라지면 조회가 통째로 깨진다.
 */

const EXPECTED_NAMES: LucideIconName[] = [
  'addPlus',
  'alertTriangle',
  'documentFiles',
  'atSign',
  'batteryLow',
  'calendarEvent',
  'clockOutline',
  'closeX',
  'chevronRight',
  'eyeOff',
  'delete',
  'dices',
  'inbox',
  'externalLink',
  'linkOff',
  'lockKeyhole',
  'lockKeyholeOpen',
  'messageCircleOff',
  'messageCirclePlus',
  'magnifier',
  'mapPin',
  'messageSquare',
  'messageSquareLock',
  'messageSquareMore',
  'messageSquareText',
  'photoImage',
  'pushpin',
  'qrCode',
  'settings',
  'smile',
  'shieldAlert',
  'textSearch',
  'undo2',
  'redo2',
  'flipHorizontal',
  'infoCircle',
  'userRoundPlus',
  'usersRound',
  'videoCamera',
  'userRoundPen',
  'userRoundX',
  'ban',
  'bell',
  'bellOff',
  'bellRing',
  'contactRound',
  'keyRound',
  'languages',
  'messageCircle',
  'personStanding',
  'sendHorizontal',
  'shieldOff',
  'shieldUser',
  'scrollText',
  'sparkles',
  'volume2',
];

describe('lucide 보충 세트', () => {
  it('선언한 이름을 모두, 그리고 그것만 노출한다', () => {
    expect([...LUCIDE_ICON_NAMES].sort()).toEqual([...EXPECTED_NAMES].sort());
  });

  it('손으로 그린 세트와 이름이 겹치지 않는다 (보충만, 교체 아님)', () => {
    const overlap = LUCIDE_ICON_NAMES.filter((name) => (UI_ICON_NAMES as string[]).includes(name));
    expect(overlap).toEqual([]);
  });
});

/** ui-icons 테스트와 같은 방식 — RNTL v14 는 합성 트리 조회가 없어 호스트 트리를 훑는다. */
interface JsonNode {
  type?: string;
  props?: Record<string, unknown>;
  children?: unknown;
}

function collectHostNodes(node: unknown, type: string, out: JsonNode[] = []): JsonNode[] {
  if (Array.isArray(node)) {
    node.forEach((child) => collectHostNodes(child, type, out));
    return out;
  }
  if (!node || typeof node !== 'object') return out;
  const typed = node as JsonNode;
  if (typed.type === type) out.push(typed);
  collectHostNodes(typed.children, type, out);
  return out;
}

describe('<LucideIcon />', () => {
  it.each(EXPECTED_NAMES)('%s: 비어 있지 않은 path 를 그린다', async (name) => {
    const view = await render(<LucideIcon name={name} />);
    const paths = collectHostNodes(view.toJSON(), 'RNSVGPath');
    expect(paths.length).toBeGreaterThan(0);
    paths.forEach((p) => expect(String(p.props?.d ?? '').length).toBeGreaterThan(4));
    // await 없이 unmount 하면 act() 스코프가 겹쳐 다음 render 가 빈 트리를 준다.
    await view.unmount();
  });

  it('집 세트와 같은 기본값을 쓴다 — 24px · 흰색 · strokeWidth 1.75', async () => {
    const view = await render(<LucideIcon name="chevronRight" />);
    const [svg] = collectHostNodes(view.toJSON(), 'RNSVGSvgView');
    expect(svg?.props?.width).toBe(24);
    expect(svg?.props?.height).toBe(24);
    const paths = collectHostNodes(view.toJSON(), 'RNSVGPath');
    paths.forEach((p) => {
      // lucide 기본 stroke 는 "currentColor" 라 RN 에서 그대로 새어 나오면 안 된다.
      expect(p.props?.stroke).toEqual({ type: 0, payload: processColor('#FFFFFF') });
      // lucide 기본 2 가 아니라 집 세트의 1.75.
      expect(p.props?.strokeWidth).toBe(1.75);
      // 0=butt/miter, 1=round. 집 세트와 동일하게 round.
      expect(p.props?.strokeLinecap).toBe(1);
      expect(p.props?.strokeLinejoin).toBe(1);
    });
  });

  it('size · color · strokeWidth 가 실제 노드까지 내려간다', async () => {
    const view = await render(
      <LucideIcon name="chevronRight" size={32} color="#D8F859" strokeWidth={2} />,
    );
    const [svg] = collectHostNodes(view.toJSON(), 'RNSVGSvgView');
    expect(svg?.props?.width).toBe(32);
    expect(svg?.props?.height).toBe(32);
    // 크기를 키워도 viewBox 는 24×24 고정 — 집 세트와 같은 그리드.
    expect(svg?.props?.vbWidth).toBe(24);
    expect(svg?.props?.vbHeight).toBe(24);
    collectHostNodes(view.toJSON(), 'RNSVGPath').forEach((p) => {
      expect(p.props?.stroke).toEqual({ type: 0, payload: processColor('#D8F859') });
      expect(p.props?.strokeWidth).toBe(2);
    });
  });

  it('testID 는 기본으로 ui-icon-<name>, 넘기면 그 값을 쓴다', async () => {
    const auto = await render(<LucideIcon name="chevronRight" />);
    expect(auto.getByTestId('ui-icon-chevronRight')).toBeTruthy();
    await auto.unmount();

    const custom = await render(<LucideIcon name="chevronRight" testID="group-invite-chevron" />);
    expect(custom.getByTestId('group-invite-chevron')).toBeTruthy();
    expect(custom.queryByTestId('ui-icon-chevronRight')).toBeNull();
  });
});
