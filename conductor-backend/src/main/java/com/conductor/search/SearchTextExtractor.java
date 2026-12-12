package com.conductor.search;

import com.conductor.service.DocImageMarkers;
import org.jsoup.Jsoup;
import org.jsoup.nodes.Document;

import java.util.regex.Pattern;

/**
 * Reduces a document's stored content to the plain text the search index holds: HTML loses its tags and
 * its script, style and template text; image markers collapse to {@code [image]}; the result is capped at
 * {@link #MAX_CHARS}. Markdown passes through unchanged so the index ranks it as the old vectors did.
 */
public final class SearchTextExtractor {

    public static final int MAX_CHARS = 1_048_576;

    private static final Pattern LOOKS_LIKE_HTML = Pattern.compile("^\\s*<(!|[a-zA-Z])");

    private SearchTextExtractor() {
    }

    public static String extract(String content) {
        if (content == null || content.isEmpty()) {
            return "";
        }
        String text = LOOKS_LIKE_HTML.matcher(content).find() ? htmlToText(content) : content;
        text = DocImageMarkers.summarize(text);
        return text.length() > MAX_CHARS ? text.substring(0, MAX_CHARS) : text;
    }

    private static String htmlToText(String html) {
        Document doc = Jsoup.parse(html);
        doc.select("script, style, template").remove();
        return doc.text();
    }
}
