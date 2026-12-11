package com.conductor.knowledge.signal;

import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import com.conductor.entity.Document;
import com.conductor.entity.Project;
import com.conductor.entity.ProjectSettings;
import com.conductor.entity.User;
import com.conductor.entity.WorkItem;
import com.conductor.knowledge.KnowledgeSource;
import com.conductor.knowledge.KnowledgeSourceRepository;
import com.conductor.repository.DocumentRepository;
import com.conductor.repository.ProjectRepository;
import com.conductor.repository.ProjectSettingsRepository;
import com.conductor.repository.UserRepository;
import com.conductor.repository.WorkItemRepository;
import com.conductor.service.DocumentContent;
import com.conductor.service.DocumentContentReader;
import com.conductor.service.StorageService;
import com.conductor.signal.Signal;
import com.conductor.signal.SignalOrigin;
import com.conductor.signal.SignalTypes;
import com.conductor.support.AbstractNoneWebIntegrationTest;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.persistence.EntityNotFoundException;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/**
 * TP-141: the terminal-status knowledge snapshot of a Work Item whose documents live only in cloud storage. A
 * storage failure for one document never fails the status change that triggered it, a rolled-back status change
 * files nothing, and no download happens before the status change has committed.
 */
class KnowledgeSnapshotStorageIntegrationTest extends AbstractNoneWebIntegrationTest {

    private static final String BODY = "the spec text kept only in cloud storage";

    @Autowired KnowledgeSignalSink sink;
    @Autowired DocumentContentReader reader;
    @Autowired PlatformTransactionManager transactionManager;
    @Autowired KnowledgeSourceRepository sources;
    @Autowired ProjectRepository projectRepository;
    @Autowired ProjectSettingsRepository settingsRepository;
    @Autowired UserRepository userRepository;
    @Autowired WorkItemRepository workItemRepository;
    @Autowired DocumentRepository documentRepository;

    private final ObjectMapper json = new ObjectMapper();
    private StorageService storage;
    private StorageService realStorage;
    private final AtomicInteger downloads = new AtomicInteger();
    private ListAppender<ILoggingEvent> warnings;
    private Logger readerLogger;

    private String projectId;
    private WorkItem workItem;
    private Document document;

    @BeforeEach
    void setUp() {
        realStorage = (StorageService) ReflectionTestUtils.getField(reader, "storageService");
        storage = mock(StorageService.class);
        ReflectionTestUtils.setField(reader, "storageService", storage);
        readerLogger = (Logger) LoggerFactory.getLogger(DocumentContentReader.class);
        warnings = new ListAppender<>();
        warnings.start();
        readerLogger.addAppender(warnings);

        User creator = new User();
        creator.setFirebaseUid("uid-" + UUID.randomUUID());
        creator.setEmail(UUID.randomUUID() + "@example.com");
        creator.setName("Creator");
        creator = userRepository.save(creator);
        Project project = new Project();
        project.setName("Snapshot storage");
        project.setKey("SS" + UUID.randomUUID().toString().substring(0, 6).toUpperCase());
        project.setCreatedBy(creator);
        project = projectRepository.save(project);
        projectId = project.getId();
        ProjectSettings settings = new ProjectSettings();
        settings.setProjectId(projectId);
        settings.setKnowledgeEnabled(true);
        settingsRepository.save(settings);

        workItem = new WorkItem();
        workItem.setProject(project);
        workItem.setType("TASK");
        workItem.setTitle("Ship it");
        workItem.setCreatedBy(creator);
        workItem.setWorkflow("ENGINEERING");
        workItem.setWorkflowVersion(1);
        workItem.setCurrentStatus("IN_PROGRESS");
        workItem.setSequenceNumber(1);
        workItem = workItemRepository.save(workItem);

        document = new Document();
        document.setWorkItem(workItem);
        document.setFilename("spec.md");
        document.setContentType("text/markdown");
        String hash = DocumentContent.sha256Hex(BODY);
        document.setContentHash(hash);
        document.setStoragePath(projectId + "/issues/" + workItem.getId() + "/doc/" + hash);
        document = documentRepository.save(document);
    }

    @AfterEach
    void tearDown() {
        readerLogger.detachAppender(warnings);
        ReflectionTestUtils.setField(reader, "storageService", realStorage);
    }

    private void storeBody(byte[] bytes) {
        when(storage.download(document.getStoragePath())).thenAnswer(inv -> {
            downloads.incrementAndGet();
            return bytes;
        });
    }

    private void objectMissing() {
        when(storage.download(anyString())).thenAnswer(inv -> {
            downloads.incrementAndGet();
            throw new EntityNotFoundException("gone");
        });
    }

    /** A status change to DONE and the terminal signal for it, in one transaction, as WorkItemService does. */
    private int changeStatus(boolean rollBack) {
        AtomicInteger downloadsBeforeCommit = new AtomicInteger(-1);
        new TransactionTemplate(transactionManager).executeWithoutResult(status -> {
            WorkItem fresh = workItemRepository.findById(workItem.getId()).orElseThrow();
            fresh.setCurrentStatus("DONE");
            workItemRepository.save(fresh);
            sink.onSignal(terminalSignal());
            downloadsBeforeCommit.set(downloads.get());
            if (rollBack) {
                status.setRollbackOnly();
            }
        });
        return downloadsBeforeCommit.get();
    }

    private Signal terminalSignal() {
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("workItemId", workItem.getId());
        payload.put("fromStatus", "IN_PROGRESS");
        payload.put("toStatus", "DONE");
        payload.put("toStatusLabel", "Done");
        payload.put("toCategory", "terminal");
        payload.put("noun", "Issue");
        return Signal.of(SignalTypes.CONDUCTOR_WORK_ITEM_STATUS_CHANGED, projectId, null, Instant.now(), payload,
                new SignalOrigin("test", null));
    }

    private JsonNode filedPayload() throws Exception {
        List<KnowledgeSource> filed = sources.findAll().stream()
                .filter(s -> ("conductor:" + workItem.getId()).equals(s.getSourceRef())).toList();
        assertThat(filed).hasSize(1);
        return json.readTree(filed.get(0).getPayload());
    }

    private String persistedStatus() {
        return workItemRepository.findById(workItem.getId()).orElseThrow().getCurrentStatus();
    }

    @Test
    void aDocumentStoredOnlyInCloudStorageIsFiledWithItsText() throws Exception {
        storeBody(BODY.getBytes(StandardCharsets.UTF_8));

        int downloadsBeforeCommit = changeStatus(false);

        assertThat(persistedStatus()).isEqualTo("DONE");
        assertThat(downloadsBeforeCommit).as("no download while the status change is still open").isZero();
        assertThat(filedPayload().at("/documents/0/content").asText()).isEqualTo(BODY);
    }

    @Test
    void aMissingObjectDoesNotFailTheStatusChangeAndItsTextIsNull() throws Exception {
        objectMissing();

        changeStatus(false);

        assertThat(persistedStatus()).isEqualTo("DONE");
        JsonNode doc = filedPayload().at("/documents/0");
        assertThat(doc.get("filename").asText()).isEqualTo("spec.md");
        assertThat(doc.get("content").isNull()).isTrue();
        assertThat(warnings.list).anySatisfy(e -> {
            assertThat(e.getLevel().toString()).isEqualTo("WARN");
            assertThat(e.getFormattedMessage()).contains(document.getId());
        });
    }

    @Test
    void aCorruptObjectDoesNotFailTheStatusChangeAndItsTextIsNull() throws Exception {
        storeBody("not what the hash names".getBytes(StandardCharsets.UTF_8));

        changeStatus(false);

        assertThat(persistedStatus()).isEqualTo("DONE");
        assertThat(filedPayload().at("/documents/0/content").isNull()).isTrue();
        assertThat(warnings.list).anySatisfy(e -> assertThat(e.getFormattedMessage()).contains(document.getId()));
        assertThat(warnings.list).noneSatisfy(e -> assertThat(e.getFormattedMessage()).contains("not what the hash"));
    }

    @Test
    void anUnreachableStorageDoesNotFailTheStatusChange() throws Exception {
        when(storage.download(anyString())).thenThrow(new IllegalStateException("connection reset"));

        changeStatus(false);

        assertThat(persistedStatus()).isEqualTo("DONE");
        assertThat(filedPayload().at("/documents/0/content").isNull()).isTrue();
    }

    @Test
    void aRolledBackStatusChangeFilesNothingAndDownloadsNothing() {
        storeBody(BODY.getBytes(StandardCharsets.UTF_8));

        changeStatus(true);

        assertThat(persistedStatus()).isEqualTo("IN_PROGRESS");
        assertThat(sources.findAll().stream().filter(s -> ("conductor:" + workItem.getId()).equals(s.getSourceRef())))
                .isEmpty();
        assertThat(downloads.get()).isZero();
        Mockito.verifyNoMoreInteractions(storage);
    }
}
