package com.binu.widget

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test
import java.io.File

/**
 * Kotlin 규칙이 기준 구현(TS)과 같은지 — 같은 골든 벡터(`shared/game/invader_vectors.json`)를 돌린다.
 *
 *   cd app-rn/android && ./gradlew :binu-widget:testDebugUnitTest
 */
class InvaderGameTest {

    private fun vectors(): JSONObject {
        // Gradle 은 모듈 폴더(modules/binu-widget/android)에서 테스트를 돌린다.
        val file = File("../shared/game/invader_vectors.json")
        return JSONObject(file.readText(Charsets.UTF_8))
    }

    @Test
    fun boardSizeMatches() {
        val v = vectors()
        assertEquals(InvaderGame.COLS, v.getInt("cols"))
        assertEquals(InvaderGame.ROWS, v.getInt("rows"))
        assertEquals(InvaderGame.STEPS_PER_ROW, v.getInt("stepsPerRow"))
    }

    @Test
    fun stageLadderGetsFasterUntilTheCap() {
        val scores = listOf(0, 4, 5, 10, 15, 20, 25, 30, 1000)
        assertEquals(listOf(3, 3, 4, 5, 6, 7, 8, 8, 8), scores.map(InvaderGame::rateN))
        // 어느 4턴을 잘라 봐도 정확히 n 걸음.
        for (score in scores) {
            for (from in 0 until 40) {
                val sum = (from + 1..from + InvaderGame.RATE_TURNS).sumOf { InvaderGame.halfStepsThisTurn(it, score) }
                assertEquals("score $score · from $from", InvaderGame.rateN(score), sum)
            }
        }
    }

    /** 죽은 판 — 12점 · 57턴에 바닥까지 뚫렸다. 최고 점수는 15. */
    private val over = InvaderGame.newGame(5).copy(
        score = 12,
        best = 15,
        turn = 57,
        enemyCol = 3,
        enemyRow = InvaderGame.BOTTOM,
        over = true,
        event = InvaderGame.Event.OVER,
    )

    @Test
    fun theNextGameAfterGameOverStartsFromZero() {
        // 죽은 판 — 다시(fire) · 새 게임(start) 모두 0점 · 0턴 · 맨 위에서. 최고 점수만 남는다.
        for (action in listOf(InvaderGame.Action.FIRE, InvaderGame.Action.START)) {
            val next = InvaderGame.step(over, action)
            assertEquals("$action · score", 0, next.score)
            assertEquals("$action · turn", 0, next.turn)
            assertEquals("$action · enemyRow", 0, next.enemyRow)
            assertEquals("$action · over", false, next.over)
            assertEquals("$action · event", InvaderGame.Event.START, next.event)
            assertEquals("$action · best", 15, next.best)
        }
    }

    @Test
    fun reenteringAFinishedGameStartsANewOneRightAway() {
        // 끝난 판에 다시 들어오면(enter) 끝난 화면 없이 곧바로 새 판 — "다시" 와 같은 판(iOS `resumed` 와 같다).
        val next = InvaderGame.resumed(over)
        assertEquals(0, next.score)
        assertEquals(0, next.turn)
        assertEquals(0, next.enemyRow)
        assertEquals(false, next.over)
        assertEquals(InvaderGame.Event.START, next.event)
        assertEquals(15, next.best)
        assertEquals(InvaderGame.step(over, InvaderGame.Action.FIRE), next)
    }

    @Test
    fun reenteringALiveGameContinuesWhereItWas() {
        // 살아 있는 판은 그 자리에서 잇는다 — 지난 턴의 폭발(hit)만 지운다.
        val live = InvaderGame.newGame(5).copy(
            player = 1,
            enemyCol = 4,
            enemyRow = 5,
            score = 3,
            best = 15,
            turn = 9,
            event = InvaderGame.Event.HIT,
        )
        assertEquals(live.copy(event = InvaderGame.Event.START), InvaderGame.resumed(live))
    }

    @Test
    fun everyVectorMatchesTurnByTurn() {
        val list = vectors().getJSONArray("vectors")
        for (i in 0 until list.length()) {
            val vector = list.getJSONObject(i)
            val name = vector.getString("name")
            var state = InvaderGame.newGame(vector.getLong("seed"))
            assertEquals("$name · initial", InvaderGame.State.fromJson(vector.getJSONObject("initial")), state)
            val steps = vector.getJSONArray("steps")
            for (t in 0 until steps.length()) {
                val step = steps.getJSONObject(t)
                state = InvaderGame.step(state, step.getString("action"))
                assertEquals("$name · turn $t", InvaderGame.State.fromJson(step.getJSONObject("state")), state)
            }
        }
    }
}
