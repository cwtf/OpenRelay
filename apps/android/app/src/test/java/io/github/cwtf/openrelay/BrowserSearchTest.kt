package io.github.cwtf.openrelay

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class BrowserSearchTest {
    @Test
    fun queriesArePlainKeywords() {
        assertTrue(validSearchQuery("power & battery guide"))
        for (bad in listOf("", " ", "!g example", "a@b", "https://example.org", "x".repeat(181))) {
            assertFalse(validSearchQuery(bad))
        }
    }

    @Test
    fun onlyExactRecentExternalResultsAreReadable() {
        val links = SearchLinks()
        val good = "https://docs.example.org/path?q=public"
        val blocked = listOf("http://example.org/", "https://127.0.0.1/", "https://user@example.org/", "https://www.reddit.com/")
        val rows = JSONArray()
        for (url in blocked + good) rows.put(JSONObject().put("url", url))
        links.remember(rows)
        assertTrue(good in links)
        for (url in blocked + (good + "2")) assertFalse(url in links)
        links.clear()
        assertFalse(good in links)
    }
}
