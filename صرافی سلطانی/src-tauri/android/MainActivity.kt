package af.soltani.sarafi

import android.content.Context
import android.graphics.Color
import android.os.Bundle
import android.print.PrintAttributes
import android.print.PrintManager
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat

/**
 * نسخهٔ اندروید با کل صفحه (edge-to-edge) رسم می‌شود؛ بنابراین نوار وضعیت و
 * نوار ناوبری روی محتوا می‌افتند. این کلاس محتوا را به اندازهٔ همان نوارها و
 * کیبورد پایین می‌آورد تا دکمه‌های بالا و منوی پایین هرگز پوشیده نشوند.
 *
 * فایل تولیدشده توسط `tauri android init` در گردش‌کار با این فایل جایگزین
 * می‌شود؛ چون پوشهٔ gen/android در مخزن نگهداری نمی‌شود.
 */
class MainActivity : TauriActivity() {
  private var webViewRef: WebView? = null
  private var printPending = false

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    webViewRef = webView

    // WebView اندروید پنجرهٔ چاپ مرورگر را باز نمی‌کند؛ این پل، چاپ سیستم
    // اندروید را روی همان صفحهٔ چاپ (print-root) اجرا می‌کند.
    webView.addJavascriptInterface(object {
      @JavascriptInterface
      fun printPage() {
        printPending = true
        runOnUiThread {
          try {
            val manager = getSystemService(Context.PRINT_SERVICE) as PrintManager
            val job = "صرافی سلطانی"
            manager.print(job, webView.createPrintDocumentAdapter(job), PrintAttributes.Builder().build())
          } catch (e: Exception) {
            printPending = false
          }
        }
      }
    }, "AndroidPrint")
  }

  override fun onResume() {
    super.onResume()
    if (printPending) {
      printPending = false
      // پس از بستن پنجرهٔ چاپ، سند موقت چاپ از صفحه حذف می‌شود.
      webViewRef?.evaluateJavascript("window.dispatchEvent(new Event('afterprint'))", null)
    }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)

    // نوار وضعیت شفاف با آیکن‌های تیره روی پس‌زمینهٔ روشن برنامه؛ نوار ناوبری
    // تیره و هم‌رنگ منوی پایین تا آیکن‌های سیستم دیده شوند.
    window.statusBarColor = Color.TRANSPARENT
    window.navigationBarColor = Color.parseColor("#141821")
    WindowCompat.getInsetsController(window, window.decorView).apply {
      isAppearanceLightStatusBars = true
      isAppearanceLightNavigationBars = false
    }

    val content = findViewById<View>(android.R.id.content)
    ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
      val bars = insets.getInsets(
        WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
      )
      val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
      view.setPadding(
        bars.left,
        bars.top,
        bars.right,
        maxOf(bars.bottom, ime.bottom)
      )
      insets
    }
  }
}
