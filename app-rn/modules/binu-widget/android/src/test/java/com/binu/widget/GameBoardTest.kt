package com.binu.widget

import com.binu.widget.GameBoard.Cell
import com.binu.widget.GameBoard.Sprite
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * 게임 판 그림 — 반 줄 높이를 반쪽 그림 두 장으로 나누는지, 겹칠 때 무엇이 이기는지.
 *
 *   cd app-rn/android && ./gradlew :binu-widget:testDebugUnitTest
 */
class GameBoardTest {

    private val rows = InvaderGame.ROWS
    private val bottom = InvaderGame.BOTTOM

    private fun state(
        enemyRow: Int,
        enemyCol: Int = 0,
        player: Int = 2,
        event: String = InvaderGame.Event.MOVE,
        over: Boolean = false,
    ) = InvaderGame.newGame(5).copy(
        enemyRow = enemyRow,
        enemyCol = enemyCol,
        player = player,
        event = event,
        over = over,
    )

    /** 버그 · 폭발이 그려진 칸만 (줄, 열) → 칸. */
    private fun sprites(state: InvaderGame.State, hitRow: Int? = null): Map<Pair<Int, Int>, Cell> {
        val out = mutableMapOf<Pair<Int, Int>, Cell>()
        GameBoard.cells(state, hitRow).forEachIndexed { r, line ->
            line.forEachIndexed { c, cell -> if (!cell.isEmpty) out[r to c] = cell }
        }
        return out
    }

    private val masticon = Cell(full = Sprite.MASTICON)

    @Test
    fun aWholeRowIsOneFullSprite() {
        assertEquals(
            mapOf((1 to 0) to Cell(full = Sprite.BUG), (rows to 2) to masticon),
            sprites(state(enemyRow = 2)),
        )
    }

    @Test
    fun halfwaySplitsTheBugAcrossTwoCells() {
        assertEquals(
            mapOf(
                (1 to 0) to Cell(upper = Sprite.BUG),
                (2 to 0) to Cell(lower = Sprite.BUG),
                (rows to 2) to masticon,
            ),
            sprites(state(enemyRow = 3)),
        )
    }

    @Test
    fun theLowerHalfReachesThePlayerRowExceptOnTheMasticon() {
        assertEquals(
            Cell(lower = Sprite.BUG),
            sprites(state(enemyRow = bottom - 1, enemyCol = 0))[rows to 0],
        )
        val onPlayer = sprites(state(enemyRow = bottom - 1, enemyCol = 2))
        assertEquals(Cell(upper = Sprite.BUG), onPlayer[rows - 1 to 2])
        assertEquals(masticon, onPlayer[rows to 2])
    }

    @Test
    fun aHitHalfwayExplodesWhereTheBugWasAndTheShotStartsBelowIt() {
        // 버그가 줄 1 과 2 사이(높이 3)에서 맞았다 — 새 버그는 맨 위 다른 열.
        val board = sprites(state(enemyRow = 0, enemyCol = 4, event = InvaderGame.Event.HIT), hitRow = 3)
        assertEquals(Cell(upper = Sprite.BOOM), board[1 to 2])
        assertEquals(Cell(lower = Sprite.BOOM), board[2 to 2])
        assertEquals(Cell(full = Sprite.SHOT), board[3 to 2])
        assertEquals(Cell(full = Sprite.BUG), board[0 to 4])
    }

    @Test
    fun aHitOnAWholeRowKeepsTheOldPicture() {
        val board = sprites(state(enemyRow = 0, enemyCol = 4, event = InvaderGame.Event.HIT), hitRow = 2)
        assertEquals(Cell(full = Sprite.BOOM), board[1 to 2])
        assertEquals(Cell(full = Sprite.SHOT), board[2 to 2])
        assertEquals(Cell(full = Sprite.SHOT), board[3 to 2])
    }

    @Test
    fun aHitJustAboveTheMasticonExplodesWholeInTheLastBugRow() {
        val board = sprites(state(enemyRow = 0, enemyCol = 4, event = InvaderGame.Event.HIT), hitRow = bottom - 1)
        assertEquals(Cell(full = Sprite.BOOM), board[rows - 1 to 2])
        assertEquals(masticon, board[rows to 2])
    }

    @Test
    fun aNewBugUnderTheExplosionWaitsForTheNextScreen() {
        val board = sprites(state(enemyRow = 0, enemyCol = 2, event = InvaderGame.Event.HIT), hitRow = 1)
        assertEquals(Cell(upper = Sprite.BOOM), board[0 to 2])
        assertEquals(Cell(lower = Sprite.BOOM), board[1 to 2])
        assertEquals(emptyList<Cell>(), board.values.filter { Sprite.BUG in listOf(it.full, it.upper, it.lower) })
    }

    @Test
    fun aMissShootsTheWholeColumn() {
        val board = sprites(state(enemyRow = 3, enemyCol = 0, event = InvaderGame.Event.MISS))
        for (r in 0 until rows) assertEquals(Cell(full = Sprite.SHOT), board[r to 2])
    }

    @Test
    fun anOverBoardShowsTheBugOnTheMasticonLine() {
        val over = { col: Int, row: Int ->
            sprites(state(enemyRow = row, enemyCol = col, event = InvaderGame.Event.OVER, over = true))
        }
        val sleeping = Cell(full = Sprite.MASTICON_SLEEP)
        assertEquals(mapOf((rows to 0) to Cell(full = Sprite.BUG), (rows to 2) to sleeping), over(0, bottom))
        assertEquals(mapOf((rows to 2) to sleeping), over(2, bottom))
        // 반 줄 규칙 전에 저장된 끝난 판(높이 = ROWS)도 바닥에 그린다.
        assertEquals(mapOf((rows to 0) to Cell(full = Sprite.BUG), (rows to 2) to sleeping), over(0, rows))
    }
}
