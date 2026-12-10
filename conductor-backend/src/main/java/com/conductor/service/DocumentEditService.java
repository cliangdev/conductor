package com.conductor.service;

import com.conductor.exception.UnprocessableEntityException;
import org.springframework.stereotype.Service;

import java.util.List;
import java.util.concurrent.atomic.AtomicReference;

/**
 * Exact-text edits of a document (COND-124). Finding and replacing is plain {@code String.indexOf} and substring
 * arithmetic on the stored text: no regex, no trimming, no normalisation, so the saved content is exactly the old
 * content with the matched span replaced. Saving, locking and the base-hash check belong to {@link DocumentService}.
 *
 * <p>The refusals below are the rules this version cannot honour yet: more than one edit, a text that matches more
 * than once, {@code replaceAll}, an empty or unchanged edit. They are refused, never half-applied. Error details
 * never contain document text.
 */
@Service
public class DocumentEditService {

    /** At most this many characters (before JSON escaping) of the changed lines go back to the caller. */
    static final int MAX_CHANGES_CHARS = 600;

    private static final int CONTEXT_LINES = 2;
    private static final int MAX_LINE_CHARS = 150;
    private static final String CUT = "…[truncated]";

    private final DocumentService documentService;

    public DocumentEditService(DocumentService documentService) {
        this.documentService = documentService;
    }

    /** One replacement. {@code replaceAll} is carried so a {@code true} can be refused rather than ignored. */
    public record TextEdit(String oldText, String newText, boolean replaceAll) { }

    public record Result(String contentHash, int replacements, String changes) { }

    public Result edit(String projectId, String workItemId, String filename, String baseContentHash,
                       List<TextEdit> edits) {
        AtomicReference<String> changes = new AtomicReference<>("");
        DocumentWriteResult saved = documentService.editDocumentByFilename(projectId, workItemId, filename,
                baseContentHash, current -> {
                    Applied applied = apply(current, edits);
                    changes.set(applied.changes());
                    return applied.content();
                });
        return new Result(saved.contentHash(), 1, changes.get());
    }

    private record Applied(String content, String changes) { }

    private static Applied apply(String current, List<TextEdit> edits) {
        if (edits == null || edits.isEmpty()) {
            throw new UnprocessableEntityException("edits must contain one edit");
        }
        if (edits.size() > 1) {
            throw new UnprocessableEntityException("only one edit per request is supported");
        }
        TextEdit edit = edits.get(0);
        if (edit.oldText() == null || edit.newText() == null || edit.oldText().isEmpty()) {
            throw new UnprocessableEntityException("edit 1 of 1: oldText must not be empty");
        }
        if (edit.replaceAll()) {
            throw new UnprocessableEntityException("edit 1 of 1: replaceAll is not supported");
        }
        if (edit.oldText().equals(edit.newText())) {
            throw new UnprocessableEntityException("edit 1 of 1: oldText and newText are the same");
        }
        int at = current.indexOf(edit.oldText());
        if (at < 0) {
            throw new UnprocessableEntityException("no match for edit 1 of 1");
        }
        if (current.indexOf(edit.oldText(), at + 1) >= 0) {
            throw new UnprocessableEntityException(
                    "edit 1 of 1 matches more than once; include more surrounding text so it matches exactly once");
        }
        String edited = current.substring(0, at) + edit.newText() + current.substring(at + edit.oldText().length());
        return new Applied(edited, excerpt(edited, at, edit.newText().length()));
    }

    /**
     * The lines the new text spans (marked {@code >}) plus two lines of context either side, each numbered, cut at
     * {@link #MAX_CHANGES_CHARS} counted as JSON-escaped, so the serialized response stays small whatever the
     * document or the edit. Lines are read lazily: a 2 MB line or a 500 KB replacement is never copied whole.
     */
    static String excerpt(String content, int at, int newLength) {
        int firstChanged = lineStart(content, at);
        int lastChangedEnd = lineEnd(content, Math.max(at, at + newLength - 1));

        int from = firstChanged;
        int number = 1 + countNewlines(content, firstChanged);
        for (int i = 0; i < CONTEXT_LINES && from > 0; i++) {
            from = lineStart(content, from - 1);
            number--;
        }
        int to = lastChangedEnd;
        for (int i = 0; i < CONTEXT_LINES && to < content.length(); i++) {
            to = lineEnd(content, to + 1);
        }

        Budget out = new Budget(MAX_CHANGES_CHARS);
        int pos = from;
        while (true) {
            int end = lineEnd(content, pos);
            boolean changed = pos >= firstChanged && pos <= lastChangedEnd;
            if (!out.append((changed ? "> " : "  ") + number + " | ") || !out.appendLine(content, pos, end)) {
                out.cut();
                break;
            }
            if (end >= to) {
                break;
            }
            if (!out.append("\n")) {
                out.cut();
                break;
            }
            pos = end + 1;
            number++;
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

    private static int countNewlines(String content, int before) {
        int count = 0;
        for (int i = content.indexOf('\n'); i >= 0 && i < before; i = content.indexOf('\n', i + 1)) {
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
