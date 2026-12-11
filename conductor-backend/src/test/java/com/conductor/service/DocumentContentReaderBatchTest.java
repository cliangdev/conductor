package com.conductor.service;

import com.conductor.entity.Document;
import org.junit.jupiter.api.Test;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/** TP-141: a batch download is bounded, and one unreadable document never fails the rest. */
class DocumentContentReaderBatchTest {

    private static Document versioned(String id, String text) {
        Document d = new Document();
        d.setId(id);
        String hash = DocumentContent.sha256Hex(text);
        d.setContentHash(hash);
        d.setStoragePath("p/" + id + "/" + hash);
        return d;
    }

    @Test
    void neverRunsMoreThanFourDownloadsAtOnce() {
        StorageService storage = mock(StorageService.class);
        AtomicInteger running = new AtomicInteger();
        AtomicInteger peak = new AtomicInteger();
        when(storage.download(anyString())).thenAnswer(inv -> {
            peak.accumulateAndGet(running.incrementAndGet(), Math::max);
            Thread.sleep(30);
            running.decrementAndGet();
            return "text".getBytes(StandardCharsets.UTF_8);
        });
        List<Document> documents = new ArrayList<>();
        for (int i = 0; i < 16; i++) {
            documents.add(versioned("d" + i, "text"));
        }

        List<String> texts = new DocumentContentReader(storage).readAllOrNull(documents);

        assertThat(texts).hasSize(16).containsOnly("text");
        assertThat(peak.get()).isLessThanOrEqualTo(4);
    }

    @Test
    void anUnreadableDocumentIsNullAndTheOthersStillRead() {
        StorageService storage = mock(StorageService.class);
        Document good = versioned("good", "fine");
        Document bad = versioned("bad", "lost");
        when(storage.download(good.getStoragePath())).thenReturn("fine".getBytes(StandardCharsets.UTF_8));
        when(storage.download(bad.getStoragePath())).thenThrow(new IllegalStateException("reset"));

        List<String> texts = new DocumentContentReader(storage).readAllOrNull(List.of(bad, good));

        assertThat(texts).containsExactly(null, "fine");
    }
}
