package com.binu.widget

/**
 * 미니게임 판 한 장 — 칸마다 무엇을 그릴지. 안드로이드 그림(drawable)과 무관해서 JVM 테스트로 바로
 * 확인한다(`GameBoardTest`). [GameRenderer] 가 이것을 drawable 로 바꿔 칸에 넣는다.
 *
 * 버그 높이(`enemyRow`)와 폭발 자리(`hitRow`)는 걸음(반 줄) 단위다([InvaderGame.STEPS_PER_ROW]).
 * 한 줄에 딱 맞으면 그 칸 가운데에 온 그림을, 두 줄 사이면 위 칸 **아래쪽**에 윗반쪽 · 아래 칸
 * **위쪽**에 아랫반쪽을 그린다. RemoteViews 는 그림을 움직일 수 없어서 반쪽 두 장을 칸 경계에 맞붙여
 * "사이" 를 만든다(`widget_game.xml` 의 `_upper` · `_lower` 칸, `tools/gen_game_layout.py`).
 * 반쪽 그림은 반 줄(2걸음) 기준이다 — STEPS_PER_ROW 를 바꾸면 줄 사이 높이는 모두 "반쯤" 으로 그린다.
 *
 * 겹치면 먼저 놓은 것이 이긴다: 마스티콘 → 폭발 · 총알 → 버그.
 */
internal object GameBoard {

    enum class Sprite { BUG, BOOM, SHOT, MASTICON, MASTICON_SLEEP }

    /** 칸 하나 — [full] 칸 가운데, [upper] 칸 아래쪽에 붙인 윗반쪽, [lower] 칸 위쪽에 붙인 아랫반쪽. */
    data class Cell(val full: Sprite? = null, val upper: Sprite? = null, val lower: Sprite? = null) {
        val isEmpty: Boolean get() = full == null && upper == null && lower == null
    }

    /**
     * 폭발 자리(걸음) — 버그가 맞은 높이. 다만 마스티콘 줄에 걸치면 아랫반쪽이 마스티콘에 가려 반 토막이
     * 되므로 마지막 버그 줄에 온전히 그린다. iOS `GameBoardView.boomPosition` 과 같다.
     */
    fun boomAt(hitRow: Int): Int = minOf(hitRow, InvaderGame.BOTTOM - InvaderGame.STEPS_PER_ROW)

    /** [InvaderGame.ROWS] + 1 줄 × [InvaderGame.COLS] 열. 마지막 줄이 마스티콘 줄. */
    fun cells(state: InvaderGame.State, hitRow: Int?): List<List<Cell>> {
        val rows = InvaderGame.ROWS
        val steps = InvaderGame.STEPS_PER_ROW
        val grid = Array(rows + 1) { Array(InvaderGame.COLS) { Cell() } }

        /** 높이 [at](걸음)에 [sprite] 를 놓는다. 이미 무언가 그린 칸은 건너뛴다(먼저 놓은 것이 이긴다). */
        fun place(sprite: Sprite, at: Int, col: Int) {
            val row = at / steps
            if (at % steps == 0) {
                if (row <= rows && grid[row][col].isEmpty) grid[row][col] = Cell(full = sprite)
                return
            }
            if (row <= rows && grid[row][col].isEmpty) grid[row][col] = Cell(upper = sprite)
            if (row + 1 <= rows && grid[row + 1][col].isEmpty) grid[row + 1][col] = Cell(lower = sprite)
        }

        // 1. 마스티콘 — 이 칸에는 다른 것을 그리지 않는다(버그 아랫반쪽이 내려와도 마스티콘이 이긴다).
        grid[rows][state.player] = Cell(
            full = if (state.over) Sprite.MASTICON_SLEEP else Sprite.MASTICON,
        )

        if (state.event == InvaderGame.Event.HIT && hitRow != null) {
            // 2. 명중한 턴 — 버그가 있던 자리에 폭발, 그 아래로 마스티콘까지 총알 줄기. 총알은 폭발에
            //    걸치지 않은 칸부터(폭발이 두 줄 사이면 반 칸 띄운다).
            val boom = boomAt(hitRow)
            place(Sprite.BOOM, boom, state.player)
            val firstShot = (boom + 2 * steps - 1) / steps
            for (r in firstShot until rows) grid[r][state.player] = Cell(full = Sprite.SHOT)
        } else if (state.event == InvaderGame.Event.MISS) {
            // 3. 빗나간 턴 — 마스티콘 열 끝까지 총알 줄기(빗나갔으니 버그는 이 열에 없다).
            for (r in 0 until rows) grid[r][state.player] = Cell(full = Sprite.SHOT)
        }

        // 4. 버그. 끝난 판은 마스티콘 줄에 있다 — 줄 단위로 저장된 옛 판이 끝나 있어도 바닥에 보인다.
        //    명중한 턴의 새 버그가 폭발과 겹치면(같은 열 맨 위) 그 화면에는 폭발만 보인다.
        place(Sprite.BUG, if (state.over) InvaderGame.BOTTOM else state.enemyRow, state.enemyCol)

        return grid.map { it.toList() }
    }
}
