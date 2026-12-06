package com.yadbin.teacher

import com.yadbin.teacher.domain.models.*
import kotlinx.serialization.json.Json
import org.junit.Assert.*
import org.junit.Test

/** v1.5 contract: payloads captured from the REAL Worker (worker/src/routes/assessment-delivery.ts). */
class DeliveryModelsTest {
    private val json = Json { ignoreUnknownKeys = true; explicitNulls = false; coerceInputValues = true }

    @Test fun settings_response_parses() {
        val s = json.decodeFromString(AssessmentSettingsResponse.serializer(), SETTINGS).settings
        assertEquals(20, s.timeLimitMinutes)
        assertNull(s.opensAt)
        assertNotNull(s.closesAt)
        assertTrue(s.shuffleOptions); assertFalse(s.shuffleQuestions); assertFalse(s.forwardOnly)
    }

    @Test fun class_link_response_parses() {
        val l = json.decodeFromString(ClassLinkResponse.serializer(), LINK).link
        assertTrue(l.url.contains("/join/"))
        assertEquals(16, l.token.length)
        assertEquals("ششم الف", l.className)
        assertTrue(l.active)
    }

    @Test fun live_roster_parses_even_with_nulls_for_students_who_have_not_started() {
        val r = json.decodeFromString(LiveRoster.serializer(), LIVE)
        assertEquals(2, r.summary.total)
        assertEquals(1, r.summary.joined)
        assertEquals(1, r.summary.pending)
        val p = r.participants.first { it.state == "joined" }
        assertTrue(p.claimed); assertNull(p.percent); assertEquals(0, p.focusLosses); assertFalse(p.flagged)
    }

    @Test fun assessment_info_carries_the_settings_and_old_payloads_still_parse() {
        val a = json.decodeFromString(AssessmentInfo.serializer(), ASSESSMENT)
        assertEquals(20, a.settings.timeLimitMinutes)
        val old = json.decodeFromString(AssessmentInfo.serializer(), """{"id":"x","title":"t"}""")
        assertNull(old.settings.timeLimitMinutes); assertFalse(old.settings.forwardOnly) // a server without v1.5 keeps working
    }

    @Test fun summary_text_and_close_time() {
        assertEquals(listOf("بدون محدودیت زمان"), com.yadbin.teacher.ui.assessments.settingsSummary(AssessmentSettings()))
        val t = com.yadbin.teacher.ui.assessments.settingsSummary(AssessmentSettings(timeLimitMinutes = 15, forwardOnly = true))
        assertTrue(t.any { it.contains("۱۵") }); assertTrue(t.any { it.contains("رو به جلو") })
        assertEquals("1970-01-01T00:05:00Z", com.yadbin.teacher.ui.assessments.isoInMinutes(5, now = 0L))
    }

    private companion object {
        const val SETTINGS = """{"settings": {"timeLimitMinutes": 20, "opensAt": null, "closesAt": "2026-12-06T10:02:36.699Z", "shuffleQuestions": false, "shuffleOptions": true, "forwardOnly": false}}"""
        const val LINK = """{"link": {"classId": "abc65460-8e58-43c0-98c2-6dc1a5946006", "className": "ششم الف", "token": "FC5LN2BGAZVFNW2D", "url": "https://play.example/join/FC5LN2BGAZVFNW2D", "active": true, "createdAt": "2026-12-06T09:02:36.723Z"}, "settings": {"timeLimitMinutes": 20, "opensAt": null, "closesAt": "2026-12-06T10:02:36.699Z", "shuffleQuestions": false, "shuffleOptions": true, "forwardOnly": false}}"""
        const val LIVE = """{"assessment": {"id": "3604bf8d-228e-4960-af84-7be88cb89d72", "title": "علوم", "status": "published", "settings": {"timeLimitMinutes": 20, "opensAt": null, "closesAt": "2026-12-06T10:02:36.699Z", "shuffleQuestions": false, "shuffleOptions": true, "forwardOnly": false}, "serverNow": "2026-12-06T09:02:36.761Z", "window": "open"}, "summary": {"total": 2, "pending": 1, "joined": 1, "started": 0, "completed": 0, "timedOut": 0}, "participants": [{"studentId": "065052bd-0635-441b-b4fc-54efdbddc2e5", "classId": "abc65460-8e58-43c0-98c2-6dc1a5946006", "name": "علی رضایی", "state": "joined", "stateLabel": "نام را انتخاب کرده", "claimed": true, "startedAt": null, "completedAt": null, "deadlineAt": null, "extraMinutes": 0, "correct": null, "total": null, "unanswered": null, "percent": null, "minutes": null, "focusLosses": 0, "hiddenSeconds": 0, "flagged": false}, {"studentId": "98e42b41-3ae0-465e-8078-cdf6a6801dd6", "classId": "abc65460-8e58-43c0-98c2-6dc1a5946006", "name": "مریم احمدی", "state": "pending", "stateLabel": "هنوز وارد نشده", "claimed": false, "startedAt": null, "completedAt": null, "deadlineAt": null, "extraMinutes": 0, "correct": null, "total": null, "unanswered": null, "percent": null, "minutes": null, "focusLosses": 0, "hiddenSeconds": 0, "flagged": false}], "notice": "این فهرست برای پیگیری تحویل آزمون است؛ رتبه‌بندی یا مقایسهٔ دانش‌آموزان نمایش داده نمی‌شود. تعداد خروج از صفحه فقط یک نشانه است و نمره را تغییر نمی‌دهد."}"""
        const val ASSESSMENT = """{"id": "3604bf8d-228e-4960-af84-7be88cb89d72", "rootId": "3604bf8d-228e-4960-af84-7be88cb89d72", "version": 1, "contentType": "teacher_assessment", "title": "علوم", "description": null, "subject": null, "gradeCode": "g6", "gradeLabel": "ششم ابتدایی", "level": "intermediate", "levelLabel": "متوسط", "suggestedMinutes": null, "status": "published", "statusLabel": "منتشرشده", "questionCount": 1, "assigned": 2, "completed": 0, "sourceId": null, "sourceTitle": null, "settings": {"timeLimitMinutes": 20, "opensAt": null, "closesAt": "2026-12-06T10:02:36.699Z", "shuffleQuestions": false, "shuffleOptions": true, "forwardOnly": false}, "previewedAt": "2026-12-06T09:02:36.669Z", "previewFeedback": "suitable", "teacherApprovedAt": "2026-12-06T09:02:36.669Z", "createdAt": "2026-12-06T09:02:36.602Z", "updatedAt": "2026-12-06T09:02:36.703Z", "publishedAt": "2026-12-06T09:02:36.688Z", "archivedAt": null}"""
    }
}
