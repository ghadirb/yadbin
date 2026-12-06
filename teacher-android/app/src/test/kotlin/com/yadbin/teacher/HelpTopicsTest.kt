package com.yadbin.teacher

import com.yadbin.teacher.ui.help.HelpTopics
import org.junit.Assert.*
import org.junit.Test

class HelpTopicsTest {
    @Test fun topics_are_complete_and_unique() {
        val ids = HelpTopics.all.map { it.id }
        assertEquals(ids.size, ids.toSet().size)
        assertTrue(HelpTopics.all.all { it.title.isNotBlank() && it.steps.isNotEmpty() && it.steps.all { s -> s.isNotBlank() } })
    }
    @Test fun every_deep_link_target_exists() {
        val ids = HelpTopics.all.map { it.id }.toSet()
        listOf(HelpTopics.QUICK_START, HelpTopics.ASSESSMENTS, HelpTopics.CLASS_LINK, HelpTopics.TIMED, HelpTopics.LIVE).forEach { assertTrue(it, it in ids) }
    }
}
