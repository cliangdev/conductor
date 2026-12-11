package com.conductor.service;

import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

class DocumentEditCountTest {

    @Test
    void replacementCountsAddUp() {
        assertThat(DocumentEditService.addSaturating(0, 5)).isEqualTo(5);
        assertThat(DocumentEditService.addSaturating(7, 32_000)).isEqualTo(32_007);
    }

    @Test
    void aTotalPastTheIntRangeSaturatesInsteadOfGoingNegative() {
        assertThat(DocumentEditService.addSaturating(Integer.MAX_VALUE - 1, 10)).isEqualTo(Integer.MAX_VALUE);
        assertThat(DocumentEditService.addSaturating(2_000_000_000, 2_000_000_000L)).isEqualTo(Integer.MAX_VALUE);
        assertThat(DocumentEditService.addSaturating(1, 5_000_000_000L)).isEqualTo(Integer.MAX_VALUE);
    }
}
