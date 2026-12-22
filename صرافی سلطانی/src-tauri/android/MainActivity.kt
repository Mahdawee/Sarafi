package af.soltani.sarafi

import android.os.Bundle
import android.view.View
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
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
  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)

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
