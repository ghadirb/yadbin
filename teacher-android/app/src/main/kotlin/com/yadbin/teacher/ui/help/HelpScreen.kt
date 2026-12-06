package com.yadbin.teacher.ui.help

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.yadbin.teacher.ui.common.YadbinTopBar

/** In-app guide for teachers. Plain text only: no network, works offline, nothing to keep in sync with the server. */
data class HelpTopic(val id: String, val title: String, val steps: List<String>)

object HelpTopics {
    const val QUICK_START = "quick_start"
    const val ASSESSMENTS = "assessments"
    const val CLASS_LINK = "class_link"
    const val TIMED = "timed"
    const val LIVE = "live"

    val all: List<HelpTopic> = listOf(
        HelpTopic(QUICK_START, "شروع سریع", listOf(
            "۱. از صفحهٔ اصلی «کلاس جدید» را بزنید و نام و پایهٔ کلاس را وارد کنید.",
            "۲. داخل کلاس، دانش‌آموزان را اضافه کنید (می‌توانید فهرست نام‌ها را یک‌جا بچسبانید؛ هر نام در یک خط).",
            "۳. یک فعالیت جدید بسازید یا از هوش مصنوعی کمک بگیرید، و لینک آن را برای دانش‌آموز بفرستید.",
            "۴. دانش‌آموز لینک را در مرورگر گوشی باز می‌کند؛ نیازی به نصب برنامه یا ثبت‌نام ندارد.",
            "۵. نتیجه‌ها و پیشرفت هر دانش‌آموز را در صفحهٔ کلاس و «نمای کلی» ببینید.",
        )),
        HelpTopic(ASSESSMENTS, "آزمون و تکلیف: ساخت و انتشار", listOf(
            "۱. از «آزمون‌های من» یک آزمون جدید بسازید و سؤال‌ها را اضافه کنید (چندگزینه‌ای، درست/نادرست، جای‌خالی). می‌توانید از کتاب یا منبع هم سؤال بسازید.",
            "۲. «پیش‌نمایش» را خودتان انجام دهید تا ببینید دانش‌آموز چه می‌بیند، سپس بازخورد پیش‌نمایش را ثبت کنید.",
            "۳. «انتشار» را بزنید. بعد از انتشار، محتوای سؤال‌ها تغییر نمی‌کند؛ برای اصلاح، نسخهٔ جدید بسازید.",
            "۴. آزمون را برای دانش‌آموزان بفرستید: یا لینک شخصی هر دانش‌آموز، یا یک لینک برای کل کلاس (بخش بعد).",
            "دانش‌آموز نمره و درست/غلط بودن پاسخ‌ها را نمی‌بیند؛ نتیجه فقط برای شماست.",
        )),
        HelpTopic(CLASS_LINK, "یک لینک برای کل کلاس", listOf(
            "۱. آزمون منتشرشده را باز کنید و «ساخت لینک گروهی کلاس» را بزنید، سپس کلاس را انتخاب کنید.",
            "۲. لینک را کپی یا با «ارسال» در گروه کلاس بفرستید (QR هم نمایش داده می‌شود).",
            "۳. دانش‌آموز لینک را باز می‌کند، اسم خودش را از فهرست پیدا می‌کند، تأیید می‌زند و آزمون شروع می‌شود.",
            "۴. هر اسم را فقط یک گوشی می‌تواند انتخاب کند. اگر کسی اسم اشتباه را زد، در «وضعیت زنده» گزینهٔ «آزاد کردن نام» را بزنید.",
            "لینک را فقط در گروه همان کلاس بفرستید؛ هر کس لینک را داشته باشد نام‌های کلاس را می‌بیند. لینک شخصی هر دانش‌آموز هم مثل قبل کار می‌کند.",
        )),
        HelpTopic(TIMED, "زمان‌دار کردن و جلوگیری از تقلب", listOf(
            "در آزمون «تنظیم زمان و ترتیب سؤال‌ها» را بزنید:",
            "• زمان آزمون: چند دقیقه از لحظهٔ باز شدن توسط دانش‌آموز. زمان را سرور کنترل می‌کند و تغییر ساعت گوشی اثری ندارد.",
            "• بسته شدن آزمون تا … دقیقهٔ دیگر: بعد از آن کسی نمی‌تواند شروع کند. «بستن آزمون همین حالا» هم هست.",
            "• ترتیب متفاوت سؤال‌ها و گزینه‌ها: هر دانش‌آموز ترتیب خودش را می‌بیند و کپی کردن از هم‌کلاسی سخت می‌شود.",
            "• فقط رو به جلو: برگشت به سؤال قبل ممکن نیست.",
            "پاسخ‌ها حین آزمون روی سرور ذخیره می‌شود. اگر زمان تمام شود یا گوشی خاموش شود، همان پاسخ‌های ثبت‌شده تصحیح می‌شود.",
            "هر دانش‌آموز فقط یک بار آزمون می‌دهد و نتیجه را نمی‌بیند، پس نمی‌تواند گزینه‌ها را امتحان کند. تعداد دفعات خروج از صفحه برای شما ثبت می‌شود؛ این فقط یک نشانه است و نمره را تغییر نمی‌دهد.",
        )),
        HelpTopic(LIVE, "وضعیت زندهٔ کلاس", listOf(
            "«وضعیت زندهٔ دانش‌آموزان» را بزنید و کلاس را انتخاب کنید. فهرست هر ۱۰ ثانیه خودش تازه می‌شود.",
            "وضعیت هر دانش‌آموز: هنوز وارد نشده، نام را انتخاب کرده، در حال انجام، تحویل داده، یا زمان تمام شد.",
            "با «اقدام» می‌توانید: وقت اضافه بدهید، نام اشتباه را آزاد کنید، یا آزمون یک دانش‌آموز را پاک کنید تا دوباره بدهد.",
            "فهرست الفبایی است و رتبه‌بندی ندارد.",
        )),
        HelpTopic("reports", "گزارش‌ها و پیشرفت دانش‌آموز", listOf(
            "در «نمای کلی» وضعیت همهٔ کلاس‌ها، و در صفحهٔ هر دانش‌آموز نتیجهٔ فعالیت‌ها و آزمون‌ها و روند پیشرفت او را می‌بینید.",
            "برای گزارش یک آزمون، آن را باز کنید: میانگین، تعداد شرکت‌کنندگان و سؤال‌هایی که بیشتر اشتباه شده‌اند نمایش داده می‌شود.",
        )),
        HelpTopic("plans", "پلن رایگان و اشتراک", listOf(
            "هر حساب جدید ۷ روز همهٔ امکانات را بدون محدودیت دارد.",
            "بعد از آن در پلن رایگان: ۱ کلاس، حداکثر ۱۰ دانش‌آموز، ۳ آزمون و چند بار استفاده از هوش مصنوعی در ماه. چیزی پاک نمی‌شود؛ فقط ساختن موارد بیشتر نیاز به اشتراک دارد.",
            "از «اشتراک من» می‌توانید پلن‌ها را ببینید و ارتقا دهید. لینک گروهی در پلن رایگان هم کار می‌کند.",
        )),
        HelpTopic("troubleshooting", "مشکلات رایج", listOf(
            "• دانش‌آموز می‌گوید «این نام قبلاً انتخاب شده»: از «وضعیت زنده» نام را آزاد کنید یا اگر آزمون را شروع کرده، «شروع دوباره» بزنید.",
            "• دانش‌آموز اسمش را در فهرست نمی‌بیند: او را به کلاس اضافه کنید؛ بلافاصله در فهرست می‌آید.",
            "• اینترنت دانش‌آموز قطع شد: پاسخ‌ها روی گوشی و سرور ذخیره می‌شود و با وصل شدن ادامه پیدا می‌کند.",
            "• به دانش‌آموزی وقت بیشتر لازم است: در «وضعیت زنده» وقت اضافه بدهید.",
            "• مشکل دیگر یا پیشنهاد: از «حساب، پشتیبانی و حریم خصوصی» به پشتیبانی پیام بدهید.",
        )),
    )
}

@Composable
fun HelpScreen(initialTopic: String? = null, onBack: () -> Unit) {
    var open by rememberSaveable { mutableStateOf(initialTopic ?: HelpTopics.QUICK_START) }
    Scaffold(topBar = { YadbinTopBar("راهنمای برنامه", onBack) }) { pad ->
        Column(Modifier.padding(pad).fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text("روی هر عنوان بزنید تا آموزش آن باز شود.", style = MaterialTheme.typography.bodyMedium)
            HelpTopics.all.forEach { t ->
                val expanded = open == t.id
                Card(Modifier.fillMaxWidth().clickable { open = if (expanded) "" else t.id }) {
                    Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text((if (expanded) "▾ " else "◂ ") + t.title, style = MaterialTheme.typography.titleMedium)
                        if (expanded) t.steps.forEach { Text(it, style = MaterialTheme.typography.bodyMedium) }
                    }
                }
            }
        }
    }
}
