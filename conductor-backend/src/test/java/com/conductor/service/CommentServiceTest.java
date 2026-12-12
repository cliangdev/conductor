package com.conductor.service;

import com.conductor.entity.Comment;
import com.conductor.entity.CommentReply;
import com.conductor.entity.Document;
import com.conductor.entity.WorkItem;
import com.conductor.entity.MemberRole;
import com.conductor.entity.Project;
import com.conductor.entity.ProjectMember;
import com.conductor.entity.User;
import com.conductor.exception.BusinessException;
import com.conductor.exception.ForbiddenException;
import com.conductor.repository.CommentReplyRepository;
import com.conductor.repository.CommentRepository;
import com.conductor.repository.DocumentRepository;
import com.conductor.repository.WorkItemRepository;
import com.conductor.repository.ProjectMemberRepository;
import com.conductor.service.view.CommentAnchor;
import com.conductor.service.view.CommentReplyView;
import com.conductor.service.view.CommentWithRepliesView;
import com.conductor.signal.Signal;
import com.conductor.signal.SignalBus;
import com.conductor.signal.SignalTypes;
import jakarta.persistence.EntityNotFoundException;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.nio.charset.StandardCharsets;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class CommentServiceTest {

    @Mock
    private org.springframework.transaction.PlatformTransactionManager transactionManager;

    @Mock
    private CommentRepository commentRepository;

    @Mock
    private CommentReplyRepository commentReplyRepository;

    @Mock
    private WorkItemRepository workItemRepository;

    @Mock
    private DocumentRepository documentRepository;

    @Mock
    private ProjectMemberRepository projectMemberRepository;

    @Mock
    private StorageService storageService;

    @Mock
    private SignalBus signalBus;

    @Mock
    private com.conductor.repository.ProjectRepository projectRepository;

    @Mock
    private ProjectSecurityService projectSecurityService;

    @Mock
    private com.conductor.repository.ProjectDocRepository projectDocRepository;

    @Mock
    private com.conductor.agent.AgentRepository agentRepository;

    @Mock
    private com.conductor.comment.MentionParser mentionParser;

    @Mock
    private com.conductor.comment.CommentSignals commentSignals;

    @Mock
    private com.conductor.comment.CommentAgentRequestService agentRequestService;

    @InjectMocks
    private CommentService commentService;

    private User author;
    private User otherUser;
    private Project project;
    private WorkItem workItem;
    private Document document;
    private Comment comment;

    @BeforeEach
    void setUp() {
        // Mentions pass through untouched unless a test says otherwise.
        lenient().when(mentionParser.parse(any(), any(), org.mockito.ArgumentMatchers.anyBoolean()))
                .thenAnswer(inv -> new com.conductor.comment.MentionParser.Parsed(inv.getArgument(1), List.of()));
        author = new User();
        author.setId("user-1");
        author.setEmail("author@example.com");
        author.setName("Author Name");

        otherUser = new User();
        otherUser.setId("user-2");
        otherUser.setEmail("other@example.com");
        otherUser.setName("Other User");

        project = new Project();
        project.setId("proj-1");
        project.setName("Test Project");
        project.setCreatedBy(author);
        project.setCreatedAt(OffsetDateTime.now());
        project.setUpdatedAt(OffsetDateTime.now());

        workItem = new WorkItem();
        workItem.setId("issue-1");
        workItem.setProject(project);
        workItem.setType("PRD");
        workItem.setTitle("Test Issue");
        workItem.setCurrentStatus("DRAFT");
        workItem.setCreatedBy(author);
        workItem.setCreatedAt(OffsetDateTime.now());
        workItem.setUpdatedAt(OffsetDateTime.now());

        document = new Document();
        document.setId("doc-1");
        document.setWorkItem(workItem);
        document.setFilename("spec.md");
        document.setContentType("text/markdown");
        document.setStoragePath("proj-1/issues/issue-1/doc-1/spec.md");
        document.setCreatedAt(OffsetDateTime.now());
        document.setUpdatedAt(OffsetDateTime.now());

        comment = new Comment();
        comment.setId("comment-1");
        comment.setWorkItem(workItem);
        comment.setDocument(document);
        comment.setAuthor(author);
        comment.setContent("This needs work");
        comment.setLineNumber(42);
        comment.setCreatedAt(OffsetDateTime.now());
        comment.setUpdatedAt(OffsetDateTime.now());

        // author is a project member by default; lenient to avoid UnnecessaryStubbing in read-only tests
        lenient().when(projectMemberRepository.existsByProjectIdAndUserId("proj-1", "user-1")).thenReturn(true);
        lenient().when(projectMemberRepository.existsByProjectIdAndUserId("proj-1", "user-2")).thenReturn(true);
        lenient().when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(workItem));
        lenient().when(commentRepository.findDocumentFilenames(org.mockito.ArgumentMatchers.anyCollection()))
                .thenReturn(java.util.Collections.singletonList(new Object[]{document.getId(), document.getFilename(), document.getContentHash()}));
    }

    @Test
    void createCommentWithLineNumberSucceeds() {
        String docContent = "line one\nline two\nline three";
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(workItem));
        when(documentRepository.findByIdAndWorkItemIdAndDeletedAtIsNull("doc-1", "issue-1")).thenReturn(Optional.of(document));
        document.setContent(docContent);
        when(commentRepository.save(any(Comment.class))).thenAnswer(inv -> {
            Comment c = inv.getArgument(0);
            if (c.getId() == null) c.setId("new-comment-id");
            if (c.getCreatedAt() == null) c.setCreatedAt(OffsetDateTime.now());
            if (c.getUpdatedAt() == null) c.setUpdatedAt(OffsetDateTime.now());
            return c;
        });

        Comment response = commentService.createComment("proj-1", "issue-1", "doc-1", "Looks good", 2, null, null, ProjectActor.of(author)).comment();

        assertThat(response.getLineNumber()).isEqualTo(2);
        assertThat(response.getContent()).isEqualTo("Looks good");
        assertThat(response.getAuthor().getId()).isEqualTo("user-1");
    }

    @Test
    void createCommentPersistsQuotedTextFromDocumentLine() {
        String docContent = "# Introduction\nThis is the summary\nMore details here";
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(workItem));
        when(documentRepository.findByIdAndWorkItemIdAndDeletedAtIsNull("doc-1", "issue-1")).thenReturn(Optional.of(document));
        document.setContent(docContent);
        when(commentRepository.save(any(Comment.class))).thenAnswer(inv -> {
            Comment c = inv.getArgument(0);
            if (c.getId() == null) c.setId("new-comment-id");
            if (c.getCreatedAt() == null) c.setCreatedAt(OffsetDateTime.now());
            if (c.getUpdatedAt() == null) c.setUpdatedAt(OffsetDateTime.now());
            return c;
        });

        commentService.createComment("proj-1", "issue-1", "doc-1", "Needs clarification", 2, null, null, ProjectActor.of(author));

        ArgumentCaptor<Comment> captor = ArgumentCaptor.forClass(Comment.class);
        verify(commentRepository).save(captor.capture());
        assertThat(captor.getValue().getQuotedText()).isEqualTo("This is the summary");
    }

    @Test
    void createCommentQuotedTextFirstLine() {
        String docContent = "First line\nSecond line";
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(workItem));
        when(documentRepository.findByIdAndWorkItemIdAndDeletedAtIsNull("doc-1", "issue-1")).thenReturn(Optional.of(document));
        document.setContent(docContent);
        when(commentRepository.save(any(Comment.class))).thenAnswer(inv -> {
            Comment c = inv.getArgument(0);
            if (c.getId() == null) c.setId("new-comment-id");
            if (c.getCreatedAt() == null) c.setCreatedAt(OffsetDateTime.now());
            if (c.getUpdatedAt() == null) c.setUpdatedAt(OffsetDateTime.now());
            return c;
        });

        commentService.createComment("proj-1", "issue-1", "doc-1", "Comment on first line", 1, null, null, ProjectActor.of(author));

        ArgumentCaptor<Comment> captor = ArgumentCaptor.forClass(Comment.class);
        verify(commentRepository).save(captor.capture());
        assertThat(captor.getValue().getQuotedText()).isEqualTo("First line");
    }

    @Test
    void createCommentQuotedTextOutOfBoundsReturnsEmpty() {
        String docContent = "Only one line";
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(workItem));
        when(documentRepository.findByIdAndWorkItemIdAndDeletedAtIsNull("doc-1", "issue-1")).thenReturn(Optional.of(document));
        document.setContent(docContent);
        when(commentRepository.save(any(Comment.class))).thenAnswer(inv -> {
            Comment c = inv.getArgument(0);
            if (c.getId() == null) c.setId("new-comment-id");
            if (c.getCreatedAt() == null) c.setCreatedAt(OffsetDateTime.now());
            if (c.getUpdatedAt() == null) c.setUpdatedAt(OffsetDateTime.now());
            return c;
        });

        commentService.createComment("proj-1", "issue-1", "doc-1", "Comment on line 99", 99, null, null, ProjectActor.of(author));

        ArgumentCaptor<Comment> captor = ArgumentCaptor.forClass(Comment.class);
        verify(commentRepository).save(captor.capture());
        assertThat(captor.getValue().getQuotedText()).isEqualTo("");
    }

    @Test
    void createCommentDocumentWithNoStoragePathReturnsEmptyQuotedText() {
        document.setStoragePath(null);
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(workItem));
        when(documentRepository.findByIdAndWorkItemIdAndDeletedAtIsNull("doc-1", "issue-1")).thenReturn(Optional.of(document));
        when(commentRepository.save(any(Comment.class))).thenAnswer(inv -> {
            Comment c = inv.getArgument(0);
            if (c.getId() == null) c.setId("new-comment-id");
            if (c.getCreatedAt() == null) c.setCreatedAt(OffsetDateTime.now());
            if (c.getUpdatedAt() == null) c.setUpdatedAt(OffsetDateTime.now());
            return c;
        });

        commentService.createComment("proj-1", "issue-1", "doc-1", "Comment", 1, null, null, ProjectActor.of(author));

        ArgumentCaptor<Comment> captor = ArgumentCaptor.forClass(Comment.class);
        verify(commentRepository).save(captor.capture());
        assertThat(captor.getValue().getQuotedText()).isEqualTo("");
    }

    // --- anchors (HTML documents) ---

    private static final CommentAnchor ANCHOR =
            new CommentAnchor("20 of 26", "funnel: ", " signed up", "funnel", "Funnel");

    private void givenHtmlDocument(String content) {
        document.setFilename("prd.html");
        document.setContentType("text/html");
        document.setContent(content);
        document.setContentHash(DocumentContent.sha256Hex(content));
        when(documentRepository.findByIdAndWorkItemIdAndDeletedAtIsNull("doc-1", "issue-1")).thenReturn(Optional.of(document));
    }

    private void givenMarkdownDocument(String content) {
        document.setContent(content);
        document.setContentHash(DocumentContent.sha256Hex(content));
        when(documentRepository.findByIdAndWorkItemIdAndDeletedAtIsNull("doc-1", "issue-1")).thenReturn(Optional.of(document));
    }

    private void givenSaveAssignsIds() {
        when(commentRepository.save(any(Comment.class))).thenAnswer(inv -> {
            Comment c = inv.getArgument(0);
            if (c.getId() == null) c.setId("new-comment-id");
            if (c.getCreatedAt() == null) c.setCreatedAt(OffsetDateTime.now());
            if (c.getUpdatedAt() == null) c.setUpdatedAt(OffsetDateTime.now());
            return c;
        });
    }

    @Test
    void createCommentMissingLineNumberOnMarkdownThrowsBusinessException() {
        givenMarkdownDocument("# Spec");

        assertThatThrownBy(() -> commentService.createComment(
                "proj-1", "issue-1", "doc-1", "Missing lineNumber", null, null, null, ProjectActor.of(author)))
                .isInstanceOf(BusinessException.class)
                .hasMessageContaining("lineNumber");
        verify(commentRepository, never()).save(any());
    }

    @Test
    void createCommentWithAnchorOnMarkdownIsRejected() {
        givenMarkdownDocument("# Spec");

        assertThatThrownBy(() -> commentService.createComment(
                "proj-1", "issue-1", "doc-1", "Anchored", null, ANCHOR, null, ProjectActor.of(author)))
                .isInstanceOf(BusinessException.class)
                .hasMessageContaining("anchor");
        verify(commentRepository, never()).save(any());
    }

    @Test
    void createCommentWithBothLineNumberAndAnchorOnMarkdownIsRejected() {
        givenMarkdownDocument("# Spec");

        assertThatThrownBy(() -> commentService.createComment(
                "proj-1", "issue-1", "doc-1", "Both", 1, ANCHOR, null, ProjectActor.of(author)))
                .isInstanceOf(BusinessException.class);
        verify(commentRepository, never()).save(any());
    }

    @Test
    void createCommentWithLineNumberOnHtmlIsRejected() {
        givenHtmlDocument("<p>20 of 26</p>");

        assertThatThrownBy(() -> commentService.createComment(
                "proj-1", "issue-1", "doc-1", "Old client", 3, null, null, ProjectActor.of(author)))
                .isInstanceOf(BusinessException.class)
                .hasMessageContaining("lineNumber");
        verify(commentRepository, never()).save(any());
    }

    @Test
    void createCommentWithLineNumberAndAnchorOnHtmlIsRejected() {
        givenHtmlDocument("<p>20 of 26</p>");

        assertThatThrownBy(() -> commentService.createComment(
                "proj-1", "issue-1", "doc-1", "Both", 3, ANCHOR, null, ProjectActor.of(author)))
                .isInstanceOf(BusinessException.class)
                .hasMessageContaining("lineNumber");
        verify(commentRepository, never()).save(any());
    }

    @Test
    void createCommentWithNeitherOnHtmlIsRejected() {
        givenHtmlDocument("<p>20 of 26</p>");

        assertThatThrownBy(() -> commentService.createComment(
                "proj-1", "issue-1", "doc-1", "Nothing", null, null, null, ProjectActor.of(author)))
                .isInstanceOf(BusinessException.class)
                .hasMessageContaining("anchor");
        verify(commentRepository, never()).save(any());
    }

    @Test
    void createCommentOnHtmlDetectedByFilenameWhenContentTypeIsMarkdown() {
        // A CLI that mislabels mockup.html as text/markdown still gets an HTML document.
        givenHtmlDocument("<p>20 of 26</p>");
        document.setContentType("text/markdown");
        document.setFilename("Mockup.HTM");

        assertThatThrownBy(() -> commentService.createComment(
                "proj-1", "issue-1", "doc-1", "Old client", 3, null, null, ProjectActor.of(author)))
                .isInstanceOf(BusinessException.class);
    }

    @Test
    void createCommentWithAnchorOnHtmlStoresAnchorAndQuotesTheSelection() {
        givenHtmlDocument("<p>20 of 26</p>");
        givenSaveAssignsIds();

        Comment created = commentService.createComment(
                "proj-1", "issue-1", "doc-1", "Check this number", null, ANCHOR, null, ProjectActor.of(author)).comment();

        assertThat(created.getQuotedText()).isEqualTo("20 of 26");
        assertThat(created.getAnchorExact()).isEqualTo("20 of 26");
        assertThat(created.getAnchorPrefix()).isEqualTo("funnel: ");
        assertThat(created.getAnchorSuffix()).isEqualTo(" signed up");
        assertThat(created.getAnchorSectionId()).isEqualTo("funnel");
        assertThat(created.getAnchorSectionTitle()).isEqualTo("Funnel");
        assertThat(created.getLineNumber()).isZero();
        assertThat(created.isOutdatedAgainst(document.getContentHash())).isFalse();
        assertThat(CommentService.toAnchor(created)).isEqualTo(ANCHOR);
    }

    @Test
    void createCommentStampsDocumentHashOnAnchoredComment() {
        givenHtmlDocument("<p>20 of 26</p>");
        givenSaveAssignsIds();

        Comment created = commentService.createComment(
                "proj-1", "issue-1", "doc-1", "Hash me", null, ANCHOR, null, ProjectActor.of(author)).comment();

        assertThat(created.getDocumentHash()).isEqualTo(DocumentContent.sha256Hex("<p>20 of 26</p>"));
    }

    @Test
    void createLineCommentStampsDocumentHashAndHasNoAnchor() {
        givenMarkdownDocument("line one\nline two");
        givenSaveAssignsIds();

        Comment created = commentService.createComment(
                "proj-1", "issue-1", "doc-1", "Line comment", 2, null, null, ProjectActor.of(author)).comment();

        assertThat(created.getDocumentHash()).isEqualTo(DocumentContent.sha256Hex("line one\nline two"));
        assertThat(created.getAnchorExact()).isNull();
        assertThat(CommentService.toAnchor(created)).isNull();
        assertThat(created.getQuotedText()).isEqualTo("line two");
    }

    @Test
    void createCommentOnDocumentWithoutHashLeavesDocumentHashNull() {
        document.setContent(null);
        when(documentRepository.findByIdAndWorkItemIdAndDeletedAtIsNull("doc-1", "issue-1")).thenReturn(Optional.of(document));
        givenSaveAssignsIds();

        Comment created = commentService.createComment(
                "proj-1", "issue-1", "doc-1", "No content", 1, null, null, ProjectActor.of(author)).comment();

        assertThat(created.getDocumentHash()).isNull();
    }

    // --- outdated ---

    @Test
    void listCommentsReportsOutdatedWhenDocumentChangedSinceTheComment() {
        comment.setAnchorExact("20 of 26");
        comment.setDocumentHash("old-hash");
        document.setContentHash("new-hash");
        stubListWithDocumentHash(document.getContentHash());

        List<CommentWithRepliesView> results = commentService.listComments("proj-1", "issue-1", null, ProjectActor.of(author));

        assertThat(results.get(0).outdated()).isTrue();
        assertThat(results.get(0).anchor().exact()).isEqualTo("20 of 26");
    }

    @Test
    void listCommentsReportsNotOutdatedWhenHashesMatch() {
        comment.setDocumentHash("same");
        document.setContentHash("same");
        stubListWithDocumentHash(document.getContentHash());

        assertThat(commentService.listComments("proj-1", "issue-1", null, ProjectActor.of(author)).get(0).outdated()).isFalse();
    }

    @Test
    void listCommentsReportsNotOutdatedWhenTheCommentHasNoHash() {
        comment.setDocumentHash(null);
        document.setContentHash("new-hash");
        stubListWithDocumentHash(document.getContentHash());

        assertThat(commentService.listComments("proj-1", "issue-1", null, ProjectActor.of(author)).get(0).outdated()).isFalse();
    }

    @Test
    void listCommentsReportsNotOutdatedWhenTheDocumentHasNoHash() {
        comment.setDocumentHash("old-hash");
        document.setContentHash(null);
        stubListWithDocumentHash(null);

        assertThat(commentService.listComments("proj-1", "issue-1", null, ProjectActor.of(author)).get(0).outdated()).isFalse();
    }

    @Test
    void listCommentsLoadsDocumentHashesInOneQueryForManyComments() {
        Comment second = new Comment();
        second.setId("comment-2");
        second.setWorkItem(workItem);
        second.setDocument(document);
        second.setAuthor(author);
        second.setContent("Another");
        second.setDocumentHash("old-hash");
        comment.setDocumentHash("old-hash");
        document.setContentHash("new-hash");
        when(projectRepository.existsById("proj-1")).thenReturn(true);
        when(commentRepository.findListByWorkItemId("issue-1")).thenReturn(List.of(comment, second));
        when(commentReplyRepository.findAllByCommentIdIn(org.mockito.ArgumentMatchers.anyCollection())).thenReturn(List.of());
        when(commentRepository.findDocumentFilenames(org.mockito.ArgumentMatchers.anyCollection()))
                .thenReturn(java.util.Collections.singletonList(
                        new Object[]{"doc-1", "spec.md", "new-hash"}));

        List<CommentWithRepliesView> results = commentService.listComments("proj-1", "issue-1", null, ProjectActor.of(author));

        assertThat(results).extracting(CommentWithRepliesView::outdated).containsExactly(true, true);
        verify(commentRepository, times(1)).findDocumentFilenames(org.mockito.ArgumentMatchers.anyCollection());
    }

    @Test
    void resolveCommentReportsOutdatedAgainstTheDocumentsCurrentHash() {
        comment.setDocumentHash("old-hash");
        when(commentRepository.findById("comment-1")).thenReturn(Optional.of(comment));
        when(commentRepository.save(any(Comment.class))).thenReturn(comment);
        when(documentRepository.findContentHashById("doc-1")).thenReturn("new-hash");

        assertThat(commentService.resolveComment("proj-1", "issue-1", "comment-1", ProjectActor.of(author)).outdated()).isTrue();
    }

    @Test
    void resolveCommentSkipsTheHashQueryWhenTheCommentHasNoHash() {
        comment.setDocumentHash(null);
        when(commentRepository.findById("comment-1")).thenReturn(Optional.of(comment));
        when(commentRepository.save(any(Comment.class))).thenReturn(comment);

        assertThat(commentService.resolveComment("proj-1", "issue-1", "comment-1", ProjectActor.of(author)).outdated()).isFalse();
        verify(documentRepository, never()).findContentHashById(any());
    }

    @Test
    void resolveCommentIsNotOutdatedWhenTheDocumentHasNoHash() {
        comment.setDocumentHash("old-hash");
        when(commentRepository.findById("comment-1")).thenReturn(Optional.of(comment));
        when(commentRepository.save(any(Comment.class))).thenReturn(comment);
        when(documentRepository.findContentHashById("doc-1")).thenReturn(null);

        assertThat(commentService.resolveComment("proj-1", "issue-1", "comment-1", ProjectActor.of(author)).outdated()).isFalse();
    }

    // --- documentHash: the version the reviewer was looking at ---

    private static final String OLD_HASH = DocumentContent.sha256Hex("<p>funnel: 19 of 26 signed up</p>");

    @Test
    void createCommentWithDocumentHashThatDiffersFromCurrentIsStampedWithItAndOutdated() {
        givenHtmlDocument("<p>funnel: 20 of 26 signed up</p>");
        givenSaveAssignsIds();

        CommentService.CommentResult result = commentService.createComment(
                "proj-1", "issue-1", "doc-1", "Stale view", null, ANCHOR, OLD_HASH, ProjectActor.of(author));

        assertThat(result.comment().getDocumentHash()).isEqualTo(OLD_HASH);
        assertThat(result.outdated()).isTrue();
    }

    @Test
    void createCommentWithDocumentHashEqualToCurrentIsNotOutdated() {
        givenHtmlDocument("<p>funnel: 20 of 26 signed up</p>");
        givenSaveAssignsIds();

        CommentService.CommentResult result = commentService.createComment(
                "proj-1", "issue-1", "doc-1", "Fresh view", null, ANCHOR, document.getContentHash(), ProjectActor.of(author));

        assertThat(result.comment().getDocumentHash()).isEqualTo(document.getContentHash());
        assertThat(result.outdated()).isFalse();
    }

    @Test
    void createCommentWithoutDocumentHashFallsBackToTheCurrentHash() {
        givenHtmlDocument("<p>funnel: 20 of 26 signed up</p>");
        givenSaveAssignsIds();

        CommentService.CommentResult result = commentService.createComment(
                "proj-1", "issue-1", "doc-1", "Old client", null, ANCHOR, null, ProjectActor.of(author));

        assertThat(result.comment().getDocumentHash()).isEqualTo(document.getContentHash());
        assertThat(result.outdated()).isFalse();
    }

    @Test
    void createLineCommentWithDocumentHashStampsIt() {
        givenMarkdownDocument("line one\nline two");
        givenSaveAssignsIds();

        CommentService.CommentResult result = commentService.createComment(
                "proj-1", "issue-1", "doc-1", "Line", 2, null, OLD_HASH, ProjectActor.of(author));

        assertThat(result.comment().getDocumentHash()).isEqualTo(OLD_HASH);
        assertThat(result.outdated()).isTrue();
    }

    @Test
    void createCommentWithADocumentHashButADocumentWithoutOneIsNotOutdated() {
        document.setContent(null);
        document.setContentHash(null);
        when(documentRepository.findByIdAndWorkItemIdAndDeletedAtIsNull("doc-1", "issue-1")).thenReturn(Optional.of(document));
        givenSaveAssignsIds();

        CommentService.CommentResult result = commentService.createComment(
                "proj-1", "issue-1", "doc-1", "No content", 1, null, OLD_HASH, ProjectActor.of(author));

        assertThat(result.outdated()).isFalse();
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.ValueSource(strings = {
            "",
            "abc",
            "2CF24DBA5FB0A30E26E83B2AC5B9E29E1B161E5C1FA7425E73043362938B9824",   // uppercase
            "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b982",    // 63 chars
            "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b98244",  // 65 chars
            "zcf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",   // non-hex
            "sha256:2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824"})
    void createCommentWithAMalformedDocumentHashIsRejected(String malformed) {
        assertThatThrownBy(() -> commentService.createComment(
                "proj-1", "issue-1", "doc-1", "Bad hash", null, ANCHOR, malformed, ProjectActor.of(author)))
                .isInstanceOf(BusinessException.class)
                .hasMessageContaining("documentHash");
        verify(commentRepository, never()).save(any());
    }

    @Test
    void createCommentDoesNotQueryTheDocumentHashSeparately() {
        // The document is already loaded on the create path, so outdated needs no extra query.
        givenHtmlDocument("<p>funnel: 20 of 26 signed up</p>");
        givenSaveAssignsIds();

        commentService.createComment("proj-1", "issue-1", "doc-1", "One query", null, ANCHOR, OLD_HASH, ProjectActor.of(author));

        verify(documentRepository, never()).findContentHashById(any());
    }

    @Test
    void lineCommentOnADocumentThatBecameHtmlStillReturnsLineNumberAndNoAnchor() {
        // markdown -> HTML via upsert: the comment row is untouched, so it keeps its line and has no anchor.
        comment.setLineNumber(7);
        comment.setQuotedText("old line");
        document.setFilename("prd.html");
        document.setContentType("text/html");
        stubListWithDocumentHash(document.getContentHash());

        CommentWithRepliesView view = commentService.listComments("proj-1", "issue-1", null, ProjectActor.of(author)).get(0);

        assertThat(view.lineNumber()).isEqualTo(7);
        assertThat(view.quotedText()).isEqualTo("old line");
        assertThat(view.anchor()).isNull();
    }

    private void stubListWithDocumentHash(String hash) {
        when(projectRepository.existsById("proj-1")).thenReturn(true);
        when(commentRepository.findListByWorkItemId("issue-1")).thenReturn(List.of(comment));
        when(commentReplyRepository.findAllByCommentIdIn(org.mockito.ArgumentMatchers.anyCollection())).thenReturn(List.of());
        when(commentRepository.findDocumentFilenames(org.mockito.ArgumentMatchers.anyCollection()))
                .thenReturn(java.util.Collections.singletonList(
                        new Object[]{document.getId(), document.getFilename(), hash}));
    }

    @Test
    void listCommentsReturnsRepliesNested() {
        when(projectRepository.existsById("proj-1")).thenReturn(true);
        when(commentRepository.findListByWorkItemId("issue-1")).thenReturn(List.of(comment));

        CommentReply reply = new CommentReply();
        reply.setId("reply-1");
        reply.setComment(comment);
        reply.setAuthor(otherUser);
        reply.setContent("Agreed");
        reply.setCreatedAt(OffsetDateTime.now());

        when(commentReplyRepository.findAllByCommentIdIn(org.mockito.ArgumentMatchers.anyCollection())).thenReturn(List.of(reply));

        List<CommentWithRepliesView> results = commentService.listComments("proj-1", "issue-1", null, ProjectActor.of(author));

        assertThat(results).hasSize(1);
        assertThat(results.get(0).id()).isEqualTo("comment-1");
        assertThat(results.get(0).replies()).hasSize(1);
        assertThat(results.get(0).replies().get(0).id()).isEqualTo("reply-1");
        assertThat(results.get(0).replies().get(0).content()).isEqualTo("Agreed");
    }

    @Test
    void addReplyAppearsInSubsequentList() {
        when(projectMemberRepository.existsByProjectIdAndUserId("proj-1", "user-1")).thenReturn(true);
        when(commentRepository.findById("comment-1")).thenReturn(Optional.of(comment));
        when(commentReplyRepository.save(any(CommentReply.class))).thenAnswer(inv -> {
            CommentReply r = inv.getArgument(0);
            if (r.getId() == null) r.setId("new-reply-id");
            if (r.getCreatedAt() == null) r.setCreatedAt(OffsetDateTime.now());
            return r;
        });

        CommentReplyView response = commentService.addReply("proj-1", "issue-1", "comment-1", "Great point!", ProjectActor.of(author));

        assertThat(response.id()).isEqualTo("new-reply-id");
        assertThat(response.content()).isEqualTo("Great point!");
        assertThat(response.commentId()).isEqualTo("comment-1");
        assertThat(response.authorId()).isEqualTo("user-1");

        ArgumentCaptor<CommentReply> captor = ArgumentCaptor.forClass(CommentReply.class);
        verify(commentReplyRepository).save(captor.capture());
        assertThat(captor.getValue().getComment().getId()).isEqualTo("comment-1");
    }

    @Test
    void resolveCommentSetsResolvedAt() {
        when(projectMemberRepository.existsByProjectIdAndUserId("proj-1", "user-1")).thenReturn(true);
        when(commentRepository.findById("comment-1")).thenReturn(Optional.of(comment));
        when(commentRepository.save(any(Comment.class))).thenReturn(comment);

        Comment response = commentService.resolveComment("proj-1", "issue-1", "comment-1", ProjectActor.of(author)).comment();

        assertThat(comment.getResolvedAt()).isNotNull();
        assertThat(comment.getResolvedBy()).isEqualTo(author);
        assertThat(response.getResolvedAt()).isNotNull();
    }

    @Test
    void deleteCommentByAuthorSucceeds() {
        when(commentRepository.findById("comment-1")).thenReturn(Optional.of(comment));

        commentService.deleteComment("proj-1", "issue-1", "comment-1", ProjectActor.of(author));

        verify(commentRepository).delete(comment);
    }

    @Test
    void deleteCommentByNonAuthorNonAdminThrows403() {
        when(commentRepository.findById("comment-1")).thenReturn(Optional.of(comment));
        when(projectSecurityService.isEditor("proj-1", "user-2")).thenReturn(false);

        assertThatThrownBy(() -> commentService.deleteComment("proj-1", "issue-1", "comment-1", ProjectActor.of(otherUser)))
                .isInstanceOf(ForbiddenException.class);
    }

    @Test
    void deleteCommentByAdminSucceeds() {
        when(commentRepository.findById("comment-1")).thenReturn(Optional.of(comment));
        when(projectSecurityService.isEditor("proj-1", "user-2")).thenReturn(true);

        commentService.deleteComment("proj-1", "issue-1", "comment-1", ProjectActor.of(otherUser));

        verify(commentRepository).delete(comment);
    }

    // --- listComments resolved filter tests ---

    @Test
    void listCommentsNullResolvedReturnsAll() {
        when(projectRepository.existsById("proj-1")).thenReturn(true);
        when(commentRepository.findListByWorkItemId("issue-1")).thenReturn(List.of(comment));
        when(commentReplyRepository.findAllByCommentIdIn(org.mockito.ArgumentMatchers.anyCollection())).thenReturn(List.of());

        List<CommentWithRepliesView> results = commentService.listComments("proj-1", "issue-1", null, ProjectActor.of(author));

        verify(commentRepository).findListByWorkItemId("issue-1");
        assertThat(results).hasSize(1);
    }

    @Test
    void listCommentsResolvedTrueReturnsOnlyResolvedComments() {
        Comment resolvedComment = new Comment();
        resolvedComment.setId("comment-resolved");
        resolvedComment.setWorkItem(workItem);
        resolvedComment.setDocument(document);
        resolvedComment.setAuthor(author);
        resolvedComment.setContent("Resolved comment");
        resolvedComment.setLineNumber(10);
        resolvedComment.setResolvedAt(OffsetDateTime.now());
        resolvedComment.setCreatedAt(OffsetDateTime.now());
        resolvedComment.setUpdatedAt(OffsetDateTime.now());

        when(projectRepository.existsById("proj-1")).thenReturn(true);
        when(commentRepository.findListByWorkItemIdResolved("issue-1"))
                .thenReturn(List.of(resolvedComment));
        when(commentReplyRepository.findAllByCommentIdIn(org.mockito.ArgumentMatchers.anyCollection())).thenReturn(List.of());

        List<CommentWithRepliesView> results = commentService.listComments("proj-1", "issue-1", true, ProjectActor.of(author));

        verify(commentRepository).findListByWorkItemIdResolved("issue-1");
        assertThat(results).hasSize(1);
        assertThat(results.get(0).resolvedAt()).isNotNull();
    }

    @Test
    void listCommentsResolvedFalseReturnsOnlyUnresolvedComments() {
        when(projectRepository.existsById("proj-1")).thenReturn(true);
        when(commentRepository.findListByWorkItemIdUnresolved("issue-1")).thenReturn(List.of(comment));
        when(commentReplyRepository.findAllByCommentIdIn(org.mockito.ArgumentMatchers.anyCollection())).thenReturn(List.of());

        List<CommentWithRepliesView> results = commentService.listComments("proj-1", "issue-1", false, ProjectActor.of(author));

        verify(commentRepository).findListByWorkItemIdUnresolved("issue-1");
        assertThat(results).hasSize(1);
        assertThat(results.get(0).resolvedAt()).isNull();
    }

    @Test
    void listCommentsResponseIncludesNewFields() {
        comment.setLineNumber(7);
        comment.setQuotedText("The quoted line text");
        comment.setLineStale(true);

        when(projectRepository.existsById("proj-1")).thenReturn(true);
        when(commentRepository.findListByWorkItemId("issue-1")).thenReturn(List.of(comment));
        when(commentReplyRepository.findAllByCommentIdIn(org.mockito.ArgumentMatchers.anyCollection())).thenReturn(List.of());

        List<CommentWithRepliesView> results = commentService.listComments("proj-1", "issue-1", null, ProjectActor.of(author));

        assertThat(results).hasSize(1);
        CommentWithRepliesView response = results.get(0);
        assertThat(response.lineNumber()).isEqualTo(7);
        assertThat(response.quotedText()).isEqualTo("The quoted line text");
        assertThat(response.lineStale()).isTrue();
        assertThat(response.documentName()).isEqualTo("spec.md");
    }

    // --- extractLineFromDocument unit tests (package-private helper) ---

    @Test
    void extractLineFromDocumentReturnsCorrectLine() {
        Document doc = new Document();
        doc.setStoragePath("some/path.md");
        String content = "alpha\nbeta\ngamma";
        doc.setContent(content);

        assertThat(commentService.extractLineFromDocument(doc, 2)).isEqualTo("beta");
    }

    @Test
    void extractLineFromDocumentLineNumberTooHighReturnsEmpty() {
        Document doc = new Document();
        doc.setStoragePath("some/path.md");
        String content = "only one line";
        doc.setContent(content);

        assertThat(commentService.extractLineFromDocument(doc, 5)).isEqualTo("");
    }

    @Test
    void extractLineFromDocumentNullContentReturnsEmptyWithoutTouchingStorage() {
        Document doc = new Document();
        doc.setStoragePath("some/path.md");
        doc.setContent(null);

        assertThat(commentService.extractLineFromDocument(doc, 1)).isEqualTo("");
        org.mockito.Mockito.verifyNoInteractions(storageService);
    }

    @Test
    void extractLineFromDocumentHandlesWindowsLineEndings() {
        Document doc = new Document();
        doc.setStoragePath("some/path.md");
        // Windows line endings: \r\n — split on \n leaves \r on each line
        String content = "line one\r\nline two\r\nline three";
        doc.setContent(content);

        // line 2 will be "line two\r" — acceptable, document is stored as-is
        String result = commentService.extractLineFromDocument(doc, 2);
        assertThat(result).contains("line two");
    }

    // --- excerpt helper tests ---

    @Test
    void buildExcerptTruncatesContentLongerThan100Chars() {
        String longContent = "a".repeat(101);
        String excerpt = CommentService.buildExcerpt(longContent);
        assertThat(excerpt).isEqualTo("a".repeat(100) + "...");
    }

    @Test
    void buildExcerptReturnsFullContentWhenAtMost100Chars() {
        String shortContent = "a".repeat(100);
        String excerpt = CommentService.buildExcerpt(shortContent);
        assertThat(excerpt).isEqualTo(shortContent);
    }

    @Test
    void buildExcerptReturnsFullContentForShortContent() {
        String excerpt = CommentService.buildExcerpt("Hello world");
        assertThat(excerpt).isEqualTo("Hello world");
    }

    @Test
    void createCommentDispatchesCommentAddedEventWithExcerpt() {
        String longContent = "x".repeat(150);
        String docContent = "line one\nline two";
        when(workItemRepository.findById("issue-1")).thenReturn(Optional.of(workItem));
        when(documentRepository.findByIdAndWorkItemIdAndDeletedAtIsNull("doc-1", "issue-1")).thenReturn(Optional.of(document));
        document.setContent(docContent);
        when(commentRepository.save(any(Comment.class))).thenAnswer(inv -> {
            Comment c = inv.getArgument(0);
            if (c.getId() == null) c.setId("new-comment-id");
            if (c.getCreatedAt() == null) c.setCreatedAt(OffsetDateTime.now());
            if (c.getUpdatedAt() == null) c.setUpdatedAt(OffsetDateTime.now());
            return c;
        });

        commentService.createComment("proj-1", "issue-1", "doc-1", longContent, 1, null, null, ProjectActor.of(author));

        ArgumentCaptor<Signal> captor = ArgumentCaptor.forClass(Signal.class);
        verify(signalBus).publish(captor.capture());
        Signal signal = captor.getValue();
        assertThat(signal.type()).isEqualTo(SignalTypes.CONDUCTOR_WORK_ITEM_COMMENT_ADDED);
        assertThat(signal.payload().get("workItemId")).isEqualTo("issue-1");
        assertThat(signal.payload().get("workItemTitle")).isEqualTo("Test Issue");
        assertThat(signal.payload().get("commentAuthor")).isEqualTo("Author Name");
        assertThat(signal.payload().get("excerpt")).isEqualTo("x".repeat(100) + "...");
    }

    @Test
    void addReplyDispatchesCommentReplyEventWithExcerpt() {
        String shortContent = "Short reply";
        when(projectMemberRepository.existsByProjectIdAndUserId("proj-1", "user-1")).thenReturn(true);
        when(commentRepository.findById("comment-1")).thenReturn(Optional.of(comment));
        when(commentReplyRepository.save(any(CommentReply.class))).thenAnswer(inv -> {
            CommentReply r = inv.getArgument(0);
            if (r.getId() == null) r.setId("new-reply-id");
            if (r.getCreatedAt() == null) r.setCreatedAt(OffsetDateTime.now());
            return r;
        });

        commentService.addReply("proj-1", "issue-1", "comment-1", shortContent, ProjectActor.of(author));

        ArgumentCaptor<Signal> captor = ArgumentCaptor.forClass(Signal.class);
        verify(signalBus).publish(captor.capture());
        Signal signal = captor.getValue();
        assertThat(signal.type()).isEqualTo(SignalTypes.CONDUCTOR_WORK_ITEM_COMMENT_REPLIED);
        assertThat(signal.payload().get("workItemId")).isEqualTo("issue-1");
        assertThat(signal.payload().get("workItemTitle")).isEqualTo("Test Issue");
        assertThat(signal.payload().get("commentAuthor")).isEqualTo("Author Name");
        assertThat(signal.payload().get("excerpt")).isEqualTo("Short reply");
    }
}
