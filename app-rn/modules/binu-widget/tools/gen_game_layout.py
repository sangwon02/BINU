"""widget_game.xml 생성기 — 판의 칸 25개(버그 줄 4 + 마스티콘 줄 1, 각 5열)를 손으로 쓰지 않는다.

    python -I tools/gen_game_layout.py android/src/main/res/layout/widget_game.xml

칸 id 는 game_r{줄}_c{열}. 줄 0–3 은 버그 · 총알 · 폭발, 줄 4 는 마스티콘 자리다.
COLS · ROWS 를 바꾸면 `InvaderGame.kt` · `invader-game.ts` 와 함께 바꾼다.

버그는 반 줄씩 내려온다(`STEPS_PER_ROW`). 두 줄 사이에 걸치면 위 칸 아래쪽에 윗반쪽, 아래 칸 위쪽에
아랫반쪽을 그려 맞붙인다 — RemoteViews 는 그림을 움직일 수 없다. 그래서 칸마다 그림이 셋이다:

- game_r{줄}_c{열}        가운데 — 온 그림(버그 · 폭발 · 총알 · 마스티콘). 여백 2dp.
- game_r{줄}_c{열}_upper  칸 **아래쪽**에 붙인 윗반쪽(줄 0 … ROWS-1).
- game_r{줄}_c{열}_lower  칸 **위쪽**에 붙인 아랫반쪽(줄 1 … ROWS).

반쪽 칸은 `adjustViewBounds` 로 높이를 min(칸 폭, 칸 높이)인 정사각형으로 줄이고 칸 끝(gravity)에
붙인다. 안쪽 여백은 좌우 2dp · 칸 안쪽으로 4dp · 칸 끝으로 0 — 그래서 그림 크기는 가운데 그림과 같고
(min(폭, 높이) − 4dp), 반쪽끼리는 칸 경계에서 틈 없이 만난다. 칸이 가로로 넓든 세로로 길든 같다.
"""

import sys

COLS = 5
ROWS = 4


def half(r, c, part):
    # 윗반쪽은 칸 아래쪽(gravity bottom · 위로 4dp), 아랫반쪽은 칸 위쪽(gravity top · 아래로 4dp).
    gravity, inner = ('bottom', 'paddingTop') if part == 'upper' else ('top', 'paddingBottom')
    return f'''
                    <ImageView
                        android:id="@+id/game_r{r}_c{c}_{part}"
                        android:layout_width="match_parent"
                        android:layout_height="wrap_content"
                        android:layout_gravity="{gravity}"
                        android:adjustViewBounds="true"
                        android:importantForAccessibility="no"
                        android:paddingStart="2dp"
                        android:paddingEnd="2dp"
                        android:{inner}="4dp"
                        android:scaleType="fitCenter" />'''


def cell(r, c):
    halves = (half(r, c, 'upper') if r < ROWS else '') + (half(r, c, 'lower') if r > 0 else '')
    return f'''
                <FrameLayout
                    android:layout_width="0dp"
                    android:layout_height="match_parent"
                    android:layout_weight="1">
                    <ImageView
                        android:id="@+id/game_r{r}_c{c}"
                        android:layout_width="match_parent"
                        android:layout_height="match_parent"
                        android:importantForAccessibility="no"
                        android:padding="2dp"
                        android:scaleType="fitCenter" />{halves}
                </FrameLayout>'''


def row(r):
    cells = ''.join(cell(r, c) for c in range(COLS))
    return f'''
            <LinearLayout
                android:layout_width="match_parent"
                android:layout_height="0dp"
                android:layout_weight="1"
                android:orientation="horizontal">{cells}
            </LinearLayout>
'''


def button(id_, bg, child, weight=False, gap=False):
    indent = '\n                    '
    if weight:
        size = 'android:layout_width="0dp"' + indent + 'android:layout_weight="1"'
    else:
        size = 'android:layout_width="wrap_content"'
    margin = indent + 'android:layout_marginStart="6dp"' if gap else ''
    return f'''
                <FrameLayout
                    android:id="@+id/{id_}"
                    {size}
                    android:layout_height="wrap_content"{margin}
                    android:background="@drawable/{bg}"
                    android:paddingStart="10dp"
                    android:paddingTop="7dp"
                    android:paddingEnd="10dp"
                    android:paddingBottom="7dp">
{child}
                </FrameLayout>'''


def image(id_=None, src=None, gravity='center'):
    attrs = f'\n                        android:id="@+id/{id_}"' if id_ else ''
    attrs += f'\n                        android:src="@drawable/{src}"' if src else ''
    return f'''                    <ImageView{attrs}
                        android:layout_width="wrap_content"
                        android:layout_height="wrap_content"
                        android:layout_gravity="{gravity}"
                        android:importantForAccessibility="no" />'''


def main():
    rows = ''.join(row(r) for r in range(ROWS + 1))
    xml = f'''<?xml version="1.0" encoding="utf-8"?>
<!--
  tools/gen_game_layout.py 가 만든 파일 — 손으로 고치지 않는다.

  마스티콘 "버그 막기" 미니게임 화면. 왼쪽 = 판(버그 줄 4 + 마스티콘 줄 1), 오른쪽 = 문구 · 버튼.
  탭 한 번이 한 턴이라 칸 그림만 바꿔 다시 그린다(규칙: shared/game/invader-game.ts).
  칸마다 가운데 그림 + 반 줄에 걸친 버그 · 폭발의 반쪽 그림(_upper 는 칸 아래쪽 · _lower 는 칸 위쪽).
-->
<FrameLayout xmlns:android="http://schemas.android.com/apk/res/android"
    android:id="@+id/game_root"
    android:layout_width="match_parent"
    android:layout_height="match_parent"
    android:background="@drawable/widget_bg"
    android:clipToOutline="true">

    <ImageView
        android:layout_width="match_parent"
        android:layout_height="match_parent"
        android:importantForAccessibility="no"
        android:scaleType="fitXY"
        android:src="@drawable/widget_bg_stars_4x2" />

    <LinearLayout
        android:layout_width="match_parent"
        android:layout_height="match_parent"
        android:orientation="horizontal"
        android:padding="12dp">

        <LinearLayout
            android:id="@+id/game_board"
            android:layout_width="0dp"
            android:layout_height="match_parent"
            android:layout_weight="1"
            android:orientation="vertical">{rows}
        </LinearLayout>

        <LinearLayout
            android:layout_width="112dp"
            android:layout_height="match_parent"
            android:layout_marginStart="8dp"
            android:orientation="vertical">

            <ImageView
                android:id="@+id/game_hud"
                android:layout_width="wrap_content"
                android:layout_height="wrap_content"
                android:importantForAccessibility="no" />

            <ImageView
                android:id="@+id/game_best"
                android:layout_width="wrap_content"
                android:layout_height="wrap_content"
                android:layout_marginTop="4dp"
                android:importantForAccessibility="no" />

            <ImageView
                android:id="@+id/game_msg"
                android:layout_width="wrap_content"
                android:layout_height="wrap_content"
                android:layout_marginTop="8dp"
                android:importantForAccessibility="no" />

            <FrameLayout
                android:layout_width="match_parent"
                android:layout_height="0dp"
                android:layout_weight="1" />

            <LinearLayout
                android:layout_width="match_parent"
                android:layout_height="wrap_content"
                android:orientation="horizontal">{button('game_left', 'widget_px_box_white', image(src='game_arrow_left'), weight=True)}{button('game_right', 'widget_px_box_white', image(src='game_arrow_right'), weight=True, gap=True)}
            </LinearLayout>

            <LinearLayout
                android:layout_width="match_parent"
                android:layout_height="wrap_content"
                android:layout_marginTop="6dp"
                android:orientation="horizontal">{button('game_quit', 'widget_px_box_white', image(id_='game_quit_text'))}{button('game_fire', 'widget_px_box_yellow', image(id_='game_fire_text'), weight=True, gap=True)}
            </LinearLayout>
        </LinearLayout>
    </LinearLayout>
</FrameLayout>
'''
    with open(sys.argv[1], 'w', encoding='utf-8', newline='\n') as fh:
        fh.write(xml)


if __name__ == '__main__':
    main()
