package com.binu.widget

import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.Context
import android.content.Intent
import android.os.Bundle

/**
 * 마스티콘 위젯 provider. 그리는 일은 전부 [WidgetUpdater] 에 맡긴다.
 *
 * 재부팅하면 시스템이 APPWIDGET_UPDATE 를 다시 보내 마지막 스냅샷으로 그려지고, 그때
 * 알람(재부팅으로 사라진다)도 다시 걸린다.
 */
class MasticonWidgetProvider : AppWidgetProvider() {

    override fun onUpdate(context: Context, manager: AppWidgetManager, appWidgetIds: IntArray) {
        WidgetUpdater.refresh(context, goAsync())
    }

    // 크기를 바꾸면 말풍선 글자를 새 폭에 맞춰 다시 그린다.
    override fun onAppWidgetOptionsChanged(
        context: Context,
        manager: AppWidgetManager,
        appWidgetId: Int,
        newOptions: Bundle,
    ) {
        WidgetUpdater.refresh(context, goAsync())
    }

    override fun onDisabled(context: Context) {
        WidgetUpdater.cancelAlarms(context)
    }

    override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
            ACTION_TICK -> WidgetUpdater.refresh(context, goAsync())
            // "나중에" — 말풍선만 내린다. 편지 수는 앱이 정확히 알 때까지 그대로다.
            ACTION_LATER -> {
                WidgetStore(context).update { it.copy(latest = null) }
                WidgetUpdater.refresh(context, goAsync())
            }
            ACTION_GAME_ENTER -> WidgetUpdater.gameAction(context, WidgetUpdater.GAME_ENTER, goAsync())
            ACTION_GAME_LEFT -> WidgetUpdater.gameAction(context, InvaderGame.Action.LEFT, goAsync())
            ACTION_GAME_RIGHT -> WidgetUpdater.gameAction(context, InvaderGame.Action.RIGHT, goAsync())
            ACTION_GAME_FIRE -> WidgetUpdater.gameAction(context, InvaderGame.Action.FIRE, goAsync())
            ACTION_GAME_QUIT -> WidgetUpdater.gameAction(context, WidgetUpdater.GAME_QUIT, goAsync())
            else -> super.onReceive(context, intent)
        }
    }

    companion object {
        const val ACTION_TICK = "com.binu.widget.action.TICK"
        const val ACTION_LATER = "com.binu.widget.action.LATER"

        // 미니게임 — 마스티콘을 누르면 들어가고, 버튼 하나가 한 턴이다.
        const val ACTION_GAME_ENTER = "com.binu.widget.action.GAME_ENTER"
        const val ACTION_GAME_LEFT = "com.binu.widget.action.GAME_LEFT"
        const val ACTION_GAME_RIGHT = "com.binu.widget.action.GAME_RIGHT"
        const val ACTION_GAME_FIRE = "com.binu.widget.action.GAME_FIRE"
        const val ACTION_GAME_QUIT = "com.binu.widget.action.GAME_QUIT"
    }
}
