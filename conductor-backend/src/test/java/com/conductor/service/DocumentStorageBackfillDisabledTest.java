package com.conductor.service;

import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import com.conductor.repository.DocumentRepository;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.slf4j.LoggerFactory;
import org.springframework.transaction.PlatformTransactionManager;

import java.time.Duration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verifyNoInteractions;

/** COND-137: with the switch off the backfill is a no-op that says so in one INFO line. */
class DocumentStorageBackfillDisabledTest {

    private final DocumentRepository repository = mock(DocumentRepository.class);
    private final StorageService storage = mock(StorageService.class);
    private final PlatformTransactionManager tx = mock(PlatformTransactionManager.class);
    private final ListAppender<ILoggingEvent> logs = new ListAppender<>();
    private Logger logger;

    @BeforeEach
    void attach() {
        logger = (Logger) LoggerFactory.getLogger(DocumentStorageBackfill.class);
        logs.start();
        logger.addAppender(logs);
    }

    @AfterEach
    void detach() {
        logger.detachAppender(logs);
    }

    private DocumentStorageBackfill job(boolean enabled) {
        return new DocumentStorageBackfill(repository, storage, tx, enabled, 100, Duration.ofSeconds(20),
                System::nanoTime);
    }

    @Test
    void disabledRunTouchesNoRowsOrStorageAndLogsOneInfoLine() {
        job(false).run();
        job(false).run("some-project");

        verifyNoInteractions(repository, storage, tx);
        assertThat(logs.list).hasSize(2).allSatisfy(e -> {
            assertThat(e.getLevel().toString()).isEqualTo("INFO");
            assertThat(e.getFormattedMessage()).isEqualTo(
                    "document-storage-backfill: disabled (set conductor.documents.backfill.enabled=true to run)");
        });
    }

    @Test
    void enabledRunReadsCandidates() {
        job(true).run();

        org.mockito.Mockito.verify(repository).findBackfillCandidateIds(100);
    }
}
