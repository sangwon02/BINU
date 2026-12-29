"""widget_masticon.xml 생성기 — 마스티콘 모션 프레임(ViewFlipper 네 벌)을 손으로 쓰지 않는다.

    python -I tools/gen_widget_layout.py android/src/main/res/layout/widget_masticon.xml tools/widget_masticon.template.xml

레이아웃을 고칠 때는 템플릿(`widget_masticon.template.xml`)을 고치고 다시 만든다. 템플릿의
`{{FLIPPERS}}` 자리에 아래 프레임 목록으로 만든 플리퍼가 들어간다. 프레임 이름은
`masticon_to_vector.py` 가 만든 drawable 이다.
"""

import sys

out = sys.argv[1]
frames = {
    'idle': ['masticon_idle_l_0', 'masticon_idle_l_1'] * 2 + ['masticon_idle_r_0', 'masticon_idle_r_1'] * 2,
    'sleep': [f'masticon_sleep_{i}' for i in range(6)],
    'wake': [f'masticon_wake_{i}' for i in range(4)],
    'sink': [f'masticon_sink_{i}' for i in range(12)],
}
interval = {'idle': 850, 'sleep': 1100, 'wake': 1100, 'sink': 550}
IND = ' ' * 20


def flipper(name):
    imgs = ''.join(
        f'''
{IND}    <ImageView
{IND}        android:layout_width="match_parent"
{IND}        android:layout_height="match_parent"
{IND}        android:importantForAccessibility="no"
{IND}        android:scaleType="fitCenter"
{IND}        android:src="@drawable/{d}" />'''
        for d in frames[name]
    )
    vis = 'visible' if name == 'idle' else 'gone'
    return f'''
{IND}<ViewFlipper
{IND}    android:id="@+id/widget_flip_{name}"
{IND}    android:layout_width="match_parent"
{IND}    android:layout_height="match_parent"
{IND}    android:autoStart="true"
{IND}    android:flipInterval="{interval[name]}"
{IND}    android:visibility="{vis}">{imgs}
{IND}</ViewFlipper>
'''


flips = ''.join(flipper(n) for n in ['idle', 'sleep', 'wake', 'sink'])
template = open(sys.argv[2], encoding='utf-8').read()
open(out, 'w', encoding='utf-8', newline='\n').write(template.replace('{{FLIPPERS}}', flips))
