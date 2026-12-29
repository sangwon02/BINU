import { useRef, useState } from 'react';
import { StyleSheet, View, type GestureResponderEvent } from 'react-native';

import { redesignColors } from '@/theme/redesign';

import { isFilled, MAKER_COLS, MAKER_ROWS, paintCell, type MakerCells } from '../maker-grid';

/** 판의 빈 칸 · 칸 선 — Figma 실측(검정보다 한 단 밝은 칸 + 회색 선). */
const CELL_EMPTY = '#161616';
const GRID_LINE = '#555555';

/**
 * 마스티콘 만들기 판.
 *
 * 칠하기 정책 — **처음 누른 칸이 정한다.** 빈 칸에서 시작하면 그 손길이 지나는 칸을 전부
 * 칠하고, 칠한 칸에서 시작하면 전부 지운다. 그래서 누르기만 하면 칠함 ↔ 지움이 바뀌고(칸 하나
 * 고치기), 그어도 방금 칠한 칸이 도로 지워지는 깜빡임이 없다. 손가락을 대고 뗄 때까지가
 * 되돌리기 한 단계다(`onCommit` 한 번).
 *
 * 좌우대칭이면 맞은편 칸도 같이 바뀌고, 판 가운데에 세로 안내선이 선다.
 */
export function MakerCanvas({
  cells,
  color,
  cellSize,
  editable,
  mirror,
  onCommit,
  testID,
}: {
  cells: MakerCells;
  /** 칠한 칸 색. */
  color: string;
  cellSize: number;
  editable: boolean;
  mirror: boolean;
  onCommit: (next: MakerCells) => void;
  testID?: string;
}) {
  const [live, setLive] = useState<MakerCells | null>(null);
  const liveRef = useRef<MakerCells | null>(null);
  const fillRef = useRef(true);
  const shown = live ?? cells;

  const cellAt = (e: GestureResponderEvent): [number, number] => [
    Math.floor(e.nativeEvent.locationY / cellSize),
    Math.floor(e.nativeEvent.locationX / cellSize),
  ];

  const paint = (e: GestureResponderEvent) => {
    const base = liveRef.current;
    if (!base) return;
    const [row, col] = cellAt(e);
    const next = paintCell(base, row, col, fillRef.current, mirror);
    if (next === base) return;
    liveRef.current = next;
    setLive(next);
  };

  const finish = () => {
    const next = liveRef.current;
    liveRef.current = null;
    setLive(null);
    if (next) onCommit(next);
  };

  const width = cellSize * MAKER_COLS;
  const height = cellSize * MAKER_ROWS;

  return (
    <View style={{ width, height }}>
      <View
        testID={testID}
        // 칸(자식)이 아니라 판 자신이 손길을 받는다 — locationX/Y 가 판 기준이 된다.
        pointerEvents={editable ? 'box-only' : 'none'}
        onStartShouldSetResponder={() => editable}
        onMoveShouldSetResponder={() => editable}
        onResponderTerminationRequest={() => false}
        onResponderGrant={(e) => {
          const [row, col] = cellAt(e);
          fillRef.current = !isFilled(cells, row, col);
          liveRef.current = cells;
          paint(e);
        }}
        onResponderMove={paint}
        onResponderRelease={finish}
        onResponderTerminate={finish}
        style={[styles.grid, { width, height }]}
      >
        {shown.map((line, row) => (
          <View key={row} style={styles.row}>
            {Array.from(line).map((ch, col) => (
              <View
                key={col}
                style={[
                  styles.cell,
                  {
                    width: cellSize,
                    height: cellSize,
                    backgroundColor: ch === '#' ? color : CELL_EMPTY,
                  },
                ]}
              />
            ))}
          </View>
        ))}
      </View>
      {mirror ? (
        <View
          pointerEvents="none"
          style={[styles.mirrorGuide, { left: width / 2 - 0.5, height: height + 72 }]}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  grid: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: GRID_LINE,
  },
  row: { flexDirection: 'row' },
  cell: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: GRID_LINE,
  },
  mirrorGuide: {
    position: 'absolute',
    top: -36,
    width: 1,
    backgroundColor: redesignColors.lime,
  },
});
