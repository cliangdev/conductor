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

    @Test
    @org.junit.jupiter.api.Timeout(30)
    void readAllIsNotThrottledWhileSnapshotDownloadsHoldEveryPermit() throws Exception {
        java.util.concurrent.CountDownLatch release = new java.util.concurrent.CountDownLatch(1);
        java.util.concurrent.CountDownLatch started = new java.util.concurrent.CountDownLatch(4);
        StorageService slow = mock(StorageService.class);
        when(slow.download(anyString())).thenAnswer(inv -> {
            started.countDown();
            release.await();
            return "text".getBytes(StandardCharsets.UTF_8);
        });
        List<Document> batch = new ArrayList<>();
        for (int i = 0; i < 4; i++) {
            batch.add(versioned("s" + i, "text"));
        }
        java.util.concurrent.CompletableFuture<List<String>> snapshot = java.util.concurrent.CompletableFuture
                .supplyAsync(() -> new DocumentContentReader(slow).readAllOrNull(batch));
        try {
            assertThat(started.await(5, java.util.concurrent.TimeUnit.SECONDS)).isTrue();
            StorageService fast = mock(StorageService.class);
            when(fast.download(anyString())).thenReturn("text".getBytes(StandardCharsets.UTF_8));
            List<String> interactive = java.util.concurrent.CompletableFuture
                    .supplyAsync(() -> new DocumentContentReader(fast).readAll(List.of(versioned("i", "text"))))
                    .get(3, java.util.concurrent.TimeUnit.SECONDS);

            assertThat(interactive).containsExactly("text");
        } finally {
            release.countDown();
        }
        assertThat(snapshot.get(5, java.util.concurrent.TimeUnit.SECONDS)).hasSize(4);
    }
}
