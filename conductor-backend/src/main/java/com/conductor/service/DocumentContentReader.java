package com.conductor.service;

import com.conductor.entity.Document;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Executor;
import java.util.concurrent.Executors;
import java.util.concurrent.Semaphore;

/**
 * The one place that knows where a Work Item document's text lives. A document saved since cloud storage became
 * the only copy has no text in its row: the row names an immutable object ({@code .../{documentId}/{contentHash}})
 * and the text is downloaded from it. A document saved before then still has its text in the row (and maybe a
 * stale object at a mutable path): the row text is returned, and the document's next save moves it to storage.
 *
 * <p>Never call this inside a row lock. A download in a read-only or comment transaction costs a connection for
 * its duration; callers that can, read the row first and download outside any transaction.
 */
@Component
public class DocumentContentReader {

    private static final Logger LOG = LoggerFactory.getLogger(DocumentContentReader.class);

    /** Downloads of one batch run side by side on virtual threads. {@link #readAllOrNull} (the background snapshot path) never has more than this many going at once, so it cannot crowd out an interactive read; {@link #readAll} is uncapped. */
    private static final int MAX_CONCURRENT_DOWNLOADS = 4;
    private static final Executor PARALLEL = Executors.newVirtualThreadPerTaskExecutor();
    private static final Semaphore DOWNLOAD_SLOTS = new Semaphore(MAX_CONCURRENT_DOWNLOADS);

    private final StorageService storageService;

    public DocumentContentReader(StorageService storageService) {
        this.storageService = storageService;
    }

    /** True when the row's storage path is the hash-named object of its current version. */
    public static boolean isVersioned(Document document) {
        return document.getStoragePath() != null
                && document.getContentHash() != null
                && document.getStoragePath().endsWith("/" + document.getContentHash());
    }

    /**
     * The document's text, or null when it has none. A row that still holds text answers from the row. A row
     * with no text whose storage path is not a hash-named object is a document saved before cloud storage became
     * the only copy and saved without content: it never had an object worth reading, so it is null, as it always
     * was. A hash-named object that is missing throws {@link DocumentContentMissingException}; one that does not
     * hash to the row's hash throws {@link DocumentContentCorruptException} and is never returned.
     */
    public String read(Document document) {
        if (document.getContent() != null) {
            return document.getContent();
        }
        if (!isVersioned(document)) {
            return null;
        }
        return readObject(document.getId(), document.getStoragePath(), document.getContentHash());
    }

    /**
     * Downloads the object at {@code path} and returns its text, which must hash to {@code expectedHash}. The path
     * need not be hash-named: a version made before storage became immutable may still point at a mutable object.
     * Missing throws {@link DocumentContentMissingException}; bytes that do not hash to {@code expectedHash} throw
     * {@link DocumentContentCorruptException} and are never returned. {@code ownerId} only names the row in errors.
     */
    public String readObject(String ownerId, String path, String expectedHash) {
        byte[] bytes;
        try {
            bytes = storageService.download(path);
        } catch (RuntimeException e) {
            if (!isNotFound(e)) {
                throw e;
            }
            LOG.error("Document {} points at {} but the object is missing", ownerId, path);
            throw new DocumentContentMissingException(ownerId, path, e);
        }
        // The bytes must hash to the version's hash; anything else is never served.
        String actual = DocumentContent.sha256HexOf(bytes);
        if (!actual.equals(expectedHash)) {
            LOG.error("Document {} object {} does not match its hash: row has {}, object hashes to {}",
                    ownerId, path, expectedHash, actual);
            throw new DocumentContentCorruptException(ownerId, path);
        }
        return new String(bytes, StandardCharsets.UTF_8);
    }

    /** Several documents' text at once, downloaded in parallel; same order as {@code documents}, null for no text. */
    public List<String> readAll(List<Document> documents) {
        List<CompletableFuture<String>> pending = documents.stream()
                .map(document -> CompletableFuture.supplyAsync(() -> read(document), PARALLEL))
                .toList();
        List<String> texts = new ArrayList<>(documents.size());
        RuntimeException failure = null;
        for (CompletableFuture<String> future : pending) {
            try {
                texts.add(future.get());
            } catch (ExecutionException e) {
                failure = failure != null ? failure
                        : e.getCause() instanceof RuntimeException r ? r : new IllegalStateException(e.getCause());
                texts.add(null);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new IllegalStateException(e);
            }
        }
        if (failure != null) {
            throw failure;
        }
        return texts;
    }

    /**
     * As {@link #readAll}, but a document that cannot be read comes back as null and a warning names its id (never
     * its text), instead of failing the batch.
     */
    public List<String> readAllOrNull(List<Document> documents) {
        List<CompletableFuture<String>> pending = documents.stream()
                .map(document -> CompletableFuture.supplyAsync(() -> readOrNull(document), PARALLEL))
                .toList();
        return pending.stream().map(CompletableFuture::join).toList();
    }

    private String readOrNull(Document document) {
        try {
            return readWithinLimit(document);
        } catch (RuntimeException e) {
            LOG.warn("Document {} text is unavailable ({}); continuing without it", document.getId(),
                    e.getClass().getSimpleName());
            return null;
        }
    }

    private String readWithinLimit(Document document) {
        DOWNLOAD_SLOTS.acquireUninterruptibly();
        try {
            return read(document);
        } finally {
            DOWNLOAD_SLOTS.release();
        }
    }

    public static boolean isNotFound(RuntimeException e) {
        if (e instanceof jakarta.persistence.EntityNotFoundException) {
            return true;
        }
        return e instanceof com.google.cloud.storage.StorageException s && s.getCode() == 404;
    }
}
