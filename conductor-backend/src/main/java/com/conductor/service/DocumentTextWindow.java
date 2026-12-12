package com.conductor.service;

import java.util.ArrayList;
import java.util.List;

/**
 * The opt-in windowed read, for agents with a context budget (the MCP {@code read_document} rules): a read with
 * an offset or limit comes back as numbered lines (six-wide number, tab, line), cut at {@link #MAX_RESULT_CHARS}
 * with {@code nextOffset} to continue from. Lines are split on LF only; a line over {@link #MAX_LINE_CHARS} is cut.
 * A read with neither is the whole text, raw: the web shows documents whole, like the current-document read.
 */
public final class DocumentTextWindow {

    public static final int MAX_RESULT_CHARS = 150_000;
    public static final int MAX_LINE_CHARS = 10_000;
    private static final int NOTICE_RESERVE = 1_500;

    /** {@code nextOffset} is set only when {@code partial}. */
    public record Window(String content, boolean partial, Integer nextOffset) { }

    private DocumentTextWindow() { }

    /** {@code overhead}: characters of the response around the content (the version summary and field names). */
    public static Window of(String text, Integer offset, Integer limit, int overhead) {
        if (offset == null && limit == null) {
            return new Window(text, false, null);
        }
        List<String> lines = splitLines(text);
        int start = offset == null ? 1 : offset;
        if (start > lines.size()) {
            return new Window("", false, null);
        }
        int wanted = limit == null ? lines.size() : limit;
        int end = (int) Math.min(lines.size(), (long) start + wanted - 1);
        int budget = MAX_RESULT_CHARS - overhead - NOTICE_RESERVE;
        List<String> out = new ArrayList<>();
        int used = 0;
        boolean clipped = false;
        int n = start;
        for (; n <= end; n++) {
            String row = String.format("%6d\t%s", n, cutLine(lines.get(n - 1)));
            int cost = escapedLength(row) + 2;
            if (used + cost > budget && !out.isEmpty()) {
                clipped = true;
                break;
            }
            out.add(row);
            used += cost;
        }
        return new Window(String.join("\n", out), clipped, clipped ? start + out.size() : null);
    }

    static List<String> splitLines(String content) {
        if (content.isEmpty()) {
            return List.of();
        }
        List<String> lines = new ArrayList<>(List.of(content.split("\n", -1)));
        if (lines.get(lines.size() - 1).isEmpty()) {
            lines.remove(lines.size() - 1);
        }
        return lines;
    }

    private static String cutLine(String line) {
        if (line.length() <= MAX_LINE_CHARS) {
            return line;
        }
        int end = MAX_LINE_CHARS;
        if (Character.isHighSurrogate(line.charAt(end - 1))) {
            end -= 1;
        }
        return line.substring(0, end);
    }

    /** Length once JSON-escaped, without the quotes. */
    private static int escapedLength(String s) {
        int len = 0;
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            len += switch (c) {
                case '"', '\\', '\n', '\r', '\t', '\b', '\f' -> 2;
                default -> c < 0x20 ? 6 : 1;
            };
        }
        return len;
    }
}
