@file:OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)

package com.yadbin.teacher.ui.assessments

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import com.yadbin.teacher.core.network.ApiException
import com.yadbin.teacher.core.network.NetworkException
import com.yadbin.teacher.core.utils.fa
import com.yadbin.teacher.data.repository.Repository
import com.yadbin.teacher.domain.models.*
import com.yadbin.teacher.ui.activities.QrView
import com.yadbin.teacher.ui.common.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

/** v1.5 – everything about HOW an exam is delivered: time limit / closing time / anti-cheat, ONE link for a whole class, and the live follow-up. */

/** ISO-8601 UTC «now + minutes» (the server compares with its own clock; the phone's clock only picks the moment). */
internal fun isoInMinutes(minutes: Int, now: Long = System.currentTimeMillis()): String =
    SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.US).apply { timeZone = TimeZone.getTimeZone("UTC") }.format(Date(now + minutes * 60_000L))

internal fun settingsSummary(s: AssessmentSettings): List<String> = listOfNotNull(
    s.timeLimitMinutes?.let { "زمان آزمون: ${it.fa()} دقیقه" } ?: "بدون محدودیت زمان",
    if (s.closesAt != null) "زمان پایان تعیین شده" else null,
    if (s.shuffleQuestions) "ترتیب سؤال‌ها برای هر دانش‌آموز متفاوت" else null,
    if (s.shuffleOptions) "ترتیب گزینه‌ها متفاوت" else null,
    if (s.forwardOnly) "فقط رو به جلو (بدون برگشت)" else null,
)

class DeliveryViewModel(private val repo: Repository, private val id: String, initial: AssessmentSettings) : ViewModel() {
    private val _settings = MutableStateFlow(initial)
    val settings: StateFlow<AssessmentSettings> = _settings.asStateFlow()
    private val _link = MutableStateFlow<ClassLinkInfo?>(null)
    val link: StateFlow<ClassLinkInfo?> = _link.asStateFlow()
    private val _live = MutableStateFlow<LiveRoster?>(null)
    val live: StateFlow<LiveRoster?> = _live.asStateFlow()
    private val _busy = MutableStateFlow(false)
    val busy: StateFlow<Boolean> = _busy.asStateFlow()
    private val _message = MutableStateFlow<String?>(null)
    val message: StateFlow<String?> = _message.asStateFlow()
    private var liveClassId: String? = null

    fun clearMessage() { _message.value = null }
    fun closeLink() { _link.value = null }
    fun closeLive() { _live.value = null }

    private fun run(block: suspend () -> Unit) {
        viewModelScope.launch {
            _busy.value = true
            try { block() } catch (e: ApiException) { _message.value = errorText(e) } catch (e: NetworkException) { _message.value = errorText(e) }
            finally { _busy.value = false }
        }
    }
    fun save(s: AssessmentSettings) = run { _settings.value = repo.updateAssessmentSettings(id, s).settings; _message.value = "تنظیمات آزمون ذخیره شد." }
    /** «Close now»: new students can no longer start, and running attempts end at once. */
    fun closeNow() = run { _settings.value = repo.updateAssessmentSettings(id, _settings.value.copy(closesAt = isoInMinutes(0))).settings; _message.value = "آزمون بسته شد." }
    fun reopen() = run { _settings.value = repo.updateAssessmentSettings(id, _settings.value.copy(closesAt = null)).settings; _message.value = "محدودیت زمان پایان برداشته شد." }
    fun makeLink(classId: String) = run { _link.value = repo.createClassLink(id, classId).link }
    fun loadLive(classId: String?) = run { liveClassId = classId; _live.value = repo.liveRoster(id, classId) }
    fun refreshLive() = run { _live.value = repo.liveRoster(id, liveClassId) }
    fun extend(studentId: String, minutes: Int) = run { repo.extendStudent(id, studentId, minutes); _message.value = "${minutes.fa()} دقیقه به این دانش‌آموز اضافه شد."; _live.value = repo.liveRoster(id, liveClassId) }
    fun release(studentId: String) = run { repo.releaseStudentName(id, studentId); _message.value = "نام آزاد شد؛ دانش‌آموز می‌تواند دوباره انتخاب شود."; _live.value = repo.liveRoster(id, liveClassId) }
    fun reset(studentId: String) = run { repo.resetStudentAttempt(id, studentId); _message.value = "آزمون این دانش‌آموز از نو آغاز می‌شود."; _live.value = repo.liveRoster(id, liveClassId) }
}

@Composable
fun DeliveryCard(assessmentId: String, initial: AssessmentSettings, published: Boolean, classes: List<ClassSummary>, onNeedClasses: () -> Unit, onHelp: (String) -> Unit = {}) {
    val c = LocalContainer.current
    val ctx = LocalContext.current
    val vm: DeliveryViewModel = viewModel(key = "delivery-$assessmentId", factory = VmFactory { DeliveryViewModel(c.repository, assessmentId, initial) })
    val settings by vm.settings.collectAsStateWithLifecycle()
    val link by vm.link.collectAsStateWithLifecycle()
    val live by vm.live.collectAsStateWithLifecycle()
    val busy by vm.busy.collectAsStateWithLifecycle()
    val message by vm.message.collectAsStateWithLifecycle()
    var showSettings by remember { mutableStateOf(false) }
    var pickClass by remember { mutableStateOf<String?>(null) } // "link" | "live"

    LaunchedEffect(message) { message?.let { android.widget.Toast.makeText(ctx, it, android.widget.Toast.LENGTH_SHORT).show(); vm.clearMessage() } }

    Card(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("زمان و جلوگیری از تقلب", Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
                TextButton(onClick = { onHelp(com.yadbin.teacher.ui.help.HelpTopics.TIMED) }) { Text("آموزش") }
            }
            settingsSummary(settings).forEach { Text("• $it", style = MaterialTheme.typography.bodyMedium) }
            Text("زمان را سرور کنترل می‌کند؛ ساعت گوشی دانش‌آموز تأثیری ندارد. پاسخ‌ها هنگام آزمون روی سرور ذخیره می‌شود، پس اگر زمان تمام شود یا گوشی خاموش شود، همان پاسخ‌های ثبت‌شده تصحیح می‌شود.", style = MaterialTheme.typography.labelSmall)
            OutlinedButton(onClick = { showSettings = true }, enabled = !busy, modifier = Modifier.fillMaxWidth()) { Text("تنظیم زمان و ترتیب سؤال‌ها") }
            if (published) {
                HorizontalDivider()
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("یک لینک برای کل کلاس", Modifier.weight(1f), style = MaterialTheme.typography.titleSmall)
                    TextButton(onClick = { onHelp(com.yadbin.teacher.ui.help.HelpTopics.CLASS_LINK) }) { Text("آموزش") }
                }
                Text("لینک را یک بار در گروه کلاس بفرستید؛ هر دانش‌آموز اسم خودش را از فهرست انتخاب می‌کند و آزمون را انجام می‌دهد. نتیجه همین‌جا ثبت می‌شود. هر اسم را فقط یک گوشی می‌تواند انتخاب کند.", style = MaterialTheme.typography.bodySmall)
                Button(onClick = { onNeedClasses(); pickClass = "link" }, enabled = !busy, modifier = Modifier.fillMaxWidth()) { Text("ساخت لینک گروهی کلاس") }
                OutlinedButton(onClick = { onNeedClasses(); pickClass = "live" }, enabled = !busy, modifier = Modifier.fillMaxWidth()) { Text("وضعیت زندهٔ دانش‌آموزان") }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(onClick = vm::closeNow, enabled = !busy, modifier = Modifier.weight(1f)) { Text("بستن آزمون همین حالا") }
                    if (settings.closesAt != null) TextButton(onClick = vm::reopen, enabled = !busy) { Text("باز کردن دوباره") }
                }
            }
        }
    }

    if (showSettings) SettingsDialog(settings, onDismiss = { showSettings = false }) { s -> showSettings = false; vm.save(s) }

    pickClass?.let { mode ->
        AlertDialog(
            onDismissRequest = { pickClass = null },
            title = { Text("کدام کلاس؟") },
            text = {
                if (classes.isEmpty()) Text("کلاسی پیدا نشد.")
                else Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    classes.forEach { cl -> OutlinedButton(onClick = { pickClass = null; if (mode == "link") vm.makeLink(cl.id) else vm.loadLive(cl.id) }, modifier = Modifier.fillMaxWidth()) { Text("${cl.name} (${cl.studentCount.fa()} نفر)") } }
                }
            },
            confirmButton = {}, dismissButton = { TextButton(onClick = { pickClass = null }) { Text("بستن") } },
        )
    }

    link?.let { l ->
        AlertDialog(
            onDismissRequest = vm::closeLink,
            title = { Text("لینک کلاس ${l.className ?: ""}") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(l.url, style = MaterialTheme.typography.bodySmall)
                    QrView(l.url, Modifier.size(200.dp))
                    Text("این لینک را در گروه کلاس بفرستید. دانش‌آموزی که اسمش را نمی‌بیند یا اسمش را کس دیگری زده، به شما می‌گوید و از «وضعیت زنده» می‌توانید نام را آزاد کنید.", style = MaterialTheme.typography.labelSmall)
                }
            },
            confirmButton = { TextButton(onClick = { shareLink(ctx, l.url) }) { Text("ارسال") } },
            dismissButton = { Row { TextButton(onClick = { copyText(ctx, l.url) }) { Text("کپی لینک") }; TextButton(onClick = vm::closeLink) { Text("بستن") } } },
        )
    }

    live?.let { r -> LiveDialog(r, onClose = vm::closeLive, onRefresh = vm::refreshLive, onExtend = vm::extend, onRelease = vm::release, onReset = vm::reset) }
}

@Composable
private fun SettingsDialog(initial: AssessmentSettings, onDismiss: () -> Unit, onSave: (AssessmentSettings) -> Unit) {
    var minutes by remember { mutableStateOf(initial.timeLimitMinutes?.toString() ?: "") }
    var closeIn by remember { mutableStateOf("") }
    var shuffleQ by remember { mutableStateOf(initial.shuffleQuestions) }
    var shuffleO by remember { mutableStateOf(initial.shuffleOptions) }
    var forward by remember { mutableStateOf(initial.forwardOnly) }
    val digits = { s: String -> s.filter { it.isDigit() }.take(3) }
    val limit = minutes.toIntOrNull()
    val bad = (minutes.isNotBlank() && (limit == null || limit < 1 || limit > 240)) || (closeIn.isNotBlank() && (closeIn.toIntOrNull() ?: 0) < 1)
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("تنظیم زمان و ضدتقلب") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(minutes, { minutes = digits(it) }, label = { Text("زمان آزمون (دقیقه) — خالی = بدون محدودیت") }, singleLine = true, isError = minutes.isNotBlank() && (limit == null || limit !in 1..240), supportingText = { Text("از لحظه‌ای که دانش‌آموز آزمون را باز می‌کند؛ حداکثر ۲۴۰ دقیقه") })
                OutlinedTextField(closeIn, { closeIn = digits(it) }, label = { Text("بسته شدن آزمون تا … دقیقهٔ دیگر") }, singleLine = true, supportingText = { Text(if (initial.closesAt != null && closeIn.isBlank()) "زمان پایان فعلی حفظ می‌شود" else "پس از آن کسی نمی‌تواند شروع کند یا ادامه دهد") })
                SwitchRow("ترتیب سؤال‌ها برای هر دانش‌آموز متفاوت", shuffleQ) { shuffleQ = it }
                SwitchRow("ترتیب گزینه‌ها متفاوت (الف، ب، ج، د)", shuffleO) { shuffleO = it }
                SwitchRow("فقط رو به جلو؛ برگشت به سؤال قبل ممکن نباشد", forward) { forward = it }
                Text("هر دانش‌آموز فقط یک بار آزمون می‌دهد و نتیجه‌اش را نمی‌بیند؛ پس نمی‌تواند گزینه‌ها را امتحان کند. اگر از صفحه خارج شود، تعداد دفعات برای شما ثبت می‌شود (فقط یک نشانه است و نمره را تغییر نمی‌دهد).", style = MaterialTheme.typography.labelSmall)
            }
        },
        confirmButton = {
            TextButton(enabled = !bad, onClick = {
                val closes = closeIn.toIntOrNull()?.let { isoInMinutes(it) } ?: initial.closesAt
                onSave(initial.copy(timeLimitMinutes = limit, closesAt = closes, shuffleQuestions = shuffleQ, shuffleOptions = shuffleO, forwardOnly = forward))
            }) { Text("ذخیره") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("انصراف") } },
    )
}

@Composable
private fun SwitchRow(label: String, checked: Boolean, onChange: (Boolean) -> Unit) {
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(label, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
        Switch(checked, onChange)
    }
}

@Composable
private fun LiveDialog(r: LiveRoster, onClose: () -> Unit, onRefresh: () -> Unit, onExtend: (String, Int) -> Unit, onRelease: (String) -> Unit, onReset: (String) -> Unit) {
    var menuFor by remember { mutableStateOf<String?>(null) }
    // Live follow-up: refresh by itself every 10 s while the dialog is open (no need to press the button).
    LaunchedEffect(Unit) { while (true) { kotlinx.coroutines.delay(10_000); onRefresh() } }
    var confirmReset by remember { mutableStateOf<LiveParticipant?>(null) }
    AlertDialog(
        onDismissRequest = onClose,
        title = { Text("وضعیت زنده") },
        text = {
            LazyColumnSafe {
                val s = r.summary
                Text("کل ${s.total.fa()} • تحویل ${s.completed.fa()} • در حال انجام ${s.started.fa()} • نام انتخاب‌شده ${s.joined.fa()} • وارد نشده ${s.pending.fa()}", style = MaterialTheme.typography.labelMedium)
                r.participants.forEach { p ->
                    Card(Modifier.fillMaxWidth()) {
                        Column(Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                Text(p.name, Modifier.weight(1f), style = MaterialTheme.typography.titleSmall)
                                Text(p.stateLabel, style = MaterialTheme.typography.labelMedium)
                            }
                            val detail = listOfNotNull(
                                p.percent?.let { "نمره ${Math.round(it).toInt().fa()}٪ (${p.correct?.fa()} از ${p.total?.fa()})" },
                                p.minutes?.let { "${it.fa()} دقیقه" },
                                if (p.extraMinutes > 0) "+${p.extraMinutes.fa()} دقیقه مهلت" else null,
                                if (p.focusLosses > 0) "خروج از صفحه: ${p.focusLosses.fa()} بار${if (p.flagged) " ⚠" else ""}" else null,
                            )
                            if (detail.isNotEmpty()) Text(detail.joinToString(" • "), style = MaterialTheme.typography.bodySmall)
                            Box {
                                TextButton(onClick = { menuFor = p.studentId }) { Text("اقدام") }
                                DropdownMenu(expanded = menuFor == p.studentId, onDismissRequest = { menuFor = null }) {
                                    if (p.state == "started" || p.state == "joined") DropdownMenuItem(text = { Text("۵ دقیقه وقت اضافه") }, onClick = { menuFor = null; onExtend(p.studentId, 5) })
                                    if (p.state == "started" || p.state == "joined") DropdownMenuItem(text = { Text("۱۰ دقیقه وقت اضافه") }, onClick = { menuFor = null; onExtend(p.studentId, 10) })
                                    if (p.state == "joined") DropdownMenuItem(text = { Text("آزاد کردن نام (اشتباه انتخاب شده)") }, onClick = { menuFor = null; onRelease(p.studentId) })
                                    if (p.state != "pending") DropdownMenuItem(text = { Text("شروع دوباره (حذف نتیجه)") }, onClick = { menuFor = null; confirmReset = p })
                                }
                            }
                        }
                    }
                }
                if (r.notice.isNotBlank()) Text(r.notice, style = MaterialTheme.typography.labelSmall)
            }
        },
        confirmButton = { TextButton(onClick = onRefresh) { Text("به‌روزرسانی") } },
        dismissButton = { TextButton(onClick = onClose) { Text("بستن") } },
    )
    confirmReset?.let { p -> ConfirmDialog("شروع دوباره", "پاسخ‌ها و نتیجهٔ «${p.name}» پاک می‌شود و او می‌تواند دوباره آزمون بدهد. ادامه می‌دهید؟", "پاک و شروع دوباره", { confirmReset = null; onReset(p.studentId) }, { confirmReset = null }) }
}

/** A scrollable column that is safe inside an AlertDialog (a LazyColumn there needs a bounded height). */
@Composable
private fun LazyColumnSafe(content: @Composable ColumnScope.() -> Unit) {
    Column(Modifier.heightIn(max = 420.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(6.dp), content = content)
}

private fun copyText(ctx: Context, url: String) {
    val cm = ctx.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
    cm.setPrimaryClip(ClipData.newPlainText("لینک آزمون کلاس", url))
    android.widget.Toast.makeText(ctx, "لینک کپی شد.", android.widget.Toast.LENGTH_SHORT).show()
}
private fun shareLink(ctx: Context, url: String) {
    val send = Intent(Intent.ACTION_SEND).apply { type = "text/plain"; putExtra(Intent.EXTRA_TEXT, "لطفاً اسم خودتان را پیدا کنید و آزمون را انجام دهید:\n$url") }
    ctx.startActivity(Intent.createChooser(send, "ارسال لینک").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
}
