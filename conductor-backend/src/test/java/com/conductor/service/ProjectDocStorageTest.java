package com.conductor.service;

import com.conductor.entity.DocVersion;
import com.conductor.entity.MemberRole;
import com.conductor.entity.Project;
import com.conductor.entity.ProjectDoc;
import com.conductor.entity.ProjectMember;
import com.conductor.entity.User;
import com.conductor.exception.DocumentConflictException;
import com.conductor.exception.PreconditionRequiredException;
import com.conductor.repository.DocVersionRepository;
import com.conductor.repository.ProjectDocRepository;
import com.conductor.repository.ProjectMemberRepository;
import com.conductor.repository.ProjectRepository;
import com.conductor.repository.UserRepository;
import com.conductor.search.SearchIndexReconciler;
import com.conductor.service.view.CommentAnchor;
import com.conductor.support.AbstractNoneWebIntegrationTest;
import com.conductor.support.InMemoryStorageService;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.util.AopTestUtils;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/**
 * COND-149: Project Doc text lives in cloud storage as hash-named objects; rows hold a pointer. Real Postgres, an
 * in-memory bucket swapped into the services for the test. Not transactional: each write really commits, so the
 * "no version on a refused or failed save" cases observe committed state.
 */
class ProjectDocStorageTest extends AbstractNoneWebIntegrationTest {

    @Autowired private ProjectDocService docService;
    @Autowired private DocVersionService versionService;
    @Autowired private CommentService commentService;
    @Autowired private DocumentContentReader documentContentReader;
    @Autowired private SearchIndexReconciler reconciler;
    @Autowired private ProjectDocRepository docRepository;
    @Autowired private DocVersionRepository versionRepository;
    @Autowired private ProjectRepository projectRepository;
    @Autowired private ProjectMemberRepository memberRepository;
    @Autowired private UserRepository userRepository;
    @Autowired private JdbcTemplate jdbc;

    /** Remembers whether any storage call ran inside a database transaction. */
    private static final class WatchedBucket extends InMemoryStorageService {
        final List<String> callsInTransaction = new ArrayList<>();

        private void watch(String call) {
            if (TransactionSynchronizationManager.isActualTransactionActive()) {
                callsInTransaction.add(call);
            }
        }

        @Override public void uploadIfAbsent(String path, byte[] content, String contentType) {
            watch("uploadIfAbsent");
            super.uploadIfAbsent(path, content, contentType);
        }

        @Override public byte[] download(String path) {
            watch("download");
            return super.download(path);
        }

        @Override public void delete(String path) {
            watch("delete");
            super.delete(path);
        }
    }

    private final WatchedBucket bucket = new WatchedBucket();
    private ProjectDocService target;
    private Object realStorage;
    private Object realReaderStorage;
    private Object realSecurity;
    private Object realRowCopy;
    private ProjectSecurityService security;
    private String projectId;
    private User user;
    private ProjectActor human;

    @BeforeEach
    void setUp() {
        target = AopTestUtils.getUltimateTargetObject(docService);
        realStorage = ReflectionTestUtils.getField(target, "storageService");
        realReaderStorage = ReflectionTestUtils.getField(documentContentReader, "storageService");
        realSecurity = ReflectionTestUtils.getField(target, "projectSecurityService");
        realRowCopy = ReflectionTestUtils.getField(target, "rowCopyEnabled");
        security = mock(ProjectSecurityService.class);
        when(security.credentialType()).thenReturn("JWT_COOKIE");
        ReflectionTestUtils.setField(target, "storageService", bucket);
        ReflectionTestUtils.setField(documentContentReader, "storageService", bucket);
        ReflectionTestUtils.setField(target, "projectSecurityService", security);

        user = new User();
        user.setFirebaseUid("uid-" + UUID.randomUUID());
        user.setEmail("pds-" + UUID.randomUUID() + "@example.com");
        user.setName("Dee Author");
        userRepository.save(user);
        Project project = new Project();
        project.setName("Doc storage");
        project.setKey("DS" + UUID.randomUUID().toString().substring(0, 6).toUpperCase());
        project.setCreatedBy(user);
        projectId = projectRepository.save(project).getId();
        ProjectMember member = new ProjectMember();
        member.setProject(project);
        member.setUser(user);
        member.setRoles(Set.of(MemberRole.ADMIN));
        memberRepository.save(member);
        human = ProjectActor.of(user);
    }

    @AfterEach
    void restore() {
        ReflectionTestUtils.setField(target, "storageService", realStorage);
        ReflectionTestUtils.setField(documentContentReader, "storageService", realReaderStorage);
        ReflectionTestUtils.setField(target, "projectSecurityService", realSecurity);
        ReflectionTestUtils.setField(target, "rowCopyEnabled", realRowCopy);
    }

    private void rowCopy(boolean on) {
        ReflectionTestUtils.setField(target, "rowCopyEnabled", on);
    }

    private ProjectDoc create(String title, String content) {
        return docService.createDoc(projectId, null, title, content, human);
    }

    private ProjectDoc fresh(String docId) {
        return docService.getDoc(projectId, docId);
    }

    private String hashOf(String docId) {
        return ProjectDocService.contentHash(fresh(docId));
    }

    private List<Map<String, Object>> versions(String docId) {
        return jdbc.queryForList("SELECT * FROM doc_versions WHERE doc_id = ? ORDER BY version_number DESC", docId);
    }

    private static String pathOf(String projectId, String docId, String text) {
        return projectId + "/docs/" + docId + "/" + DocumentContent.sha256Hex(text);
    }

    // ---- TP-48 ----

    @Test
    void withRowCopyOffNeitherTheDocNorItsVersionHoldsTheTextAndItReadsBackWithTheSameHash() {
        rowCopy(false);
        String signed = "https://storage.googleapis.com/b/projects/" + projectId
                + "/docs/some-doc/images/a.png?X-Goog-Signature=abc";
        ProjectDoc doc = create("Cold", "# Cold\n\nStored only in the bucket, ünïcode.\n\n![a](" + signed + ")\n");
        String stored = "# Cold\n\nStored only in the bucket, ünïcode.\n\n![a](conductor-image:projects/" + projectId
                + "/docs/some-doc/images/a.png)\n";

        ProjectDoc saved = docService.updateDoc(projectId, doc.getId(), stored + "More.\n", human, hashOf(doc.getId()));
        String text = stored + "More.\n";

        Map<String, Object> row = jdbc.queryForMap("SELECT * FROM project_docs WHERE id = ?", doc.getId());
        assertThat(row.get("content")).isNull();
        assertThat(row.get("content_hash")).isEqualTo(DocumentContent.sha256Hex(text));
        assertThat(row.get("storage_path")).isEqualTo(pathOf(projectId, doc.getId(), text));
        assertThat(row.get("size_bytes")).isEqualTo((long) text.getBytes(StandardCharsets.UTF_8).length);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM doc_versions WHERE doc_id = ? AND content IS NOT NULL",
                Integer.class, doc.getId())).isZero();
        assertThat(versions(doc.getId())).extracting(v -> v.get("storage_path")).containsExactly(
                pathOf(projectId, doc.getId(), text), pathOf(projectId, doc.getId(), stored));
        // The signed URL never reaches storage: the object holds the stable marker.
        assertThat(new String(bucket.objects.get(pathOf(projectId, doc.getId(), stored)), StandardCharsets.UTF_8))
                .isEqualTo(stored).doesNotContain("X-Goog-Signature");

        ProjectDoc read = fresh(doc.getId());
        assertThat(docService.readContent(read)).isEqualTo(text);
        assertThat(ProjectDocService.contentHash(read)).isEqualTo(DocumentContent.sha256Hex(text));
        assertThat(saved.getContentHash()).isEqualTo(DocumentContent.sha256Hex(text));
        assertThat(bucket.objects.get(read.getStoragePath())).isEqualTo(text.getBytes(StandardCharsets.UTF_8));
        DocVersion newest = versionRepository.findTopByDocIdOrderByVersionNumberDesc(doc.getId()).orElseThrow();
        assertThat(docService.readContent(newest)).isEqualTo(text);
    }

    @Test
    void withRowCopyOnTheRowAndVersionTextEqualTheStoredObject() {
        rowCopy(true);
        ProjectDoc doc = create("Warm", "Copied into the row too.");
        docService.updateDoc(projectId, doc.getId(), "Second.", human, hashOf(doc.getId()));

        ProjectDoc read = fresh(doc.getId());
        assertThat(read.getContent()).isEqualTo("Second.");
        assertThat(new String(bucket.objects.get(read.getStoragePath()), StandardCharsets.UTF_8)).isEqualTo("Second.");
        assertThat(jdbc.queryForList("SELECT content FROM doc_versions WHERE doc_id = ? ORDER BY version_number",
                String.class, doc.getId())).containsExactly("Copied into the row too.", "Second.");
        assertThat(docService.readContent(read)).isEqualTo("Second.");
    }

    @Test
    void aDocSavedBeforeStorageStaysReadableFromItsRowAndItsNextSaveContinuesTheNumbers() {
        String docId = UUID.randomUUID().toString();
        jdbc.update("INSERT INTO project_docs (id, project_id, title, content, created_by, updated_by) VALUES (?, ?, 'Old', 'old text', ?, ?)",
                docId, projectId, user.getId(), user.getId());
        jdbc.update("INSERT INTO doc_versions (doc_id, version_number, content, author_id) VALUES (?, 1, 'older', ?)", docId, user.getId());
        jdbc.update("INSERT INTO doc_versions (doc_id, version_number, content, author_id) VALUES (?, 2, 'old text', ?)", docId, user.getId());

        assertThat(docService.readContent(fresh(docId))).isEqualTo("old text");
        assertThat(ProjectDocService.contentHash(fresh(docId))).isEqualTo(DocumentContent.sha256Hex("old text"));
        assertThat(bucket.objects).isEmpty();

        docService.updateDoc(projectId, docId, "new text", human, DocumentContent.sha256Hex("old text"));

        assertThat(versions(docId)).extracting(v -> v.get("version_number")).containsExactly(3, 2, 1);
        assertThat(docService.readContent(fresh(docId))).isEqualTo("new text");
    }

    @Test
    void aDocTheOlderReleaseRewroteIsReadAndHashedFromItsRowText() {
        rowCopy(true);
        ProjectDoc doc = create("Rolled back", "written by the new release");
        jdbc.update("UPDATE project_docs SET content = 'rewritten by the older release' WHERE id = ?", doc.getId());

        assertThat(docService.readContent(fresh(doc.getId()))).isEqualTo("rewritten by the older release");
        assertThat(hashOf(doc.getId())).isEqualTo(DocumentContent.sha256Hex("rewritten by the older release"));
        docService.updateDoc(projectId, doc.getId(), "saved again", human,
                DocumentContent.sha256Hex("rewritten by the older release"));
        assertThat(docService.readContent(fresh(doc.getId()))).isEqualTo("saved again");
    }

    // ---- TP-49 ----

    @Test
    void aMissingContentFileFailsTheReadAndNeverReturnsOtherText() {
        rowCopy(false);
        ProjectDoc doc = create("Gone", "the text");
        docService.updateDoc(projectId, doc.getId(), "the newer text", human, hashOf(doc.getId()));
        DocVersion first = versionRepository.findByDocIdOrderByVersionNumberDesc(doc.getId()).get(1);
        bucket.objects.clear();

        assertThatThrownBy(() -> docService.readContent(fresh(doc.getId())))
                .isInstanceOf(DocumentContentMissingException.class);
        assertThatThrownBy(() -> docService.readContent(first)).isInstanceOf(DocumentContentMissingException.class);
        assertThatThrownBy(() -> versionService.restoreVersion(projectId, doc.getId(), first.getId(), human))
                .isInstanceOf(DocumentContentMissingException.class);
        assertThat(versions(doc.getId())).hasSize(2);
    }

    @Test
    void aContentFileThatDoesNotMatchItsHashFailsTheReadAndIsNeverServed() {
        rowCopy(false);
        ProjectDoc doc = create("Tampered", "the real text");
        String path = fresh(doc.getId()).getStoragePath();
        bucket.objects.put(path, "someone else's text".getBytes(StandardCharsets.UTF_8));
        DocVersion version = versionRepository.findTopByDocIdOrderByVersionNumberDesc(doc.getId()).orElseThrow();

        assertThatThrownBy(() -> docService.readContent(fresh(doc.getId())))
                .isInstanceOf(DocumentContentCorruptException.class);
        assertThatThrownBy(() -> docService.readContent(version)).isInstanceOf(DocumentContentCorruptException.class);
        assertThat(docService.readContentOrEmpty(fresh(doc.getId()))).isEmpty();
    }

    // ---- TP-50 ----

    @Test
    void savesByAPersonAnAgentAndAnAcceptedSuggestionAreThreeVersionsEachWithAuthorSourceTimeAndSize() {
        rowCopy(false);
        ProjectDoc doc = create("History", "alpha beta gamma");
        String docId = doc.getId();
        jdbc.update("DELETE FROM doc_versions WHERE doc_id = ?", docId);
        jdbc.update("INSERT INTO doc_versions (doc_id, version_number, content, author_id) VALUES (?, 1, 'x', ?)", docId, user.getId());
        jdbc.update("INSERT INTO doc_versions (doc_id, version_number, content, author_id) VALUES (?, 2, 'y', ?)", docId, user.getId());

        // A person in the web app.
        docService.updateDoc(projectId, docId, "alpha beta gamma web", human, hashOf(docId));
        // An agent through MCP (a run token).
        when(security.credentialType()).thenReturn("RUN_TOKEN");
        docService.updateDoc(projectId, docId, "alpha beta gamma agent", ProjectActor.agent("Agent (run a1b2)"), hashOf(docId));
        // An accepted suggestion, through the real accept path.
        when(security.credentialType()).thenReturn("JWT_COOKIE");
        commentService.createThread(projectId, new CommentTarget.ProjectDoc(docId), "swap it",
                null, new CommentAnchor("agent", "gamma ", null, null, null), null, "suggested", human);
        String commentId = jdbc.queryForObject("SELECT id FROM comments WHERE project_doc_id = ?", String.class, docId);
        commentService.decideSuggestion(projectId, commentId, true, human);

        List<Map<String, Object>> versions = versions(docId);
        assertThat(versions).extracting(v -> v.get("version_number")).containsExactly(5, 4, 3, 2, 1);
        assertThat(versions.subList(0, 3)).extracting(v -> v.get("source"))
                .containsExactly("suggestion", "agent", "web");
        assertThat(versions.subList(0, 3)).extracting(v -> v.get("size_bytes")).containsExactly(
                (long) "alpha beta gamma suggested".length(), (long) "alpha beta gamma agent".length(),
                (long) "alpha beta gamma web".length());
        assertThat(versions.get(0).get("author_id")).isEqualTo(user.getId());
        assertThat(versions.get(2).get("author_id")).isEqualTo(user.getId());
        assertThat(versions.get(1).get("author_id")).isNull();
        assertThat(versions.get(1).get("author_label")).isEqualTo("Agent (run a1b2)");
        assertThat(versions).allSatisfy(v -> assertThat(v.get("created_at")).isNotNull());
        assertThat(docService.readContent(fresh(docId))).isEqualTo("alpha beta gamma suggested");
        assertThat(jdbc.queryForObject("SELECT suggestion_status FROM comments WHERE id = ?", String.class, commentId))
                .isEqualTo("ACCEPTED");
    }

    @Test
    void restoringAnOldVersionRecordsANewVersionNamingItsSource() {
        rowCopy(false);
        ProjectDoc doc = create("Restore", "first");
        docService.updateDoc(projectId, doc.getId(), "second", human, hashOf(doc.getId()));
        DocVersion first = versionRepository.findByDocIdOrderByVersionNumberDesc(doc.getId()).get(1);

        ProjectDoc restored = versionService.restoreVersion(projectId, doc.getId(), first.getId(), human);

        assertThat(docService.readContent(restored)).isEqualTo("first");
        Map<String, Object> newest = versions(doc.getId()).get(0);
        assertThat(newest.get("version_number")).isEqualTo(3);
        assertThat(newest.get("source")).isEqualTo("restore");
        assertThat(newest.get("restored_from")).isEqualTo(1);
    }

    // ---- TP-51 ----

    @Test
    void aCheckboxToggleRecordsAVersionWithSourceWebOrAgent() {
        rowCopy(false);
        ProjectDoc doc = create("Tasks", "- [ ] one\n- [ ] two\n");

        docService.setTaskState(projectId, doc.getId(), 1, true, human);
        when(security.credentialType()).thenReturn("PROJECT_API_KEY");
        docService.setTaskState(projectId, doc.getId(), 2, true, ProjectActor.agent("Agent"));

        assertThat(docService.readContent(fresh(doc.getId()))).isEqualTo("- [x] one\n- [x] two\n");
        List<Map<String, Object>> versions = versions(doc.getId());
        assertThat(versions).extracting(v -> v.get("version_number")).containsExactly(3, 2, 1);
        assertThat(versions.subList(0, 2)).extracting(v -> v.get("source")).containsExactly("agent", "web");
        assertThat(bucket.callsInTransaction).isEmpty();
    }

    // ---- TP-86 ----

    @Test
    void anIdenticalSaveAddsNoVersionAndUploadsNothing() {
        rowCopy(false);
        ProjectDoc doc = create("Same", "unchanged text");
        int objects = bucket.objects.size();

        docService.updateDoc(projectId, doc.getId(), "unchanged text", human, hashOf(doc.getId()));
        docService.updateDoc(projectId, doc.getId(), "unchanged text", human);

        assertThat(versions(doc.getId())).hasSize(1);
        assertThat(bucket.objects).hasSize(objects);
    }

    @Test
    void aRefusedSaveAdds409Or428NoVersionAndUploadsNothing() {
        rowCopy(false);
        ProjectDoc doc = create("Refused", "base text");
        int objects = bucket.objects.size();

        assertThatThrownBy(() -> docService.updateDoc(projectId, doc.getId(), "mine", human,
                DocumentContent.sha256Hex("stale")))
                .isInstanceOf(DocumentConflictException.class);
        assertThatThrownBy(() -> docService.updateDoc(projectId, doc.getId(), "mine", human, null))
                .isInstanceOf(PreconditionRequiredException.class);

        assertThat(versions(doc.getId())).hasSize(1);
        assertThat(docService.readContent(fresh(doc.getId()))).isEqualTo("base text");
        assertThat(bucket.objects).hasSize(objects);
    }

    @Test
    void aSaveWhoseCommitFailsAddsNoVersionAndLeavesNoRowPointingAtAMissingObject() {
        rowCopy(false);
        ProjectDoc doc = create("Fails", "base text");
        int objects = bucket.objects.size();

        assertThatThrownBy(() -> docService.updateDoc(projectId, doc.getId(), "never saved", human,
                hashOf(doc.getId()), false,
                ProjectDocService.SaveOptions.suggestion(() -> { throw new IllegalStateException("commit fails"); })))
                .isInstanceOf(IllegalStateException.class);

        assertThat(versions(doc.getId())).hasSize(1);
        assertThat(docService.readContent(fresh(doc.getId()))).isEqualTo("base text");
        // COND-151: the failed save's object is left as an orphan (never deleted: that raced identical saves).
        assertThat(bucket.objects).hasSize(objects + 1);
        assertThat(bucket.objects.keySet()).containsAll(
                jdbc.queryForList("SELECT storage_path FROM doc_versions WHERE doc_id = ?", String.class, doc.getId()));
        assertThat(bucket.callsInTransaction).isEmpty();
    }

    @Test
    void aSuggestionOnADocWhoseTextIsOnlyInStorageDownloadsItBeforeTheTransactionOpens() {
        rowCopy(false);
        ProjectDoc doc = create("Cold comment", "alpha beta gamma");
        bucket.callsInTransaction.clear();

        commentService.createThread(projectId, new CommentTarget.ProjectDoc(doc.getId()), "swap it",
                null, new CommentAnchor("beta", null, null, null, null), null, "BETA", human);

        assertThat(jdbc.queryForObject("SELECT count(*) FROM comments WHERE project_doc_id = ?", Integer.class, doc.getId()))
                .isEqualTo(1);
        assertThat(bucket.callsInTransaction).as("no storage call while the comment's transaction is open").isEmpty();
    }

    // ---- search ----

    @Test
    void searchFindsADocSavedWithRowCopyOffAndStillFindsItAfterARenameAndAReconcile() {
        rowCopy(false);
        ProjectDoc doc = create("Findable", "The zanzibarquokka sentinel lives here.");

        assertThat(docService.searchDocs(projectId, "zanzibarquokka", 10)).extracting(ProjectDoc::getId)
                .containsExactly(doc.getId());

        docService.relocate(projectId, doc.getId(), "Renamed", null, false);
        jdbc.update("UPDATE project_docs SET updated_at = now() + interval '1 hour' WHERE id = ?", doc.getId());
        reconciler.run();

        List<ProjectDoc> hits = docService.searchDocs(projectId, "zanzibarquokka", 10);
        assertThat(hits).extracting(ProjectDoc::getId).containsExactly(doc.getId());
        assertThat(hits.get(0).getTitle()).isEqualTo("Renamed");
        assertThat(ProjectDocService.extractSnippet(docService.readContent(hits.get(0)), "zanzibarquokka"))
                .contains("zanzibarquokka");
    }

    @Test
    void noStorageCallRunsInsideADatabaseTransaction() {
        rowCopy(false);
        ProjectDoc doc = create("Tx", "- [ ] a\n");
        docService.updateDoc(projectId, doc.getId(), "- [ ] b\n", human, hashOf(doc.getId()));
        docService.setTaskState(projectId, doc.getId(), 1, true, human);
        DocVersion first = versionRepository.findByDocIdOrderByVersionNumberDesc(doc.getId()).get(2);
        versionService.restoreVersion(projectId, doc.getId(), first.getId(), human);
        docService.readContent(fresh(doc.getId()));

        assertThat(bucket.callsInTransaction).isEmpty();
        assertThat(bucket.objects).isNotEmpty();
    }
}
