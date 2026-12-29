import { render } from '@testing-library/react-native';
import { processColor } from 'react-native';

import { UI_ICON_NAMES, UI_ICON_PATHS, UiIcon, type UiIconName } from '@/components/icons/ui-icons';

/**
 * 리디자인 stroke 아이콘 세트 가드.
 *
 * 여기서 잡으려는 것: (1) 이름은 있는데 경로가 비어 있어 아무것도 안 그려지는
 * "투명 아이콘" — 타입체크로는 절대 안 잡힌다. (2) 24×24 그리드를 벗어나 잘려
 * 보이는 경로. (3) prop(size/color/strokeWidth)이 실제 <Path> 까지 안 내려가고
 * 기본값만 렌더되는 회귀.
 *
 * react-native-svg 는 별도 mock 을 두지 않는다. package.json 의
 * transformIgnorePatterns 예외 목록에 이미 들어 있어 jest-expo 프리셋에서 그대로
 * 트랜스폼·렌더되기 때문이다(기존 icon-paths 테스트와 동일한 전제).
 */

const EXPECTED_NAMES: UiIconName[] = [
  'camera',
  'video',
  'fileText',
  'user',
  'users',
  'lock',
  'clock',
  'send',
  'plus',
  'paperclip',
  'download',
  'check',
  'chevronLeft',
  // 방 안 검색의 결과 이동(이전/다음).
  'chevronUp',
  'chevronDown',
  'moreHorizontal',
  'search',
  'shield',
  'image',
  'play',
  'trash',
  'edit',
  'x',
  'pin',
  'key',
];

/** SVG path 에서 허용하는 문자만(명령·숫자·구분자). 오타나 잘린 문자열을 걸러낸다. */
const PATH_CHARS = /^[MmLlHhVvCcSsQqTtAaZz0-9.,\-\s]+$/;
/** 첫 M 커맨드의 절대 좌표. 뒤따르는 좌표는 상대값이 섞여 있어 여기만 검사한다. */
const FIRST_MOVE = /^M\s*(-?[\d.]+)[\s,]+(-?[\d.]+)/;

describe('UI_ICON_PATHS', () => {
  it('요구된 아이콘 이름을 모두, 그리고 그것만 노출한다', () => {
    expect([...UI_ICON_NAMES].sort()).toEqual([...EXPECTED_NAMES].sort());
    expect(UI_ICON_NAMES).toHaveLength(25);
  });

  it.each(EXPECTED_NAMES)('%s: 비어 있지 않은 유효한 path 를 갖는다', (name) => {
    const paths = UI_ICON_PATHS[name];
    expect(paths.length).toBeGreaterThan(0);
    paths.forEach((d) => {
      expect(d.startsWith('M')).toBe(true);
      expect(d.length).toBeGreaterThan(8);
      expect(d).toMatch(PATH_CHARS);
    });
  });

  it.each(EXPECTED_NAMES)('%s: 24×24 그리드 안에 여백을 두고 들어간다', (name) => {
    UI_ICON_PATHS[name].forEach((d) => {
      const move = FIRST_MOVE.exec(d);
      expect(move).not.toBeNull();
      const [x, y] = [Number(move?.[1]), Number(move?.[2])];
      // 시작점이 최소 1.5px 여백 안쪽. stroke 가 1.75 라 가장자리에 붙으면 잘린다.
      expect(x).toBeGreaterThanOrEqual(1.5);
      expect(x).toBeLessThanOrEqual(22.5);
      expect(y).toBeGreaterThanOrEqual(1.5);
      expect(y).toBeLessThanOrEqual(22.5);
      // 어떤 좌표·델타도 캔버스(24)보다 클 수 없다. `.85` 처럼 정수부가 없는
      // 표기가 섞여 있어 앞자리를 선택적으로 잡는다(안 그러면 85 로 읽는다).
      const numbers = d.match(/-?\d*\.?\d+/g) ?? [];
      numbers.forEach((n) => expect(Math.abs(Number(n))).toBeLessThanOrEqual(24));
    });
  });
});

/**
 * RNTL v14 의 render 결과에는 합성(composite) 트리 조회가 없어서 <Path> 를 타입으로
 * 찾을 수 없다. 그래서 호스트 트리(toJSON)를 훑어 RNSVGPath 노드를 모은다.
 */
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

describe('<UiIcon />', () => {
  it('모든 아이콘이 선언한 path 를 하나도 빠짐없이 렌더한다 (빈 SVG 아님)', async () => {
    for (const name of EXPECTED_NAMES) {
      const view = await render(<UiIcon name={name} />);
      const rendered = collectHostNodes(view.toJSON(), 'RNSVGPath').map((n) => n.props?.d);
      expect(rendered).toEqual([...UI_ICON_PATHS[name]]);
      // await 없이 unmount 하면 act() 스코프가 겹쳐서("overlapping act() calls")
      // 이 뒤의 render 가 통째로 빈 트리를 돌려준다 — 여기서 한참 헤맸다.
      await view.unmount();
    }
  });

  it('size prop 을 width/height 로 반영하고 viewBox 는 24×24 로 고정한다', async () => {
    const view = await render(<UiIcon name="lock" size={32} />);
    const svg = view.getByTestId('ui-icon-lock');
    expect(svg.props.width).toBe(32);
    expect(svg.props.height).toBe(32);
    // react-native-svg 는 viewBox 를 minX/minY/vbWidth/vbHeight 로 풀어서 넘긴다.
    expect(svg.props.vbWidth).toBe(24);
    expect(svg.props.vbHeight).toBe(24);
  });

  it('기본 크기는 24 다', async () => {
    const view = await render(<UiIcon name="send" />);
    expect(view.getByTestId('ui-icon-send').props.width).toBe(24);
  });

  it('color 와 strokeWidth 가 모든 path 에 내려간다 (fill 아니라 stroke 로)', async () => {
    const view = await render(<UiIcon name="camera" color="#D8F859" strokeWidth={2} />);
    const paths = collectHostNodes(view.toJSON(), 'RNSVGPath');
    expect(paths.length).toBeGreaterThan(1);
    paths.forEach((p) => {
      // 네이티브로 넘어갈 때 색은 ARGB 정수로 처리된다.
      expect(p.props?.stroke).toEqual({ type: 0, payload: processColor('#D8F859') });
      expect(p.props?.strokeWidth).toBe(2);
      expect(p.props?.fill).toBeNull();
      // strokeLinecap/join: 0=butt/miter, 1=round. 아이콘은 전부 round 로 통일.
      expect(p.props?.strokeLinecap).toBe(1);
      expect(p.props?.strokeLinejoin).toBe(1);
    });
  });

  it('기본 stroke 색은 어두운 배경용 흰색이다', async () => {
    const view = await render(<UiIcon name="check" />);
    const [path] = collectHostNodes(view.toJSON(), 'RNSVGPath');
    expect(path?.props?.stroke).toEqual({ type: 0, payload: processColor('#FFFFFF') });
    expect(path?.props?.strokeWidth).toBe(1.75);
  });

  it('testID 는 기본으로 ui-icon-<name>, 넘기면 그 값을 쓴다', async () => {
    const view = await render(<UiIcon name="trash" testID="delete-attachment" />);
    expect(view.getByTestId('delete-attachment')).toBeTruthy();
    expect(view.queryByTestId('ui-icon-trash')).toBeNull();
  });
});
