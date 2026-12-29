package com.binu.widget

import org.json.JSONObject

/**
 * 마스티콘 "버그 막기" 규칙 — `shared/game/invader-game.ts`(기준 구현)를 그대로 옮긴 것.
 * 규칙은 그 파일의 주석이 정본이고, 같은지는 `invader_vectors.json` 골든 벡터로 확인한다
 * (`src/test/.../InvaderGameTest.kt`). 여기서 규칙을 바꾸지 않는다 — 바꾸려면 기준 구현과
 * 벡터를 같은 PR 에서 함께 고친다.
 */
internal object InvaderGame {
    const val COLS = 5
    const val ROWS = 4

    /** 버그가 한 줄을 몇 걸음에 내려오나 — 2 면 반 줄씩([State.enemyRow] 는 걸음 단위). */
    const val STEPS_PER_ROW = 2

    /** 버그가 마스티콘 줄에 닿는 높이(걸음) — 여기까지 내려오면 게임 끝. */
    const val BOTTOM = ROWS * STEPS_PER_ROW

    object Action {
        const val LEFT = "left"
        const val RIGHT = "right"
        const val FIRE = "fire"
        const val START = "start"
    }

    object Event {
        const val START = "start"
        const val MOVE = "move"
        const val MISS = "miss"
        const val HIT = "hit"
        const val OVER = "over"
    }

    /**
     * @property enemyRow 버그의 높이 — 키 이름은 저장된 판과 맞추느라 그대로지만 **걸음(반 줄) 단위**다
     *   (0 … [BOTTOM]). 줄로는 `enemyRow / STEPS_PER_ROW` 이고, 홀수면 두 줄 사이.
     * @property rng 다음 xorshift32 씨앗 — 부호 없는 32비트 값을 Long 으로 든다.
     */
    data class State(
        val player: Int,
        val enemyCol: Int,
        val enemyRow: Int,
        val score: Int,
        val best: Int,
        val turn: Int,
        val rng: Long,
        val over: Boolean,
        val event: String,
    ) {
        fun toJson(): JSONObject = JSONObject()
            .put("player", player)
            .put("enemyCol", enemyCol)
            .put("enemyRow", enemyRow)
            .put("score", score)
            .put("best", best)
            .put("turn", turn)
            .put("rng", rng)
            .put("over", over)
            .put("event", event)

        companion object {
            fun fromJson(o: JSONObject) = State(
                player = o.getInt("player"),
                enemyCol = o.getInt("enemyCol"),
                enemyRow = o.getInt("enemyRow"),
                score = o.getInt("score"),
                best = o.getInt("best"),
                turn = o.getInt("turn"),
                rng = o.getLong("rng"),
                over = o.getBoolean("over"),
                event = o.getString("event"),
            )
        }
    }

    fun xorshift32(x: Long): Long {
        var v = x.toInt()
        v = v xor (v shl 13)
        v = v xor (v ushr 17)
        v = v xor (v shl 5)
        return v.toLong() and 0xFFFFFFFFL
    }

    private fun spawn(rng: Long): Pair<Long, Int> {
        val next = xorshift32(rng)
        return next to (next % COLS).toInt()
    }

    /** 몇 점마다 한 단계 오르나. */
    const val STAGE_POINTS = 5

    /** 0단계 빠르기 — [RATE_TURNS] 턴에 이만큼 걸음(3 이면 4턴에 3걸음). */
    const val BASE_N = 3

    /** 가장 빠를 때 — [RATE_TURNS] 턴에 이만큼(8 이면 매 턴 두 걸음 = 한 줄). */
    const val MAX_N = 8

    /** 빠르기 n 을 몇 턴 동안의 걸음 수로 세나. */
    const val RATE_TURNS = 4

    /** 단계 — 0, 1, 2 …([STAGE_POINTS] 점마다). */
    fun stageOf(score: Int): Int = score / STAGE_POINTS

    /** 빠르기 n — [RATE_TURNS] 턴 동안 내려오는 걸음 수. 단계마다 하나씩, [MAX_N] 까지. */
    fun rateN(score: Int): Int = minOf(BASE_N + stageOf(score), MAX_N)

    /**
     * 이번 턴([turn] ≥ 1, 이번 턴까지 센 값)에 버그가 내려오는 걸음(반 줄) 수 — 기준 구현의 박자표.
     * 피연산자가 0 이상이라 정수 나눗셈이 TS 의 `Math.floor` 와 같다.
     */
    fun halfStepsThisTurn(turn: Int, score: Int): Int {
        val n = rateN(score)
        return turn * n / RATE_TURNS - (turn - 1) * n / RATE_TURNS
    }

    fun newGame(seed: Long, best: Int = 0): State {
        val s = seed and 0xFFFFFFFFL
        val (rng, col) = spawn(if (s == 0L) 1L else s)
        return State(
            player = COLS / 2,
            enemyCol = col,
            enemyRow = 0,
            score = 0,
            best = best,
            turn = 0,
            rng = rng,
            over = false,
            event = Event.START,
        )
    }

    /**
     * 다시 들어올 때(enter)의 판 — 화면 규칙(플랫폼 몫)이라 기준 구현 · 골든 벡터에는 없다. iOS
     * `InvaderGame.resumed` 와 같다: 끝난 판이면 끝난 화면을 다시 보여 주지 않고 0점 · 0턴 · 맨 위에서 새 판
     * (최고 점수만 남는다 — "다시" 와 같은 판), 살아 있으면 그 자리에서 잇는다.
     */
    fun resumed(state: State): State {
        if (state.over) return newGame(state.rng, state.best)
        // 지난 턴(총알 · 폭발)을 다시 보여 주지 않는다. event 는 화면용이라 규칙(step)은 읽지 않는다.
        return state.copy(event = Event.START)
    }

    fun step(state: State, action: String): State {
        if (action == Action.START) return newGame(state.rng, state.best)
        if (state.over) return if (action == Action.FIRE) newGame(state.rng, state.best) else state

        var s = state.copy(turn = state.turn + 1)
        when (action) {
            Action.LEFT -> s = s.copy(player = maxOf(0, s.player - 1), event = Event.MOVE)
            Action.RIGHT -> s = s.copy(player = minOf(COLS - 1, s.player + 1), event = Event.MOVE)
            else -> {
                if (s.enemyCol == s.player) {
                    val score = s.score + 1
                    val (rng, col) = spawn(s.rng)
                    return s.copy(
                        score = score,
                        best = maxOf(s.best, score),
                        rng = rng,
                        enemyCol = col,
                        enemyRow = 0,
                        event = Event.HIT,
                    )
                }
                s = s.copy(event = Event.MISS)
            }
        }
        s = s.copy(enemyRow = s.enemyRow + halfStepsThisTurn(s.turn, s.score))
        if (s.enemyRow >= BOTTOM) s = s.copy(enemyRow = BOTTOM, over = true, event = Event.OVER)
        return s
    }
}
