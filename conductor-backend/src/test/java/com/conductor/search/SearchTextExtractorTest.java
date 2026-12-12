package com.conductor.search;

import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

class SearchTextExtractorTest {

    @Test
    void scriptStyleAndTemplateTextIsNotIndexed() {
        String html = "<html><head><style>.secretStyle{color:red}</style></head><body><h1>Roadmap</h1>"
                + "<p>Visible prose</p><script>var t = 'secretToken';</script>"
                + "<template><p>secretTemplate</p></template></body></html>";

        String text = SearchTextExtractor.extract(html);

        assertThat(text).contains("Roadmap").contains("Visible prose");
        assertThat(text).doesNotContain("secretToken").doesNotContain("secretStyle")
                .doesNotContain("secretTemplate").doesNotContain("<");
    }

    @Test
    void textPast1MbIsNotIndexed() {
        String content = "a ".repeat(600_000) + "pastTheCap";

        String text = SearchTextExtractor.extract(content);

        assertThat(text.length()).isEqualTo(SearchTextExtractor.MAX_CHARS);
        assertThat(text).doesNotContain("pastTheCap");
    }

    @Test
    void markdownPassesThroughAndNullIsEmpty() {
        assertThat(SearchTextExtractor.extract("# Title\n\nsome *text*")).isEqualTo("# Title\n\nsome *text*");
        assertThat(SearchTextExtractor.extract(null)).isEmpty();
    }
}
