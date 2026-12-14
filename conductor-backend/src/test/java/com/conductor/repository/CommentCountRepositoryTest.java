package com.conductor.repository;

import com.conductor.entity.Comment;
import com.conductor.entity.CommentReply;
import com.conductor.entity.Document;
import com.conductor.entity.Project;
import com.conductor.entity.User;
import com.conductor.entity.WorkItem;
import com.conductor.support.AbstractNoneWebIntegrationTest;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

import java.time.OffsetDateTime;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * The open-comment counts on the Work Item list (and a single item): every open comment, replies included, the way
 * the comments panel counts them. Real Postgres, because the reply join and the grouped arithmetic are the point.
 */
@Transactional
class CommentCountRepositoryTest extends AbstractNoneWebIntegrationTest {

    @Autowired private CommentRepository commentRepository;
    @Autowired private CommentReplyRepository commentReplyRepository;
    @Autowired private DocumentRepository documentRepository;
    @Autowired private WorkItemRepository workItemRepository;
    @Autowired private ProjectRepository projectRepository;
    @Autowired private UserRepository userRepository;

    private User user;
    private Project project;
    private int nextSequence = 1;

    @BeforeEach
    void setUp() {
        user = new User();
        user.setFirebaseUid("test-uid-" + UUID.randomUUID());
        user.setEmail("test-" + UUID.randomUUID() + "@example.com");
        userRepository.save(user);

        project = new Project();
        project.setName("Comment Count Project");
        project.setKey("CC" + UUID.randomUUID().toString().substring(0, 6).toUpperCase());
        project.setCreatedBy(user);
        projectRepository.save(project);
    }

    private WorkItem item() {
        WorkItem item = new WorkItem();
        item.setProject(project);
        item.setType("TASK");
        item.setTitle("Item " + nextSequence);
        item.setCurrentStatus("TODO");
        item.setWorkflow("TASK");
        item.setWorkflowVersion(1);
        item.setCreatedByLabel("test-actor");
        item.setSequenceNumber(nextSequence++);
        return workItemRepository.saveAndFlush(item);
    }

    private Document document(WorkItem item, boolean deleted) {
        Document d = new Document();
        d.setWorkItem(item);
        d.setFilename("doc-" + UUID.randomUUID() + ".md");
        d.setContentType("text/markdown");
        d.setContent("hello");
        if (deleted) d.setDeletedAt(OffsetDateTime.now());
        return documentRepository.saveAndFlush(d);
    }

    /** A thread with {@code replies} replies; resolved when asked. */
    private void thread(WorkItem item, Document doc, int replies, boolean resolved) {
        Comment c = new Comment();
        c.setWorkItem(item);
        c.setDocument(doc);
        c.setAuthor(user);
        c.setContent("thread");
        c.setQuotedText("");
        if (resolved) c.setResolvedAt(OffsetDateTime.now());
        commentRepository.saveAndFlush(c);
        for (int i = 0; i < replies; i++) {
            CommentReply r = new CommentReply();
            r.setComment(c);
            r.setAuthor(user);
            r.setContent("reply " + i);
            commentReplyRepository.saveAndFlush(r);
        }
    }

    private Map<String, Long> counts(List<String> ids) {
        Map<String, Long> out = new HashMap<>();
        commentRepository.countUnresolvedByWorkItemIds(ids).forEach(row -> out.put((String) row[0], ((Number) row[1]).longValue()));
        return out;
    }

    @Test
    void countsEveryOpenCommentRepliesIncluded() {
        WorkItem a = item();
        Document doc = document(a, false);
        thread(a, doc, 1, false);   // 2
        thread(a, doc, 0, false);   // 1
        thread(a, document(a, false), 3, false);  // 4: on a second document
        thread(a, doc, 5, true);    // resolved: not counted

        assertThat(commentRepository.countUnresolvedByWorkItemId(a.getId())).isEqualTo(7);
        assertThat(counts(List.of(a.getId()))).containsEntry(a.getId(), 7L);
    }

    @Test
    void keepsEachItemsCountSeparateAndSkipsDeletedDocuments() {
        WorkItem a = item();
        WorkItem b = item();
        WorkItem none = item();
        thread(a, document(a, false), 2, false);  // 3
        thread(b, document(b, false), 0, false);  // 1
        thread(b, document(b, true), 4, false);   // on a deleted document: not counted

        Map<String, Long> out = counts(List.of(a.getId(), b.getId(), none.getId()));
        assertThat(out).containsEntry(a.getId(), 3L).containsEntry(b.getId(), 1L).doesNotContainKey(none.getId());
        assertThat(commentRepository.countUnresolvedByWorkItemId(b.getId())).isEqualTo(1);
        assertThat(commentRepository.countUnresolvedByWorkItemId(none.getId())).isZero();
    }
}
