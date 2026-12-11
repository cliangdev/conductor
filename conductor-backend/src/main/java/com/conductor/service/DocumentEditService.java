package com.conductor.service;

import com.conductor.exception.DocumentEditRefusedException;
import com.conductor.exception.FileTooLargeException;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.stereotype.Service;

import java.io.ByteArrayOutputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HexFormat;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.atomic.AtomicReference;

/**
 * Exact-text edits of a document (COND-124, COND-125). Finding and replacing is plain {@code String.indexOf} and
 * substring arithmetic on the stored text: no regex, no trimming, no normalisation, so the saved content is exactly
 * the old content with the matched spans replaced. Saving, locking and the base-hash check belong to
 * {@link DocumentService}.
 *
 * <p>Rules:
 * <ul>
 *   <li>1 to {@value #MAX_EDITS} edits, applied in order to the running result (edit 2 sees edit 1's output),
 *       all or nothing: the first failing edit throws and the transaction rolls back.</li>
 *   <li>Each {@code oldText} must match exactly once unless {@code replaceAll}, which replaces every
 *       non-overlapping match, left to right ({@code aa} in {@code aaaa} is 2 matches, replaced to give 2
 *       replacements). Without {@code replaceAll}, overlapping occurrences make a text ambiguous ({@code aa} in
 *       {@code aaa} is refused), and the reported {@code matchCount} is the non-overlapping count, at least 2.</li>
 *   <li>Line endings: when the stored document, before the batch, is all CRLF (at least one line break, every
 *       {@code \n} preceded by {@code \r}, no lone {@code \r}), every {@code oldText} and {@code newText} is
 *       converted to CRLF first ({@code \r\n}, {@code \r} and {@code \n} each become {@code \r\n}). Otherwise
 *       texts are matched and written exactly as given. The mode is fixed for the whole request.</li>
 *   <li>Refused before anything is applied: no edits, more than {@value #MAX_EDITS}, an empty or unchanged edit,
 *       an unpaired surrogate in either text, and more than 1 MB (1,048,576 UTF-8 bytes) of old plus new text.</li>
 * </ul>
 * Error details never contain document text or the caller's texts.
 *
 * <p>Cost and memory: each edit counts its matches without storing positions (O(1) memory), refuses with the PUT's
 * 413 as soon as the predicted result length, in {@code long} arithmetic, passes 50 M characters (characters never
 * outnumber UTF-8 bytes, so nothing legal under the PUT's byte cap is refused), then builds the result once in a
 * builder of exactly that length. Time is O(edits x document length). The per-edit peak is the old text, the
 * builder and the {@code toString} copy: up to about 3 x 100 MB at the cap (UTF-16 worst case), freed after each
 * edit; the changed-region tracking is capped at 50 regions.
 */
@Service
public class DocumentEditService {

    static final int MAX_EDITS = 50;
    static final int MAX_REQUEST_BYTES = 1024 * 1024;
    /** At most this many characters (before JSON escaping) of the changed lines go back to the caller. */
    static final int MAX_CHANGES_CHARS = 600;
    /** Changed regions remembered for the excerpt; the 600-character budget never shows more than a few. */
    private static final int MAX_SPANS = 50;

    private static final int CONTEXT_LINES = 2;
    private static final int MAX_LINE_CHARS = 150;
    private static final String CUT = "…[truncated]";

    private final DocumentService documentService;

    public DocumentEditService(DocumentService documentService) {
        this.documentService = documentService;
    }

    /** One edit; {@code replaceAll} replaces every match instead of requiring exactly one. */
    public record TextEdit(String oldText, String newText, boolean replaceAll) { }

    public record Result(String contentHash, int replacements, String changes) { }

    public Result edit(String projectId, String workItemId, String filename, String baseContentHash,
                       List<TextEdit> edits) {
        return edit(projectId, workItemId, filename, baseContentHash, edits, null);
    }

    /**
     * As above; with an {@code idempotencyKey} a retry of the same request returns the first response instead of
     * applying the edits again, and the same key with different edits is a 422 (see
     * {@link DocumentService#editDocumentByFilename}). No key: no idempotency.
     */
    public Result edit(String projectId, String workItemId, String filename, String baseContentHash,
                       List<TextEdit> edits, String idempotencyKey) {
        AtomicReference<Applied> applied = new AtomicReference<>();
        DocumentService.IdempotentEdit idempotent = idempotencyKey == null ? null
                : new DocumentService.IdempotentEdit(idempotencyKey, fingerprint(baseContentHash, edits),
                        () -> toJson(applied.get()));
        DocumentService.EditOutcome outcome = documentService.editDocumentByFilename(projectId, workItemId,
                filename, baseContentHash, () -> checkRequest(edits), current -> {
                    Applied result = apply(current, edits);
                    applied.set(result);
                    return result.content();
                }, idempotent);
        if (outcome.storedResponse() != null) {
            return fromJson(outcome.storedResponse());
        }
        return new Result(outcome.saved().contentHash(), applied.get().replacements(), applied.get().changes());
    }

    private static final ObjectMapper JSON = new ObjectMapper();

    /** The body stored with a key and replayed: exactly the three fields of the 200 response. */
    private static String toJson(Applied applied) {
        Result response = new Result(DocumentContent.sha256Hex(applied.content()), applied.replacements(),
                applied.changes());
        try {
            return JSON.writeValueAsString(response);
        } catch (JsonProcessingException e) {
            throw new IllegalStateException("Edit response is not serialisable", e);
        }
    }

    /**
     * SHA-256 (lower-case hex) of the canonical form of the request, the same for the same request however the client
     * spelled it. Canonical form, every string as a 4-byte big-endian length of its UTF-8 bytes followed by them:
     * <pre>
     *   "edit-v1"
     *   baseContentHash, lower-cased and trimmed ("" when absent)
     *   number of edits (4-byte big-endian)
     *   per edit, in order: oldText, newText, one byte 1 when replaceAll else 0
     * </pre>
     * Length prefixes make the form unambiguous (no text can run into the next field). The line-ending mode is not
     * written: it is a function of the stored text at the base hash, so the same base and edits always have the same
     * mode, and the fast path computes this before any download. The filename is not written either: keys are
     * scoped to the document. A null edit (refused later by the request check) is written as length -1.
     */
    static String fingerprint(String baseContentHash, List<TextEdit> edits) {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        DataOutputStream out = new DataOutputStream(bytes);
        try {
            writeString(out, "edit-v1");
            writeString(out, baseContentHash == null ? "" : baseContentHash.trim().toLowerCase(Locale.ROOT));
            out.writeInt(edits == null ? -1 : edits.size());
            if (edits != null) {
                for (TextEdit edit : edits) {
                    writeString(out, edit == null ? null : edit.oldText());
                    writeString(out, edit == null ? null : edit.newText());
                    out.writeByte(edit != null && edit.replaceAll() ? 1 : 0);
                }
            }
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes.toByteArray()));
        } catch (IOException | NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    private static void writeString(DataOutputStream out, String text) throws IOException {
        if (text == null) {
            out.writeInt(-1);
            return;
        }
        byte[] utf8 = text.getBytes(StandardCharsets.UTF_8);
        out.writeInt(utf8.length);
        out.write(utf8);
    }

    private static Result fromJson(String stored) {
        try {
            return JSON.readValue(stored, Result.class);
        } catch (JsonProcessingException e) {
            throw new IllegalStateException("Stored edit response is not readable", e);
        }
    }

    private record Applied(String content, int replacements, String changes) { }

    /** Limits and shape of the request, before the row is locked and before any edit is applied. */
    private static void checkRequest(List<TextEdit> edits) {
        if (edits == null || edits.isEmpty()) {
            throw new DocumentEditRefusedException("edits must contain at least one edit", null, null);
        }
        if (edits.size() > MAX_EDITS) {
            throw new DocumentEditRefusedException(
                    "at most " + MAX_EDITS + " edits per request; this request has " + edits.size(), null, null);
        }
        int n = edits.size();
        long bytes = 0;
        for (int i = 0; i < n; i++) {
            TextEdit edit = edits.get(i);
            if (edit == null || edit.oldText() == null || edit.newText() == null) {
                throw refused(i, n, "oldText and newText are required");
            }
            bytes += utf8Length(edit.oldText()) + utf8Length(edit.newText());
        }
        if (bytes > MAX_REQUEST_BYTES) {
            throw new FileTooLargeException("The edits are over 1 MB in total; send fewer or smaller edits.");
        }
        for (int i = 0; i < n; i++) {
            TextEdit edit = edits.get(i);
            if (edit.oldText().isEmpty()) {
                throw refused(i, n, "oldText must not be empty");
            }
            if (edit.oldText().equals(edit.newText())) {
                throw refused(i, n, "oldText and newText are the same");
            }
            if (hasUnpairedSurrogate(edit.oldText()) || hasUnpairedSurrogate(edit.newText())) {
                throw refused(i, n, "oldText and newText must be valid Unicode text (no unpaired surrogate)");
            }
        }
    }

    private static DocumentEditRefusedException refused(int index, int total, String why) {
        return new DocumentEditRefusedException("edit " + (index + 1) + " of " + total + ": " + why, index + 1, null);
    }

    /** Adds to a running replacement count without wrapping: a huge batch reports Integer.MAX_VALUE, never a negative. */
    static int addSaturating(int total, long count) {
        return (int) Math.min(Integer.MAX_VALUE, (long) total + count);
    }

    private static Applied apply(String current, List<TextEdit> edits) {
        boolean crlf = isAllCrlf(current);
        int total = edits.size();
        String content = current;
        List<int[]> spans = new ArrayList<>();
        int replacements = 0;
        for (int i = 0; i < total; i++) {
            TextEdit edit = edits.get(i);
            String oldText = crlf ? toCrlf(edit.oldText()) : edit.oldText();
            String newText = crlf ? toCrlf(edit.newText()) : edit.newText();
            if (oldText.equals(newText)) {
                throw refused(i, total, "oldText and newText are the same");
            }
            long count = countMatches(content, oldText, newText, edit.replaceAll(), i, total);
            Replaced replaced = replace(content, oldText, newText, edit.replaceAll() ? count : 1, spans);
            content = replaced.content();
            spans = replaced.spans();
            replacements = addSaturating(replacements, count);
        }
        return new Applied(content, replacements, excerpt(content, spans));
    }

    /**
     * How many matches this edit will replace, counted without storing positions. Without {@code replaceAll}
     * exactly one is required: none is a "no match", a second occurrence (overlapping ones count) a "matches more
     * than once". With {@code replaceAll} the non-overlapping matches are counted, and the count stops with a 413
     * the moment the result would be over the cap, so nothing proportional to the result is ever allocated.
     */
    private static long countMatches(String content, String oldText, String newText, boolean replaceAll,
                                     int index, int total) {
        int first = content.indexOf(oldText);
        if (first < 0) {
            throw new DocumentEditRefusedException("no match for edit " + (index + 1) + " of " + total,
                    index + 1, null);
        }
        if (!replaceAll) {
            if (content.indexOf(oldText, first + 1) >= 0) {
                long count = Math.max(2, countFrom(content, oldText, first, Long.MAX_VALUE, 0, 0));
                throw new DocumentEditRefusedException("edit " + (index + 1) + " of " + total + ": " + count
                        + " matches were found; include more surrounding text so it matches exactly once, or set"
                        + " replaceAll to replace every match", index + 1, (int) count);
            }
            return 1;
        }
        return countFrom(content, oldText, first, DocumentService.MAX_CONTENT_BYTES, content.length(),
                (long) newText.length() - oldText.length());
    }

    /**
     * Counts non-overlapping matches from {@code first}. When a {@code length} is given the predicted result
     * length is {@code length + count * delta} in {@code long}, and the count throws once it passes {@code cap}; the
     * cap is on characters, which is never more than the UTF-8 bytes the PUT caps, so no document legal under the
     * PUT is refused here, and the exact byte check still runs after the edits.
     */
    private static long countFrom(String content, String oldText, int first, long cap, long length, long delta) {
        long count = 0;
        for (int at = first; at >= 0; at = content.indexOf(oldText, at + oldText.length())) {
            count++;
            if (length > 0 && delta > 0 && length + count * delta > cap) {
                throw tooLarge();
            }
        }
        return count;
    }

    private static FileTooLargeException tooLarge() {
        return new FileTooLargeException("File exceeds maximum allowed size of 50 MB");
    }

    private record Replaced(String content, List<int[]> spans) { }

    /**
     * Builds the result once, in a builder of exactly its length, replacing the first {@code count} matches
     * left to right, and moves the remembered changed regions through the edit. The predicted length is checked
     * against the cap in {@code long} arithmetic before the builder is allocated.
     */
    private static Replaced replace(String content, String oldText, String newText, long count, List<int[]> spans) {
        long delta = (long) newText.length() - oldText.length();
        long predicted = content.length() + count * delta;
        if (predicted > DocumentService.MAX_CONTENT_BYTES) {
            throw tooLarge();
        }
        StringBuilder out = new StringBuilder((int) Math.max(16, predicted));
        int oldLength = oldText.length();
        int n = spans.size();
        int[] before = new int[n]; // matches lying wholly before the span
        int[] upTo = new int[n];   // matches starting before the span's end
        int[] firstTouching = new int[n];
        int[] lastTouching = new int[n];
        int pastStart = 0;
        int pastEnd = 0;
        int[] firstAt = new int[MAX_SPANS];
        int from = 0;
        int previous = -1;
        int k = 0;
        for (int at = content.indexOf(oldText); at >= 0 && k < count;
             at = content.indexOf(oldText, at + oldLength)) {
            while (pastStart < n && at + oldLength > spans.get(pastStart)[0]) {
                before[pastStart] = k;
                firstTouching[pastStart++] = at;
            }
            while (pastEnd < n && at >= spans.get(pastEnd)[1]) {
                upTo[pastEnd] = k;
                lastTouching[pastEnd++] = previous;
            }
            if (k < MAX_SPANS) {
                firstAt[k] = at;
            }
            out.append(content, from, at).append(newText);
            from = at + oldLength;
            previous = at;
            k++;
        }
        out.append(content, from, content.length());
        for (; pastStart < n; pastStart++) {
            before[pastStart] = k;
            firstTouching[pastStart] = -1;
        }
        for (; pastEnd < n; pastEnd++) {
            upTo[pastEnd] = k;
            lastTouching[pastEnd] = previous;
        }

        List<int[]> next = new ArrayList<>(n + Math.min(k, MAX_SPANS));
        for (int j = 0; j < n; j++) {
            int start = spans.get(j)[0];
            int end = spans.get(j)[1];
            if (before[j] >= upTo[j]) {
                next.add(new int[] {(int) (start + before[j] * delta), (int) (end + before[j] * delta)});
            } else {
                int newStart = (int) (Math.min(start, firstTouching[j]) + before[j] * delta);
                int newEnd = (int) (Math.max(end, lastTouching[j] + oldLength) + upTo[j] * delta);
                next.add(new int[] {newStart, newEnd});
            }
        }
        for (int j = 0; j < Math.min(k, MAX_SPANS); j++) {
            int at = (int) (firstAt[j] + j * delta);
            next.add(new int[] {at, at + newText.length()});
        }
        return new Replaced(out.toString(), mergeSpans(next));
    }

    private static List<int[]> mergeSpans(List<int[]> spans) {
        spans.sort(Comparator.<int[]>comparingInt(a -> a[0]).thenComparingInt(a -> a[1]));
        List<int[]> merged = new ArrayList<>();
        for (int[] span : spans) {
            int[] last = merged.isEmpty() ? null : merged.get(merged.size() - 1);
            if (last != null && span[0] <= last[1]) {
                last[1] = Math.max(last[1], span[1]);
            } else if (merged.size() < MAX_SPANS) {
                merged.add(span);
            }
        }
        return merged;
    }

    /** At least one line break, every {@code \n} preceded by {@code \r}, no {@code \r} not followed by {@code \n}. */
    static boolean isAllCrlf(String content) {
        boolean sawBreak = false;
        for (int i = 0; i < content.length(); i++) {
            char c = content.charAt(i);
            if (c == '\n') {
                if (i == 0 || content.charAt(i - 1) != '\r') {
                    return false;
                }
                sawBreak = true;
            } else if (c == '\r' && (i + 1 >= content.length() || content.charAt(i + 1) != '\n')) {
                return false;
            }
        }
        return sawBreak;
    }

    /** Every line break form ({@code \r\n}, {@code \r}, {@code \n}) becomes {@code \r\n}; nothing is doubled. */
    static String toCrlf(String text) {
        if (text.indexOf('\n') < 0 && text.indexOf('\r') < 0) {
            return text;
        }
        StringBuilder out = new StringBuilder(text.length() + 8);
        for (int i = 0; i < text.length(); i++) {
            char c = text.charAt(i);
            if (c == '\r') {
                out.append("\r\n");
                if (i + 1 < text.length() && text.charAt(i + 1) == '\n') {
                    i++;
                }
            } else if (c == '\n') {
                out.append("\r\n");
            } else {
                out.append(c);
            }
        }
        return out.toString();
    }

    private static boolean hasUnpairedSurrogate(String text) {
        for (int i = 0; i < text.length(); i++) {
            char c = text.charAt(i);
            if (Character.isHighSurrogate(c)) {
                if (i + 1 >= text.length() || !Character.isLowSurrogate(text.charAt(i + 1))) {
                    return true;
                }
                i++;
            } else if (Character.isLowSurrogate(c)) {
                return true;
            }
        }
        return false;
    }

    private static long utf8Length(String text) {
        long bytes = 0;
        for (int i = 0; i < text.length(); i++) {
            char c = text.charAt(i);
            if (c < 0x80) {
                bytes += 1;
            } else if (c < 0x800) {
                bytes += 2;
            } else if (Character.isHighSurrogate(c)) {
                bytes += 4;
                i++;
            } else {
                bytes += 3;
            }
        }
        return bytes;
    }

    /** The excerpt of one replaced span; kept for the single-edit case and its tests. */
    static String excerpt(String content, int at, int newLength) {
        return excerpt(content, List.of(new int[] {at, at + newLength}));
    }

    /**
     * The lines the changed spans cover (marked {@code >}) plus two lines of context either side, each numbered,
     * regions in document order with a {@code …} line between regions that do not touch, cut at
     * {@link #MAX_CHANGES_CHARS} counted as JSON-escaped, so the serialized response stays small whatever the
     * document, the edit or the number of edits: the first regions that fit are shown, then the cut marker. Lines
     * are read lazily: a 2 MB line or a 500 KB replacement is never copied whole.
     */
    static String excerpt(String content, List<int[]> spans) {
        List<int[]> groups = new ArrayList<>(); // {from, to}: context-extended region
        List<List<int[]>> changed = new ArrayList<>(); // per group: {firstChangedLineStart, lastChangedLineStart}
        for (int[] span : spans) {
            int firstChanged = lineStart(content, span[0]);
            int lastChangedEnd = lineEnd(content, Math.max(span[0], span[1] - 1));
            int from = firstChanged;
            for (int i = 0; i < CONTEXT_LINES && from > 0; i++) {
                from = lineStart(content, from - 1);
            }
            int to = lastChangedEnd;
            for (int i = 0; i < CONTEXT_LINES && to < content.length(); i++) {
                to = lineEnd(content, to + 1);
            }
            int[] last = groups.isEmpty() ? null : groups.get(groups.size() - 1);
            if (last != null && from <= last[1] + 1) {
                last[1] = Math.max(last[1], to);
                changed.get(changed.size() - 1).add(new int[] {firstChanged, lastChangedEnd});
            } else {
                groups.add(new int[] {from, to});
                List<int[]> ranges = new ArrayList<>();
                ranges.add(new int[] {firstChanged, lastChangedEnd});
                changed.add(ranges);
            }
        }

        Budget out = new Budget(MAX_CHANGES_CHARS);
        int countedTo = 0;
        int numberAtCountedTo = 1;
        for (int g = 0; g < groups.size(); g++) {
            int from = groups.get(g)[0];
            int to = groups.get(g)[1];
            int number = numberAtCountedTo + countNewlines(content, countedTo, from);
            countedTo = from;
            numberAtCountedTo = number;
            if (g > 0 && !out.append("\n  …\n")) {
                out.cut();
                return out.toString();
            }
            int pos = from;
            while (true) {
                int end = lineEnd(content, pos);
                boolean isChanged = false;
                for (int[] r : changed.get(g)) {
                    isChanged |= pos >= r[0] && pos <= r[1];
                }
                if (!out.append((isChanged ? "> " : "  ") + number + " | ") || !out.appendLine(content, pos, end)) {
                    out.cut();
                    return out.toString();
                }
                if (end >= to) {
                    break;
                }
                if (!out.append("\n")) {
                    out.cut();
                    return out.toString();
                }
                pos = end + 1;
                number++;
            }
        }
        return out.toString();
    }

    private static int lineStart(String content, int index) {
        return index <= 0 ? 0 : content.lastIndexOf('\n', index - 1) + 1;
    }

    private static int lineEnd(String content, int from) {
        int nl = content.indexOf('\n', Math.min(from, content.length()));
        return nl < 0 ? content.length() : nl;
    }

    private static int countNewlines(String content, int from, int before) {
        int count = 0;
        for (int i = content.indexOf('\n', from); i >= 0 && i < before; i = content.indexOf('\n', i + 1)) {
            count++;
        }
        return count;
    }

    /** Accumulates text up to a budget of JSON-escaped characters; once spent, nothing more is added. */
    private static final class Budget {
        private final StringBuilder text = new StringBuilder();
        private int left;
        private boolean spent;

        Budget(int limit) {
            this.left = limit - CUT.length();
        }

        boolean append(String s) {
            return appendRange(s, 0, s.length());
        }

        /** One line, itself capped at {@link #MAX_LINE_CHARS}; false when the budget or the cap cut it. */
        boolean appendLine(String content, int start, int end) {
            boolean fits = appendRange(content, start, Math.min(end, start + MAX_LINE_CHARS));
            if (fits && end - start > MAX_LINE_CHARS) {
                text.append("…");
                left -= 1;
            }
            return fits;
        }

        private boolean appendRange(String s, int start, int end) {
            if (spent) {
                return false;
            }
            for (int i = start; i < end; i++) {
                char c = s.charAt(i);
                int cost = c == '"' || c == '\\' || c == '\n' || c == '\r' || c == '\t' ? 2 : c < 0x20 ? 6 : 1;
                if (cost > left || (Character.isHighSurrogate(c) && left < 2)) {
                    spent = true;
                    return false;
                }
                text.append(c);
                left -= cost;
            }
            return true;
        }

        void cut() {
            int n = text.length();
            if (n > 0 && Character.isHighSurrogate(text.charAt(n - 1))) {
                text.setLength(n - 1);
            }
            text.append(CUT);
        }

        @Override
        public String toString() {
            return text.toString();
        }
    }
}
