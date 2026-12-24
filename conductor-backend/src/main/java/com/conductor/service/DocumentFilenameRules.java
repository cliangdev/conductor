package com.conductor.service;

import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.Optional;
import java.util.regex.Pattern;

/**
 * The rule for a document's new name on rename (COND-190). The web app's {@code documentNames.ts} applies the same rule
 * before sending. Create and overwrite are not bound by it. The messages are plain: the rename dialog shows them as is.
 */
final class DocumentFilenameRules {

    static final int MAX_NAME_BYTES = 255;

    private static final Pattern SEPARATOR = Pattern.compile("[/\\\\]");

    // C0 and C1 controls, soft hyphen, zero-width and directional marks, line and paragraph separators, bidi
    // embeddings/overrides, word joiner, bidi isolates and the byte-order mark: invisible or text-reordering characters.
    private static final Pattern HIDDEN = Pattern.compile(
            "[\\u0000-\\u001f\\u007f-\\u009f\\u00ad\\u200b-\\u200f\\u2028-\\u202e\\u2060\\u2066-\\u2069\\ufeff]");

    // A name with a space at either end looks like the name without it, and commands that look it up miss it.
    private static final Pattern OUTER_SPACE = Pattern.compile("^[\\s\\p{Z}]|[\\s\\p{Z}]$");

    private DocumentFilenameRules() {
    }

    /** Why {@code newName} cannot replace {@code currentName}, or empty when it can. */
    static Optional<String> renameProblem(String currentName, String newName) {
        if (newName == null || newName.isEmpty()) {
            return Optional.of("Enter a name.");
        }
        if (SEPARATOR.matcher(newName).find()) {
            return Optional.of("Names can't contain / or \\.");
        }
        if (newName.contains("..")) {
            return Optional.of("Names can't contain ...");
        }
        if (HIDDEN.matcher(newName).find()) {
            return Optional.of("Names can't contain control or hidden characters.");
        }
        if (OUTER_SPACE.matcher(newName).find()) {
            return Optional.of("Names can't start or end with a space.");
        }
        if (newName.getBytes(StandardCharsets.UTF_8).length > MAX_NAME_BYTES) {
            return Optional.of("Names can be up to " + MAX_NAME_BYTES + " bytes.");
        }
        String kept = extension(currentName);
        if (!kept.equals(extension(newName)) && !(isHtml(kept) && isHtml(extension(newName)))) {
            return Optional.of(kept.isEmpty() ? "Keep the name without an extension." : "Keep the " + kept + " extension.");
        }
        if (newName.equals(extension(newName))) {
            return Optional.of("Enter a name before the " + kept + " extension.");
        }
        return Optional.empty();
    }

    private static boolean isHtml(String extension) {
        return extension.equals(".html") || extension.equals(".htm");
    }

    /** The lower-cased text from the last dot, or empty when the name has no dot. */
    private static String extension(String name) {
        int dot = name.lastIndexOf('.');
        return dot < 0 ? "" : name.substring(dot).toLowerCase(Locale.ROOT);
    }
}
