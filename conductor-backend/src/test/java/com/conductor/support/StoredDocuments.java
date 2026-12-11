package com.conductor.support;

import org.springframework.jdbc.core.JdbcTemplate;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Paths;

/**
 * The text of a Work Item document as a test sees it. Since COND-135 a saved document has no text in its row
 * ({@code documents.content} is null); the text is the object its {@code storage_path} names, which the E2E
 * tests' local storage keeps under the directory {@link AbstractE2ETest} registers. A row that still holds
 * text (saved before the change) answers from the row.
 */
public final class StoredDocuments {

    private StoredDocuments() {}

    /** The text of the one document matching {@code where} (the part after {@code FROM documents WHERE}). */
    public static String text(JdbcTemplate jdbc, String where, Object... args) {
        return jdbc.queryForObject("SELECT content, storage_path FROM documents WHERE " + where, (rs, i) -> {
            String content = rs.getString(1);
            String path = rs.getString(2);
            if (content != null || path == null) {
                return content;
            }
            try {
                return Files.readString(Paths.get(System.getProperty("java.io.tmpdir"), "conductor-test-storage", path),
                        StandardCharsets.UTF_8);
            } catch (IOException e) {
                throw new IllegalStateException(e);
            }
        }, args);
    }
}
