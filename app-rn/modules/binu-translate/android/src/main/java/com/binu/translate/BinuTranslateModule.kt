package com.binu.translate

import com.google.android.gms.tasks.Tasks
import com.google.mlkit.common.model.DownloadConditions
import com.google.mlkit.common.model.RemoteModelManager
import com.google.mlkit.nl.translate.TranslateLanguage
import com.google.mlkit.nl.translate.TranslateRemoteModel
import com.google.mlkit.nl.translate.Translation
import com.google.mlkit.nl.translate.Translator
import com.google.mlkit.nl.translate.TranslatorOptions
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * 채팅 번역(한국어 · 영어 · 일본어 · 중국어 · 아랍어) — ML Kit 기기 안 번역. JS 는 `modules/binu-translate/index.ts` 로 부른다.
 *
 * 어느 글을 어느 쪽으로 옮길지는 JS 가 정한다(`src/features/translate`). 여기는 받은 글을 그대로 옮기기만 한다.
 *
 * ⚠️ **기다리는 일은 [worker] 에서 한다 — Expo 모듈 큐에서 `Tasks.await` 하지 않는다** (2026-12-22 오디팅).
 * 평범한 AsyncFunction 은 앱 전체가 함께 쓰는 **스레드 하나**(`expo.modules.AsyncFunctionQueue`)에서 돈다.
 * 메시지 암호화 · 복호화의 키 계산(`BinuIdentity` 의 `computeDh` · `sign`)도 같은 줄이다. 그 줄에서 언어팩 받기를
 * 최대 90초 기다리면, 인터넷이 없을 때 번역 말풍선이 보이는 동안 메시지 보내기 · 받기가 통째로 멈췄다.
 * 그래서 함수는 [Promise] 만 받아 [worker] 에 넘기고 바로 돌아간다 — 모듈 큐는 곧바로 비는다.
 * worker 는 한 줄이다: 언어팩 받기를 겹쳐 돌리지 않고, JS 가 보낸 차례대로 끝낸다.
 */
class BinuTranslateModule : Module() {

    private val worker: ExecutorService = Executors.newSingleThreadExecutor { r ->
        Thread(r, "binu-translate").apply { isDaemon = true }
    }

    /** [work] 를 [worker] 에서 돌리고 결과(또는 오류)를 [promise] 로 돌려준다. */
    private fun offQueue(promise: Promise, work: () -> Any?) {
        worker.execute {
            try {
                promise.resolve(work())
            } catch (e: CodedException) {
                promise.reject(e)
            } catch (e: Exception) {
                promise.reject(TranslateFailedException(e))
            }
        }
    }

    /** 방향(예: en>ko · ja>ko)마다 하나. 만들 때 모델을 메모리에 올리므로 다시 쓴다. */
    private val translators = HashMap<String, Translator>()

    override fun definition() = ModuleDefinition {
        Name("BinuTranslate")

        Function("isSupported") { true }

        /** 이 언어들의 언어팩이 모두 기기에 있는가 — 없으면 JS 가 받을지 먼저 묻는다. */
        AsyncFunction("isReady") { languages: List<String>, promise: Promise ->
            offQueue(promise) {
                val manager = RemoteModelManager.getInstance()
                languages.all { lang ->
                    val model = TranslateRemoteModel.Builder(mlLanguage(lang)).build()
                    Tasks.await(manager.isModelDownloaded(model), 10, TimeUnit.SECONDS)
                }
            }
        }

        /**
         * 언어팩 받기. 이미 있으면 바로 끝난다.
         *
         * ⚠️ 인터넷이 없으면 ML Kit 은 실패하지 않고 연결될 때까지 **기다린다**(에뮬레이터 비행기 모드에서 확인).
         * 앱에는 연결 상태를 아는 수단이 없어서, 90초만 기다리고 오류로 돌려 "인터넷을 확인해 주세요" 를 띄운다.
         * 받기는 Play 서비스가 계속하므로, 나중에 다시 누르면 `isReady` 가 true 라 바로 켜진다.
         */
        AsyncFunction("prepare") { languages: List<String>, promise: Promise ->
            offQueue(promise) {
                val manager = RemoteModelManager.getInstance()
                val conditions = DownloadConditions.Builder().build()
                languages.forEach { lang ->
                    val model = TranslateRemoteModel.Builder(mlLanguage(lang)).build()
                    Tasks.await(manager.download(model, conditions), DOWNLOAD_WAIT_SEC, TimeUnit.SECONDS)
                }
                null
            }
        }

        /**
         * 글마다 옮긴다. 하나가 실패해도 나머지는 돌려준다 — 실패한 자리는 빈 문자열(JS 가 원문을 보여 준다).
         *
         * 고른 언어의 팩은 JS 가 먼저 받아 두지만, 대화에 나오는 다른 언어(보낸 쪽 언어)의 팩은 여기서 처음 필요할 때
         * 받는다(받을지는 처음 켤 때 물은 그 안내가 덮는다). 못 받으면 이 묶음은 원문 그대로다.
         */
        AsyncFunction("translate") { texts: List<String>, source: String, target: String, promise: Promise ->
            offQueue(promise) {
                val translator = translator(source, target)
                val ready = try {
                    Tasks.await(
                        translator.downloadModelIfNeeded(DownloadConditions.Builder().build()),
                        DOWNLOAD_WAIT_SEC,
                        TimeUnit.SECONDS,
                    )
                    true
                } catch (e: Exception) {
                    false
                }
                if (!ready) {
                    texts.map { "" }
                } else {
                    texts.map { text ->
                        try {
                            Tasks.await(translator.translate(text), 30, TimeUnit.SECONDS)
                        } catch (e: Exception) {
                            ""
                        }
                    }
                }
            }
        }

        OnDestroy {
            worker.shutdownNow()
            synchronized(translators) {
                translators.values.forEach { it.close() }
                translators.clear()
            }
        }
    }

    private fun mlLanguage(code: String): String = when (code) {
        "ko" -> TranslateLanguage.KOREAN
        "en" -> TranslateLanguage.ENGLISH
        "ja" -> TranslateLanguage.JAPANESE
        "zh" -> TranslateLanguage.CHINESE
        "ar" -> TranslateLanguage.ARABIC
        else -> throw UnsupportedLanguageException(code)
    }

    private fun translator(source: String, target: String): Translator = synchronized(translators) {
        translators.getOrPut("$source>$target") {
            val options = TranslatorOptions.Builder()
                .setSourceLanguage(mlLanguage(source))
                .setTargetLanguage(mlLanguage(target))
                .build()
            Translation.getClient(options)
        }
    }
}

private const val DOWNLOAD_WAIT_SEC = 90L

private class UnsupportedLanguageException(code: String) :
    CodedException("Unsupported translation language: $code")

private class TranslateFailedException(cause: Throwable) :
    CodedException("Translation failed: ${cause.message}", cause)
