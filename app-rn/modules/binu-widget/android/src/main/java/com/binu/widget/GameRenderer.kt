package com.binu.widget

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.view.View
import android.widget.RemoteViews

/**
 * 미니게임 화면(`widget_game.xml`). 판 상태 하나 → 칸 그림 25칸 · 문구 · 버튼.
 *
 * 탭 한 번이 한 턴이라 "움직임" 은 칸 그림을 바꿔 다시 그리는 것으로 충분하다. 버그는 반 줄씩
 * 내려오므로 두 줄 사이에서는 반쪽 그림 두 장으로 그린다([GameBoard]). 명중 · 빗나감은 그 턴의
 * 총알 줄기와 폭발을 한 장면에 같이 그려 보여 준다.
 */
internal object GameRenderer {

    /**
     * @param hitRow 이번 턴에 명중했다면 버그가 맞은 높이(걸음 · 반 줄 단위, `enemyRow` 와 같다). 규칙은
     *   명중하자마자 새 버그를 내보내므로 상태만으로는 폭발 자리를 알 수 없다 — 차례를 넘긴 쪽(provider)이
     *   넘겨 준다.
     */
    fun build(context: Context, state: InvaderGame.State, hitRow: Int?): RemoteViews {
        val res = context.resources
        val density = res.displayMetrics.density
        val views = RemoteViews(context.packageName, R.layout.widget_game)
        val white = res.getColor(R.color.widget_white, null)
        val cyan = res.getColor(R.color.widget_cyan, null)
        val orange = res.getColor(R.color.widget_orange, null)
        val yellow = res.getColor(R.color.widget_yellow, null)

        // 칸: 버그 · 총알 · 폭발 · 마스티콘. 반쪽 칸은 윗반쪽이 줄 0 … ROWS-1, 아랫반쪽이 줄 1 … ROWS 에만 있다.
        val board = GameBoard.cells(state, hitRow)
        for (r in 0..InvaderGame.ROWS) {
            for (c in 0 until InvaderGame.COLS) {
                val cell = board[r][c]
                views.setImageViewResource(CELLS[r][c], fullDrawable(cell.full))
                if (r < InvaderGame.ROWS) views.setImageViewResource(UPPER[r][c], upperDrawable(cell.upper))
                if (r > 0) views.setImageViewResource(LOWER[r - 1][c], lowerDrawable(cell.lower))
            }
        }

        // 오른쪽 문구 · 점수. 판 폭을 뺀 오른쪽 열(112dp)에 맞춰 그린다.
        val panelPx = (PANEL_DP * density).toInt()
        views.setImageViewBitmap(
            R.id.game_hud,
            PixelText.render(
                context,
                listOf(PixelText.Span(res.getString(R.string.binu_game_score, state.score), orange, bold = true)),
                listOf(12),
                panelPx,
            ),
        )
        views.setImageViewBitmap(
            R.id.game_best,
            PixelText.render(
                context,
                listOf(PixelText.Span(res.getString(R.string.binu_game_best, state.best), white)),
                listOf(12),
                panelPx,
            ),
        )
        val message = res.getString(messageFor(state))
        views.setImageViewBitmap(
            R.id.game_msg,
            PixelText.render(context, listOf(PixelText.Span(message, cyan)), listOf(18, 12), panelPx),
        )
        views.setContentDescription(R.id.game_board, message)
        views.setImageViewBitmap(
            R.id.game_fire_text,
            PixelText.render(
                context,
                listOf(
                    PixelText.Span(
                        res.getString(if (state.over) R.string.binu_game_again else R.string.binu_game_fire),
                        yellow,
                        bold = true,
                    ),
                ),
                listOf(12),
                panelPx,
            ),
        )
        views.setImageViewBitmap(
            R.id.game_quit_text,
            PixelText.render(context, listOf(PixelText.Span(res.getString(R.string.binu_game_quit), white)), listOf(12), panelPx),
        )
        views.setContentDescription(R.id.game_left, res.getString(R.string.binu_game_left))
        views.setContentDescription(R.id.game_right, res.getString(R.string.binu_game_right))
        views.setContentDescription(
            R.id.game_fire,
            res.getString(if (state.over) R.string.binu_game_again else R.string.binu_game_fire),
        )
        views.setContentDescription(R.id.game_quit, res.getString(R.string.binu_game_quit))
        // 게임이 끝나면 방향 버튼은 쓸 일이 없다 — 흐리게가 아니라 숨겨서 "다시" 로 눈이 가게 한다.
        val moveVisibility = if (state.over) View.INVISIBLE else View.VISIBLE
        views.setViewVisibility(R.id.game_left, moveVisibility)
        views.setViewVisibility(R.id.game_right, moveVisibility)

        views.setOnClickPendingIntent(R.id.game_left, action(context, MasticonWidgetProvider.ACTION_GAME_LEFT, 1))
        views.setOnClickPendingIntent(R.id.game_right, action(context, MasticonWidgetProvider.ACTION_GAME_RIGHT, 2))
        views.setOnClickPendingIntent(R.id.game_fire, action(context, MasticonWidgetProvider.ACTION_GAME_FIRE, 3))
        views.setOnClickPendingIntent(R.id.game_quit, action(context, MasticonWidgetProvider.ACTION_GAME_QUIT, 4))
        return views
    }

    private fun fullDrawable(sprite: GameBoard.Sprite?): Int = when (sprite) {
        GameBoard.Sprite.BUG -> R.drawable.game_bug
        GameBoard.Sprite.BOOM -> R.drawable.game_boom
        GameBoard.Sprite.SHOT -> R.drawable.game_shot
        GameBoard.Sprite.MASTICON -> R.drawable.masticon_idle_r_0
        GameBoard.Sprite.MASTICON_SLEEP -> R.drawable.masticon_sleep_0
        null -> 0
    }

    /** 칸 아래쪽에 붙이는 윗반쪽 — 두 줄 사이에 걸치는 것은 버그와 폭발뿐이다. */
    private fun upperDrawable(sprite: GameBoard.Sprite?): Int = when (sprite) {
        GameBoard.Sprite.BUG -> R.drawable.game_bug_upper
        GameBoard.Sprite.BOOM -> R.drawable.game_boom_upper
        else -> 0
    }

    /** 칸 위쪽에 붙이는 아랫반쪽. */
    private fun lowerDrawable(sprite: GameBoard.Sprite?): Int = when (sprite) {
        GameBoard.Sprite.BUG -> R.drawable.game_bug_lower
        GameBoard.Sprite.BOOM -> R.drawable.game_boom_lower
        else -> 0
    }

    private fun messageFor(state: InvaderGame.State): Int = when (state.event) {
        // 단계가 올라 버그가 실제로 빨라지는 명중(5 · 10 · 15 · 20 · 25점)에만 "빨라진다!" — 가장 빠른 뒤로는 "명중!".
        InvaderGame.Event.HIT ->
            if (InvaderGame.rateN(state.score) > InvaderGame.rateN(state.score - 1)) {
                R.string.binu_game_msg_fast
            } else {
                R.string.binu_game_msg_hit
            }
        InvaderGame.Event.MISS -> R.string.binu_game_msg_miss
        InvaderGame.Event.MOVE -> R.string.binu_game_msg_move
        InvaderGame.Event.OVER -> R.string.binu_game_msg_over
        else -> R.string.binu_game_msg_start
    }

    private fun action(context: Context, action: String, requestCode: Int): PendingIntent =
        PendingIntent.getBroadcast(
            context,
            REQUEST_BASE + requestCode,
            Intent(context, MasticonWidgetProvider::class.java).setAction(action),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )

    /** 판의 칸 id — [줄][열]. 줄 0–3 은 버그 줄, 줄 4 는 마스티콘 줄 (`tools/gen_game_layout.py`). */
    private val CELLS = arrayOf(
        intArrayOf(R.id.game_r0_c0, R.id.game_r0_c1, R.id.game_r0_c2, R.id.game_r0_c3, R.id.game_r0_c4),
        intArrayOf(R.id.game_r1_c0, R.id.game_r1_c1, R.id.game_r1_c2, R.id.game_r1_c3, R.id.game_r1_c4),
        intArrayOf(R.id.game_r2_c0, R.id.game_r2_c1, R.id.game_r2_c2, R.id.game_r2_c3, R.id.game_r2_c4),
        intArrayOf(R.id.game_r3_c0, R.id.game_r3_c1, R.id.game_r3_c2, R.id.game_r3_c3, R.id.game_r3_c4),
        intArrayOf(R.id.game_r4_c0, R.id.game_r4_c1, R.id.game_r4_c2, R.id.game_r4_c3, R.id.game_r4_c4),
    )

    /** 윗반쪽 칸(칸 아래쪽에 붙는다) — [줄][열], 줄 0–3. */
    private val UPPER = arrayOf(
        intArrayOf(
            R.id.game_r0_c0_upper, R.id.game_r0_c1_upper, R.id.game_r0_c2_upper,
            R.id.game_r0_c3_upper, R.id.game_r0_c4_upper,
        ),
        intArrayOf(
            R.id.game_r1_c0_upper, R.id.game_r1_c1_upper, R.id.game_r1_c2_upper,
            R.id.game_r1_c3_upper, R.id.game_r1_c4_upper,
        ),
        intArrayOf(
            R.id.game_r2_c0_upper, R.id.game_r2_c1_upper, R.id.game_r2_c2_upper,
            R.id.game_r2_c3_upper, R.id.game_r2_c4_upper,
        ),
        intArrayOf(
            R.id.game_r3_c0_upper, R.id.game_r3_c1_upper, R.id.game_r3_c2_upper,
            R.id.game_r3_c3_upper, R.id.game_r3_c4_upper,
        ),
    )

    /** 아랫반쪽 칸(칸 위쪽에 붙는다) — [줄 − 1][열], 줄 1–4. */
    private val LOWER = arrayOf(
        intArrayOf(
            R.id.game_r1_c0_lower, R.id.game_r1_c1_lower, R.id.game_r1_c2_lower,
            R.id.game_r1_c3_lower, R.id.game_r1_c4_lower,
        ),
        intArrayOf(
            R.id.game_r2_c0_lower, R.id.game_r2_c1_lower, R.id.game_r2_c2_lower,
            R.id.game_r2_c3_lower, R.id.game_r2_c4_lower,
        ),
        intArrayOf(
            R.id.game_r3_c0_lower, R.id.game_r3_c1_lower, R.id.game_r3_c2_lower,
            R.id.game_r3_c3_lower, R.id.game_r3_c4_lower,
        ),
        intArrayOf(
            R.id.game_r4_c0_lower, R.id.game_r4_c1_lower, R.id.game_r4_c2_lower,
            R.id.game_r4_c3_lower, R.id.game_r4_c4_lower,
        ),
    )

    /** 오른쪽 열 폭 — 레이아웃과 같은 112dp. */
    private const val PANEL_DP = 112

    private const val REQUEST_BASE = 7300
}
