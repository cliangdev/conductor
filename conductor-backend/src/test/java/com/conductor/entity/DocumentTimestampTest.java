package com.conductor.entity;

import org.junit.jupiter.api.Test;

import java.time.OffsetDateTime;
import java.time.ZoneOffset;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * The database keeps microseconds and its driver rounds finer values, so a nanosecond clock reading must be cut
 * to microseconds where the entity sets it; otherwise a write's response can differ by 1 µs from a later read.
 * These values do not depend on the clock of the machine running the test.
 */
class DocumentTimestampTest {

    @Test
    void aReadingJustAboveAMicrosecondIsTruncatedNotRounded() {
        OffsetDateTime reading = OffsetDateTime.of(2026, 12, 10, 21, 0, 0, 123_000_700, ZoneOffset.UTC);
        assertThat(Document.storedPrecision(reading).getNano()).isEqualTo(123_000_000);
    }

    @Test
    void aReadingJustBelowTheNextMicrosecondIsTruncatedNotRoundedUp() {
        OffsetDateTime reading = OffsetDateTime.of(2026, 12, 10, 21, 0, 0, 123_999_700, ZoneOffset.UTC);
        assertThat(Document.storedPrecision(reading).getNano()).isEqualTo(123_999_000);
    }

    @Test
    void theTimestampsTheEntitySetsAreAlreadyMicrosecondPrecision() {
        Document d = new Document();
        d.onCreate();
        assertThat(d.getCreatedAt().getNano() % 1000).isZero();
        assertThat(d.getUpdatedAt().getNano() % 1000).isZero();
        d.onUpdate();
        assertThat(d.getUpdatedAt().getNano() % 1000).isZero();
    }
}
