package com.conductor.service;

import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

class DocumentEditExcerptTest {

    @Test
    void marksTheChangedLineAndNumbersTwoContextLinesEitherSide() {
        String edited = "l1\nl2\nl3\nl4\nL5\nl6\nl7\nl8\nl9";
        assertThat(DocumentEditService.excerpt(edited, edited.indexOf("L5"), 2))
                .isEqualTo("  3 | l3\n  4 | l4\n> 5 | L5\n  6 | l6\n  7 | l7");
    }

    @Test
    void aMultiLineReplacementMarksEveryLineItSpans() {
        String edited = "a\nb\nX\nY\nZ\nc\nd\ne";
        assertThat(DocumentEditService.excerpt(edited, edited.indexOf("X"), 5))
                .isEqualTo("  1 | a\n  2 | b\n> 3 | X\n> 4 | Y\n> 5 | Z\n  6 | c\n  7 | d");
    }

    @Test
    void theStartAndEndOfTheDocumentHaveNoMissingContext() {
        assertThat(DocumentEditService.excerpt("X\nb\nc\nd", 0, 1)).isEqualTo("> 1 | X\n  2 | b\n  3 | c");
        assertThat(DocumentEditService.excerpt("a\nb\nc\nX", 6, 1)).isEqualTo("  2 | b\n  3 | c\n> 4 | X");
    }

    @Test
    void aDeletionShowsTheLineItLeftBehind() {
        assertThat(DocumentEditService.excerpt("a\n\nc", 2, 0)).isEqualTo("  1 | a\n> 2 | \n  3 | c");
    }

    @Test
    void escapedWorstCaseStaysWithin600AndEndsWithAVisibleMarker() {
        String edited = "\"\n".repeat(300_000);
        String out = DocumentEditService.excerpt(edited, 10, 200_000);
        assertThat(out.length()).isLessThanOrEqualTo(600);
        assertThat(out).endsWith("…[truncated]");
        // JSON-escaped each quote and newline is two characters: still within the budget.
        assertThat(out.replace("\\", "\\\\").replace("\"", "\\\"").replace("\n", "\\n").length())
                .isLessThanOrEqualTo(600);
    }

    @Test
    void aLongLineIsCutWithAnEllipsisAndNotCopiedWhole() {
        String edited = "x".repeat(2_000_000);
        String out = DocumentEditService.excerpt(edited, 5, 1);
        assertThat(out).startsWith("> 1 | xxxx").endsWith("…").hasSizeLessThan(200);
    }
}
