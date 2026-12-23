package com.conductor.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;

import java.io.InputStream;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * COND-190: the rename rule against rename-name-rules.json, the table the web app's documentNames.test.ts reads too,
 * so the dialog and the server cannot drift apart unnoticed.
 */
class DocumentFilenameRulesTest {

    @Test
    void everyRowOfTheSharedTableGivesItsMessageOrNone() throws Exception {
        JsonNode rows;
        try (InputStream in = getClass().getResourceAsStream("/rename-name-rules.json")) {
            rows = new ObjectMapper().readTree(in);
        }
        assertThat(rows.size()).isGreaterThan(30);
        for (JsonNode row : rows) {
            String expected = row.get("problem").isNull() ? null : row.get("problem").asText();
            String actual = DocumentFilenameRules.renameProblem(row.get("current").asText(), row.get("next").asText())
                    .orElse(null);
            assertThat(actual).as("%s -> %s", row.get("current").asText(), row.get("next").asText())
                    .isEqualTo(expected);
        }
    }
}
