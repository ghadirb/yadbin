package com.yadbin.teacher.domain.models

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement

/** Teacher Assessments (آزمون‌های معلم) – mirrors worker/src/routes/assessments.ts. Kept apart from cognitive Activity models on purpose. */
@Serializable data class AssessmentInfo(
    val id: String,
    val rootId: String = "",
    val version: Int = 1,
    val title: String = "",
    val description: String? = null,
    val subject: String? = null,
    val gradeCode: String? = null,
    val gradeLabel: String? = null,
    val level: String? = null,
    val levelLabel: String? = null,
    val suggestedMinutes: Int? = null,
    val status: String = "draft",
    val statusLabel: String = "",
    val questionCount: Int = 0,
    val assigned: Int = 0,
    val completed: Int = 0,
    val previewFeedback: String? = null,
    val publishedAt: String? = null,
    val updatedAt: String = "",
    /** Only for assessments made from a teacher's book/source. [sourceTitle] is a snapshot, so it survives deleting the source. */
    val sourceId: String? = null,
    val sourceTitle: String? = null,
    /** v1.5 delivery settings (time limit, window, anti-cheat). Editable even after publishing. */
    val settings: AssessmentSettings = AssessmentSettings(),
)

@Serializable data class AssessmentList(val assessments: List<AssessmentInfo> = emptyList(), val filter: String = "all")

/** Teacher view of one question (includes the key). [correct] is a number (multiple choice), a boolean (true/false); fill-blank uses [answers]. */
@Serializable data class AssessmentQuestion(
    val id: String,
    val position: Int = 0,
    val type: String,
    val typeLabel: String = "",
    val text: String = "",
    val options: List<String>? = null,
    val explanation: String? = null,
    val correct: JsonElement? = null,
    val answers: List<String>? = null,
    /** Readable «منبع سؤال» (e.g. «فصل اول، درس ۲، صفحه ۱۴») built by the server; null for hand-written questions. Never sent to students. */
    val sourceReference: String? = null,
    val sourcePage: Int? = null,
)

@Serializable data class AssessmentVersion(val id: String, val version: Int = 1, val status: String = "draft")
@Serializable data class AssessmentLink(val studentId: String = "", val classId: String? = null, val name: String = "", val url: String = "", val status: String = "pending")

@Serializable data class AssessmentDetail(
    val assessment: AssessmentInfo,
    val questions: List<AssessmentQuestion> = emptyList(),
    val problems: List<String> = emptyList(),
    val versions: List<AssessmentVersion> = emptyList(),
    val students: List<AssessmentLink> = emptyList(),
    val editable: Boolean = true,
    val canCreateNewVersion: Boolean = false,
    /** Present only on publish / assign. */
    val links: List<AssessmentLink> = emptyList(),
)

@Serializable data class AssessmentPreviewStarted(val token: String = "", val url: String)

@Serializable data class AssessmentQuestionStat(
    val questionId: String, val position: Int = 0, val typeLabel: String = "", val text: String = "",
    val correct: Int = 0, val incorrect: Int = 0, val unanswered: Int = 0, val percentCorrect: Double? = null, val sourceReference: String? = null,
)

/** Test analysis only: no names, no ranking. */
@Serializable data class AssessmentReport(
    val assessment: AssessmentInfo,
    val participants: Int = 0, val assigned: Int = 0, val notFinished: Int = 0, val sufficientData: Boolean = false,
    val averagePercent: Double? = null, val highestPercent: Double? = null, val lowestPercent: Double? = null, val averageMinutes: Double? = null,
    val questions: List<AssessmentQuestionStat> = emptyList(),
    val notice: String = "",
    val sourceTitle: String? = null,
)

@Serializable data class StudentAssessmentRow(
    val assessmentId: String, val title: String = "", val subject: String? = null, val version: Int = 1,
    val status: String = "pending", val statusLabel: String = "", val date: String? = null,
    val questionCount: Int? = null, val correct: Int? = null, val percent: Double? = null, val minutes: Int? = null,
)
@Serializable data class StudentAssessments(val assessments: List<StudentAssessmentRow> = emptyList(), val title: String = "آزمون‌های معلم", val notice: String = "")

/** What the teacher typed in the question editor (before it is sent). */
data class QuestionDraft(
    val type: String,
    val text: String = "",
    val options: List<String> = listOf("", "", "", ""),
    val correctIndex: Int? = null,
    val correctBool: Boolean? = null,
    val answers: List<String> = listOf(""),
    val explanation: String = "",
)

/** v1.5 – time control + anti-cheat. Mirrors worker/src/routes/assessment-delivery.ts. */
@Serializable data class AssessmentSettings(
    val timeLimitMinutes: Int? = null, val opensAt: String? = null, val closesAt: String? = null,
    val shuffleQuestions: Boolean = false, val shuffleOptions: Boolean = false, val forwardOnly: Boolean = false,
)
@Serializable data class AssessmentSettingsResponse(val settings: AssessmentSettings = AssessmentSettings())

/** One link for a whole class: the teacher sends it once to the group; students pick their own name. */
@Serializable data class ClassLinkInfo(val classId: String = "", val className: String? = null, val token: String = "", val url: String = "", val active: Boolean = true)
@Serializable data class ClassLinkResponse(val link: ClassLinkInfo = ClassLinkInfo())

@Serializable data class LiveParticipant(
    val studentId: String = "", val name: String = "",
    /** pending | joined | started | completed | timed_out */
    val state: String = "pending", val stateLabel: String = "", val claimed: Boolean = false,
    val percent: Double? = null, val correct: Int? = null, val total: Int? = null, val minutes: Int? = null,
    val extraMinutes: Int = 0, val focusLosses: Int = 0, val hiddenSeconds: Int = 0, val flagged: Boolean = false,
)
@Serializable data class LiveSummary(val total: Int = 0, val pending: Int = 0, val joined: Int = 0, val started: Int = 0, val completed: Int = 0, val timedOut: Int = 0)
/** Follow-up of who joined / is working / handed in. Alphabetical, never ranked. */
@Serializable data class LiveRoster(val summary: LiveSummary = LiveSummary(), val participants: List<LiveParticipant> = emptyList(), val notice: String = "")
