package com.conductor.service;

import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

/** COND-168: what counts as a save worth a version. */
class DocumentVersionHasContentTest {

    @Test
    void nullContent_hasNoHashAndNoSize_soNoVersion() {
        assertThat(DocumentVersionService.hasContent(null, null)).isFalse();
    }

    @Test
    void emptyContent_hasZeroSize_soNoVersion() {
        assertThat(DocumentVersionService.hasContent(DocumentContent.sha256Hex(""), 0L)).isFalse();
    }

    @Test
    void textAndRolloutRowsWithAHashButNoSizeAreRecorded() {
        assertThat(DocumentVersionService.hasContent("a".repeat(64), 5L)).isTrue();
        assertThat(DocumentVersionService.hasContent("a".repeat(64), null)).isTrue();
    }
}
