package com.binu.widget

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Typeface
import android.os.Build
import kotlin.math.ceil

/**
 * Galmuri 글자를 비트맵으로 그린다.
 *
 * WHY: 런처가 RemoteViews 를 펼칠 때 레이아웃의 `android:fontFamily="@font/…"` 를 무시하고 기본
 * 글꼴로 그린다(에뮬레이터 API 33 · Pixel 런처 실측). 위젯의 픽셀 말풍선은 픽셀 글꼴이 있어야
 * 산다 — 그래서 글자를 직접 그려 ImageView 에 넣는다. 크기는 dp 로 받아 기기 밀도로 바꾸므로
 * 시스템 글자 크기 설정에 따라 커지지 않는다(말풍선이 넘치지 않는다).
 */
internal object PixelText {

    /** 한 덩어리 — 같은 줄 안에서 색 · 굵기를 바꿀 때 ("편지" 주황 + "03" 흰색). */
    data class Span(val text: String, val color: Int, val bold: Boolean = false)

    private var regular: Typeface? = null
    private var bold: Typeface? = null

    private fun typeface(context: Context, isBold: Boolean): Typeface {
        val cached = if (isBold) bold else regular
        if (cached != null) return cached
        val loaded = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                context.resources.getFont(if (isBold) R.font.widget_galmuri11_bold else R.font.widget_galmuri11_regular)
            } catch (_: Exception) {
                null
            }
        } else {
            null
        } ?: if (isBold) Typeface.DEFAULT_BOLD else Typeface.DEFAULT
        if (isBold) bold = loaded else regular = loaded
        return loaded
    }

    private fun paint(context: Context, span: Span, sizePx: Float) = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        typeface = typeface(context, span.bold)
        textSize = sizePx
        color = span.color
    }

    /**
     * 한 줄을 그린다. `sizesDp` 를 큰 것부터 시도해 `maxWidthPx` 안에 들어가는 첫 크기를 쓴다.
     * 가장 작은 크기로도 넘치면 뒤를 "…" 로 줄인다. 빈 줄이면 null.
     */
    fun render(
        context: Context,
        spans: List<Span>,
        sizesDp: List<Int>,
        maxWidthPx: Int,
    ): Bitmap? {
        if (spans.all { it.text.isEmpty() }) return null
        val density = context.resources.displayMetrics.density
        var sizePx = sizesDp.last() * density
        var line = spans
        for (dp in sizesDp) {
            val px = dp * density
            if (width(context, spans, px) <= maxWidthPx) {
                sizePx = px
                break
            }
        }
        if (width(context, line, sizePx) > maxWidthPx) line = ellipsize(context, spans, sizePx, maxWidthPx)

        val metrics = paint(context, line.first(), sizePx).fontMetrics
        val w = ceil(width(context, line, sizePx)).toInt().coerceAtLeast(1)
        val h = ceil(metrics.descent - metrics.ascent).toInt().coerceAtLeast(1)
        val bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        bitmap.density = context.resources.displayMetrics.densityDpi
        val canvas = Canvas(bitmap)
        var x = 0f
        for (span in line) {
            val p = paint(context, span, sizePx)
            canvas.drawText(span.text, x, -metrics.ascent, p)
            x += p.measureText(span.text)
        }
        return bitmap
    }

    private fun width(context: Context, spans: List<Span>, sizePx: Float): Float =
        spans.sumOf { paint(context, it, sizePx).measureText(it.text).toDouble() }.toFloat()

    /** 마지막 덩어리부터 글자를 덜어 내며 "…" 를 붙인다. */
    private fun ellipsize(context: Context, spans: List<Span>, sizePx: Float, maxWidthPx: Int): List<Span> {
        val kept = spans.toMutableList()
        while (kept.isNotEmpty()) {
            val last = kept.last()
            val shorter = last.text.dropLast(1).trimEnd()
            if (shorter.isEmpty()) {
                kept.removeAt(kept.lastIndex)
                continue
            }
            kept[kept.lastIndex] = last.copy(text = shorter)
            val candidate = kept.dropLast(1) + last.copy(text = "$shorter…")
            if (width(context, candidate, sizePx) <= maxWidthPx) return candidate
        }
        return listOf(spans.first().copy(text = "…"))
    }
}
