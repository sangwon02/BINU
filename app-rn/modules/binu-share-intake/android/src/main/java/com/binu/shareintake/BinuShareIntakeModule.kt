package com.binu.shareintake

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

private const val EVENT_SHARE_RECEIVED = "onShareReceived"

/**
 * 앱(JS) ↔ 공유 저장소 브리지. JS 는 `modules/binu-share-intake/index.ts` 로 부른다.
 *
 * 사진을 받는 일은 JS 가 뜨기 전에도 일어나므로 `ShareIntakeCapture` 가 맡는다. 여기는 읽기 · 지우기와
 * 도착 알림만 한다.
 */
class BinuShareIntakeModule : Module() {

    private val context
        get() = requireNotNull(appContext.reactContext) { "BinuShareIntake: React context 없음" }

    private val onPublished: () -> Unit = { sendEvent(EVENT_SHARE_RECEIVED) }

    override fun definition() = ModuleDefinition {
        Name("BinuShareIntake")

        Events(EVENT_SHARE_RECEIVED)

        OnCreate { ShareIntakeCapture.setListener(onPublished) }

        OnDestroy { ShareIntakeCapture.clearListener(onPublished) }

        AsyncFunction("listPendingShares") { ->
            ShareInbox(context).list()
        }

        AsyncFunction("deleteShareBatch") { id: String ->
            ShareInbox(context).delete(id)
        }

        AsyncFunction("deleteSharedPhoto") { id: String, file: String ->
            ShareInbox(context).deletePhoto(id, file)
        }

        AsyncFunction("clearShares") { ->
            ShareInbox(context).clear()
        }
    }
}
