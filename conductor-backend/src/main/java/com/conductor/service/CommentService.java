package com.conductor.service;

import com.conductor.agent.Agent;
import com.conductor.agent.AgentAvatarDefaults;
import com.conductor.agent.AgentRepository;
import com.conductor.comment.CommentAgentRequestService;
import com.conductor.comment.CommentSignals;
import com.conductor.comment.Mention;
import com.conductor.comment.MentionParser;
import com.conductor.entity.Comment;
import com.conductor.entity.CommentReply;
import com.conductor.entity.Document;
import com.conductor.entity.ProjectDoc;
import com.conductor.entity.WorkItem;
import com.conductor.entity.User;
import com.conductor.exception.BusinessException;
import com.conductor.exception.ConflictException;
import com.conductor.exception.ForbiddenException;
import com.conductor.exception.UnprocessableEntityException;
import com.conductor.repository.CommentReplyRepository;
import com.conductor.repository.CommentRepository;
import com.conductor.repository.DocumentRepository;
import com.conductor.repository.ProjectDocRepository;
import com.conductor.repository.WorkItemRepository;
import com.conductor.repository.ProjectMemberRepository;
import com.conductor.repository.ProjectRepository;
import com.conductor.service.view.CommentAnchor;
import com.conductor.service.anchoring.QuoteMatcher;
import com.conductor.service.anchoring.TextProjection;
import com.conductor.service.view.CommentAgentRequestView;
import com.conductor.service.view.CommentAuthorAgentView;
import com.conductor.service.view.CommentKind;
import com.conductor.service.anchoring.SourceQuoteLocator;
import com.conductor.service.view.CommentReplyView;
import com.conductor.service.view.CommentSuggestionView;
import com.conductor.service.view.CommentWithRepliesView;
import com.conductor.signal.Signal;
import com.conductor.signal.SignalBus;
import com.conductor.signal.SignalOrigin;
import com.conductor.signal.SignalTypes;
import jakarta.persistence.EntityNotFoundException;
import org.springframework.stereotype.Service;
import com.conductor.tx.AfterTransaction;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.function.Supplier;
import java.util.Map;
import java.util.regex.Pattern;

/**
 * Comments and replies on any commentable document: a document attached to a Work Item or a project doc (see
 * {@link CommentTarget}). Callers are people or machine actors (agents), as a {@link ProjectActor}; a person
 * must be a project member, and a machine actor's project scope is checked by the controller that resolved it.
 * See {@code docs/comments.md}.
 */
@Service
public class CommentService {

    /** A SHA-256 as {@link DocumentContent#sha256Hex} writes it. */
    private static final Pattern DOCUMENT_HASH = Pattern.compile("[0-9a-f]{64}");

    /** Which comments a list returns. */
    public enum StatusFilter { OPEN, RESOLVED, ALL }

    /** A comment together with whether its document changed since the version it was written against. */
    public record CommentResult(Comment comment, boolean outdated) {}

    private final CommentRepository commentRepository;
    private final CommentReplyRepository commentReplyRepository;
    private final WorkItemRepository workItemRepository;
    private final DocumentRepository documentRepository;
    private final ProjectMemberRepository projectMemberRepository;
    private final ProjectSecurityService projectSecurityService;
    private final StorageService storageService;
    private final SignalBus signalBus;
    private final ProjectRepository projectRepository;
    private final ProjectDocRepository projectDocRepository;
    private final AgentRepository agentRepository;
    private final DocumentService documentService;
    private final ProjectDocService projectDocService;
    private final MentionParser mentionParser;
    private final CommentSignals commentSignals;
    private final CommentAgentRequestService agentRequestService;
    private final PlatformTransactionManager transactionManager;
    private final DocumentContentReader documentContentReader;

    public CommentService(
            CommentRepository commentRepository,
            CommentReplyRepository commentReplyRepository,
            WorkItemRepository workItemRepository,
            DocumentRepository documentRepository,
            ProjectMemberRepository projectMemberRepository,
            ProjectSecurityService projectSecurityService,
            StorageService storageService,
            SignalBus signalBus,
            ProjectRepository projectRepository,
            ProjectDocRepository projectDocRepository,
            AgentRepository agentRepository,
            DocumentService documentService,
            ProjectDocService projectDocService,
            MentionParser mentionParser,
            CommentSignals commentSignals,
            CommentAgentRequestService agentRequestService,
            PlatformTransactionManager transactionManager) {
        this.commentRepository = commentRepository;
        this.commentReplyRepository = commentReplyRepository;
        this.workItemRepository = workItemRepository;
        this.documentRepository = documentRepository;
        this.projectMemberRepository = projectMemberRepository;
        this.projectSecurityService = projectSecurityService;
        this.storageService = storageService;
        this.signalBus = signalBus;
        this.projectRepository = projectRepository;
        this.projectDocRepository = projectDocRepository;
        this.agentRepository = agentRepository;
        this.documentService = documentService;
        this.projectDocService = projectDocService;
        this.mentionParser = mentionParser;
        this.commentSignals = commentSignals;
        this.agentRequestService = agentRequestService;
        this.transactionManager = transactionManager;
        this.documentContentReader = new DocumentContentReader(storageService);
    }

    // ---------------------------------------------------------------------------------------------
    // Create
    // ---------------------------------------------------------------------------------------------

    /**
     * Work Item document comment under the original rules (HTML documents need an anchor and reject a line,
     * everything else needs a line and rejects an anchor); what the original v2 Work Item routes call.
     */
    public CommentResult createComment(String projectId, String workItemId, String documentId, String content,
                                       Integer lineNumber, CommentAnchor anchor, String documentHash,
                                       ProjectActor actor) {
        return AfterTransaction.execute(transactionManager, () ->
                create(projectId, new CommentTarget.WorkItemDocument(workItemId, documentId), content, lineNumber,
                        anchor, documentHash, actor, true, null, null));
    }

    /**
     * A comment on any target. Neither {@code anchor} nor {@code lineNumber} makes a whole-document comment; an
     * {@code anchor} a text-quote comment (any document); a {@code lineNumber} a line comment (not on HTML).
     */
    public CommentWithRepliesView createThread(String projectId, CommentTarget target, String content,
                                               Integer lineNumber, CommentAnchor anchor, String documentHash,
                                               ProjectActor actor) {
        return createThread(projectId, target, content, lineNumber, anchor, documentHash, null, actor);
    }

    /** As above; {@code suggestedText} (QUOTE comments only) makes it a suggested edit with status PENDING. */
    public CommentWithRepliesView createThread(String projectId, CommentTarget target, String content,
                                               Integer lineNumber, CommentAnchor anchor, String documentHash,
                                               String suggestedText, ProjectActor actor) {
        String projectDocText = projectDocTextForAnchor(projectId, target, anchor, suggestedText, actor);
        return AfterTransaction.execute(transactionManager, () -> {
            CommentResult created = create(projectId, target, content, lineNumber, anchor, documentHash, actor,
                    false, suggestedText, projectDocText);
            return viewOf(created.comment());
        });
    }

    /**
     * A Project Doc whose text lives only in storage is downloaded here, before the comment's transaction opens, so
     * the download never holds a connection. Null when the comment needs no text (a whole-document comment, or an
     * anchor that carries its own context) or the target is not a Project Doc.
     */
    private String projectDocTextForAnchor(String projectId, CommentTarget target, CommentAnchor anchor,
                                           String suggestedText, ProjectActor actor) {
        if (!(target instanceof CommentTarget.ProjectDoc t)) {
            return null;
        }
        boolean needsText = suggestedText != null
                || (anchor != null && anchor.prefix() == null && anchor.suffix() == null);
        if (!needsText) {
            return null;
        }
        verifyMembership(projectId, actor);
        return projectDocService.readContent(findProjectDocInProject(projectId, t.docId()));
    }

    private CommentResult create(String projectId, CommentTarget target, String content, Integer lineNumber,
                                 CommentAnchor anchor, String documentHash, ProjectActor actor, boolean legacyRules,
                                 String suggestedText, String preReadProjectDocText) {
        verifyMembership(projectId, actor);
        requireContent(content);
        MentionParser.Parsed parsed = parseMentions(projectId, content, actor);
        content = parsed.content();

        if (documentHash != null && !DOCUMENT_HASH.matcher(documentHash).matches()) {
            throw new BusinessException("documentHash must be 64 lowercase hex characters");
        }

        Comment comment = new Comment();
        WorkItem workItem = null;
        Document document = null;
        boolean html = false;
        String currentHash = null;
        // Read on first use: a whole-document comment, or an anchor that carries its own context, never needs it.
        Supplier<String> sourceText;
        boolean htmlSource = false;
        String contentType = "text/markdown";

        switch (target) {
            case CommentTarget.WorkItemDocument t -> {
                workItem = findWorkItemInProject(projectId, t.workItemId());
                if (t.documentId() == null) {
                    throw new BusinessException("documentId is required");
                }
                String documentId = t.documentId();
                document = documentRepository.findByIdAndWorkItemIdAndDeletedAtIsNull(documentId, t.workItemId())
                        .orElseThrow(() -> new EntityNotFoundException("Document not found in Work Item"));
                html = DocumentContent.isHtml(document);
                htmlSource = html;
                contentType = document.getContentType();
                currentHash = document.getContentHash();
                Document source = document;
                sourceText = memoized(() -> documentContentReader.read(source));
                comment.setWorkItem(workItem);
                comment.setDocument(document);
            }
            case CommentTarget.ProjectDoc t -> {
                ProjectDoc doc = findProjectDocInProject(projectId, t.docId());
                sourceText = preReadProjectDocText != null ? () -> preReadProjectDocText
                        : memoized(() -> projectDocService.readContent(doc));
                comment.setProjectDoc(doc);
            }
        }

        if (legacyRules) {
            // HTML documents anchor to a text selection; everything else anchors to a markdown line. A request
            // for the other kind is rejected rather than guessed at, so an old client never silently loses its anchor.
            if (html) {
                if (lineNumber != null) {
                    throw new BusinessException("lineNumber is not supported on HTML documents; send an anchor");
                }
                if (anchor == null || anchor.exact() == null || anchor.exact().isEmpty()) {
                    throw new BusinessException("anchor is required on HTML documents");
                }
            } else {
                if (anchor != null) {
                    throw new BusinessException("anchor is only supported on HTML documents; send a lineNumber");
                }
                if (lineNumber == null) {
                    throw new BusinessException("lineNumber is required");
                }
            }
        } else {
            if (anchor != null && lineNumber != null) {
                throw new BusinessException("Send either an anchor or a lineNumber, not both");
            }
            if (html && lineNumber != null) {
                throw new BusinessException("lineNumber is not supported on HTML documents; send an anchor");
            }
            if (anchor != null && (anchor.exact() == null || anchor.exact().isEmpty())) {
                throw new BusinessException("anchor.exact must not be empty");
            }
            if (lineNumber != null && lineNumber < 1) {
                throw new BusinessException("lineNumber must be 1 or greater");
            }
        }

        if (!legacyRules && anchor != null && anchor.prefix() == null && anchor.suffix() == null) {
            anchor = withContext(anchor, sourceText.get(), contentType);
        }

        if (suggestedText != null) {
            if (anchor == null) {
                throw new BusinessException("A suggested edit needs a text selection (anchor)");
            }
            SourceQuoteLocator.Result located = SourceQuoteLocator.locate(
                    sourceText.get(), htmlSource, anchor.exact(), anchor.prefix(), anchor.suffix());
            if (!located.found()) {
                throw new UnprocessableEntityException(located.reason());
            }
            requireDifferentText(anchor.exact(), suggestedText);
            comment.setSuggestedText(suggestedText);
            comment.setSuggestionStatus("PENDING");
        }

        applyAuthor(comment, actor);
        comment.setContent(content);
        if (anchor != null) {
            // line_number keeps its default of 0; quotedText mirrors the selection so existing readers keep working.
            comment.setAnchorExact(anchor.exact());
            comment.setAnchorPrefix(anchor.prefix());
            comment.setAnchorSuffix(anchor.suffix());
            comment.setAnchorSectionId(anchor.sectionId());
            comment.setAnchorSectionTitle(anchor.sectionTitle());
            comment.setQuotedText(anchor.exact());
        } else if (lineNumber != null) {
            comment.setLineNumber(lineNumber);
            comment.setQuotedText(extractLine(sourceText.get(), lineNumber));
        } else {
            comment.setQuotedText("");
        }
        // The version the reviewer was looking at, when the client says so; otherwise the document as it is now.
        comment.setDocumentHash(documentHash != null ? documentHash : currentHash);

        commentRepository.save(comment);

        announceCreated(comment, workItem, content, parsed, actor);

        // The document is already loaded here, so no extra query is needed to compare against its current hash.
        return new CommentResult(comment, document != null && comment.isOutdatedAgainst(currentHash));
    }

    /** The signals every new thread emits: comment added (Work Item or project doc) and, if any, mentions. */
    private void announceCreated(Comment comment, WorkItem workItem, String content, MentionParser.Parsed parsed,
                                 ProjectActor actor) {
        if (workItem != null) {
            publishWorkItemSignal(SignalTypes.CONDUCTOR_WORK_ITEM_COMMENT_ADDED, workItem, content, actor);
        } else {
            commentSignals.projectDocComment(SignalTypes.CONDUCTOR_PROJECT_DOC_COMMENT_ADDED, comment, content, actor);
        }
        commentSignals.mentioned(comment, null, parsed.mentions(), content, actor);
    }

    /**
     * The v1 project-doc comment, as the legacy endpoint takes it: the client supplies the quoted text and the
     * line is not checked against the doc. Whole-doc when {@code lineNumber} is null.
     */
    public CommentWithRepliesView createProjectDocComment(String projectId, String docId, ProjectActor actor,
                                                          String content, Integer lineNumber, String quotedText) {
        return AfterTransaction.execute(transactionManager, () -> {
            verifyMembership(projectId, actor);
            requireContent(content);
            ProjectDoc doc = findProjectDocInProject(projectId, docId);
            MentionParser.Parsed parsed = parseMentions(projectId, content, actor);

            Comment comment = new Comment();
            comment.setProjectDoc(doc);
            applyAuthor(comment, actor);
            comment.setContent(parsed.content());
            comment.setLineNumber(lineNumber == null ? 0 : lineNumber);
            comment.setQuotedText(quotedText == null ? "" : quotedText);
            commentRepository.save(comment);
            announceCreated(comment, null, parsed.content(), parsed, actor);
            return viewOf(comment);
        });
    }

    String extractLineFromDocument(Document document, int lineNumber) {
        return extractLine(documentContentReader.read(document), lineNumber);
    }

    private static String extractLine(String content, int lineNumber) {
        if (content == null) {
            return "";
        }
        String[] lines = content.split("\n", -1);
        int index = lineNumber - 1;
        if (index < 0 || index >= lines.length) {
            return "";
        }
        return lines[index];
    }

    // ---------------------------------------------------------------------------------------------
    // Read
    // ---------------------------------------------------------------------------------------------

    /** Every comment on a Work Item (all its documents), as the original v2 route lists them. */
    @Transactional(readOnly = true)
    public List<CommentWithRepliesView> listComments(String projectId, String workItemId, Boolean resolved,
                                                     ProjectActor actor) {
        verifyReadAccess(projectId, actor);
        findWorkItemInProject(projectId, workItemId);

        List<Comment> comments;
        if (resolved == null) {
            comments = commentRepository.findListByWorkItemId(workItemId);
        } else if (resolved) {
            comments = commentRepository.findListByWorkItemIdResolved(workItemId);
        } else {
            comments = commentRepository.findListByWorkItemIdUnresolved(workItemId);
        }
        return toViews(comments);
    }

    /**
     * Threads on a target, oldest first. A Work Item target without a document id lists the whole Work Item.
     */
    @Transactional(readOnly = true)
    public List<CommentWithRepliesView> listThreads(String projectId, CommentTarget target, StatusFilter status,
                                                    ProjectActor actor) {
        verifyReadAccess(projectId, actor);
        List<Comment> comments = switch (target) {
            case CommentTarget.WorkItemDocument t -> {
                findWorkItemInProject(projectId, t.workItemId());
                if (t.documentId() != null
                        && !documentRepository.existsByIdAndWorkItemIdAndDeletedAtIsNull(t.documentId(), t.workItemId())) {
                    throw new EntityNotFoundException("Document not found in Work Item");
                }
                yield t.documentId() == null
                        ? commentRepository.findListByWorkItemId(t.workItemId())
                        : commentRepository.findListByWorkItemIdAndDocumentId(t.workItemId(), t.documentId());
            }
            case CommentTarget.ProjectDoc t -> {
                requireProjectDoc(projectId, t.docId());
                yield commentRepository.findListByProjectDocId(t.docId());
            }
        };
        StatusFilter filter = status == null ? StatusFilter.ALL : status;
        return toViews(comments.stream()
                .filter(c -> filter == StatusFilter.ALL
                        || (filter == StatusFilter.OPEN) == (c.getResolvedAt() == null))
                .toList());
    }

    // ---------------------------------------------------------------------------------------------
    // Suggested edits
    // ---------------------------------------------------------------------------------------------

    /** Whether a selection can carry a suggested edit, and if not, why (reader-facing). */
    public record SuggestionCheck(boolean suggestable, String reason) {}

    /** Can this selection be a suggested edit? Same rules as creating one; never writes. */
    @Transactional(readOnly = true)
    public SuggestionCheck checkSuggestable(String projectId, CommentTarget target, CommentAnchor anchor,
                                            ProjectActor actor) {
        verifyReadAccess(projectId, actor);
        if (anchor == null || anchor.exact() == null || anchor.exact().isBlank()) {
            throw new BusinessException("anchor.exact is required");
        }
        SourceRef source = sourceOf(projectId, target);
        SourceQuoteLocator.Result r = SourceQuoteLocator.locate(
                source.text(), source.html(), anchor.exact(), anchor.prefix(), anchor.suffix());
        return new SuggestionCheck(r.found(), r.reason());
    }

    /**
     * Accepts or rejects a pending suggestion. People only: a machine actor may propose an edit but never decide
     * one. Accepting re-finds the quote in the document as it is now (409 when it is no longer in exactly one
     * place), saves the replacement through the document's normal save path (so other comments are re-anchored
     * and a project doc gets a version), then resolves the thread.
     *
     * <p>For a Work Item document the storage work (download, edit in memory, upload of the new version) runs with
     * no transaction open. One short transaction then re-checks the document's base hash, resolves the comment and
     * switches the document to the new version, so a refused or failed save leaves the suggestion pending. A project
     * doc has no storage object and a rejection touches no document; both stay in one transaction.
     */
    public CommentWithRepliesView decideSuggestion(String projectId, String commentId, boolean accept,
                                                   ProjectActor actor) {
        if (actor.user() == null) {
            throw new ForbiddenException("Only people can accept or reject a suggested edit");
        }
        String[] onProjectDoc = new String[1];
        DocumentSuggestion onDocument = inReadTx(() -> {
            Comment comment = findComment(projectId, commentId, actor);
            requireDecidable(projectId, comment, accept, actor);
            if (comment.getDocument() == null && comment.getProjectDoc() != null) {
                onProjectDoc[0] = comment.getProjectDoc().getId();
            }
            return comment.getDocument() == null ? null : new DocumentSuggestion(
                    comment.getWorkItem().getId(), comment.getDocument().getId(), comment.getDocument().getFilename(),
                    comment.getDocument().getContentType(), comment.getAnchorExact(), comment.getAnchorPrefix(),
                    comment.getAnchorSuffix(), comment.getSuggestedText());
        });
        if (accept && onProjectDoc[0] != null) {
            acceptOnProjectDoc(projectId, commentId, onProjectDoc[0], actor);
            return inReadTx(() -> viewOf(findComment(projectId, commentId, actor)));
        }
        if (!accept || onDocument == null) {
            return new TransactionTemplate(transactionManager).execute(status ->
                    viewOf(markDecided(projectId, commentId, accept, actor)));
        }

        SourceRef source = sourceOf(projectId,
                new CommentTarget.WorkItemDocument(onDocument.workItemId(), onDocument.documentId()));
        SourceQuoteLocator.Result r = SourceQuoteLocator.locate(source.text(), source.html(),
                onDocument.exact(), onDocument.prefix(), onDocument.suffix());
        if (!r.found()) {
            throw new ConflictException("The text changed since this was suggested");
        }
        String updated = SourceQuoteLocator.apply(source.text(), r, onDocument.suggestedText(), source.html());
        // Resolved inside the document's commit step, before the save re-anchors: this comment's quote is about to go.
        // The id pins the write to the document the text was read from: a rename in between, with a new document
        // taking the name, is refused (409) and the thread stays open.
        documentService.upsertDocumentByFilename(projectId, onDocument.workItemId(), onDocument.filename(), updated,
                onDocument.contentType(), source.hash(), () -> markDecided(projectId, commentId, true, actor), false,
                DocumentVersionService.SUGGESTION, onDocument.documentId());
        return inReadTx(() -> viewOf(findComment(projectId, commentId, actor)));
    }

    private record DocumentSuggestion(String workItemId, String documentId, String filename, String contentType,
                                      String exact, String prefix, String suffix, String suggestedText) {}

    private void requireDecidable(String projectId, Comment comment, boolean accept, ProjectActor actor) {
        if (accept && !projectSecurityService.isEditor(projectId, actor.userId())) {
            // Accepting edits the document, so it takes the permission editing it does (same message as the save).
            throw new ForbiddenException("Requires the Editor role (or Admin)");
        }
        if (comment.getSuggestionStatus() == null) {
            throw new BusinessException("This comment is not a suggested edit");
        }
        if (!"PENDING".equals(comment.getSuggestionStatus())) {
            throw new ConflictException("This suggestion was already "
                    + comment.getSuggestionStatus().toLowerCase(java.util.Locale.ROOT));
        }
    }

    /** Re-reads the comment in the current transaction, re-checks it is still pending, and records the decision. */
    private Comment markDecided(String projectId, String commentId, boolean accept, ProjectActor actor) {
        // Locked first, so the status read below is the latest committed one: a concurrent accept and reject queue here.
        commentRepository.findForUpdateById(commentId);
        Comment comment = findComment(projectId, commentId, actor);
        requireDecidable(projectId, comment, accept, actor);
        // Resolved first: the save below re-anchors only unresolved comments, and this one's quote is about to go.
        if (comment.getResolvedAt() == null) {
            applyResolved(comment, true, actor);
        }
        comment.setSuggestionStatus(accept ? "ACCEPTED" : "REJECTED");
        comment.setSuggestionDecidedBy(actor.user());
        comment.setSuggestionDecidedByLabel(null);
        comment.setSuggestionDecidedAt(OffsetDateTime.now());
        return commentRepository.save(comment);
    }

    /**
     * Accepts a suggestion on a project doc. As for a Work Item document, the text is read and the new text staged in
     * storage with no transaction open; one short transaction then re-checks the doc's base hash, resolves the
     * comment (before the save re-anchors: this comment's quote is about to go) and records the new version
     * (source {@code suggestion}). A refused or failed save leaves the suggestion pending.
     */
    private void acceptOnProjectDoc(String projectId, String commentId, String docId, ProjectActor actor) {
        Comment comment = inReadTx(() -> findComment(projectId, commentId, actor));
        SourceRef source = sourceOf(projectId, new CommentTarget.ProjectDoc(docId));
        SourceQuoteLocator.Result r = SourceQuoteLocator.locate(source.text(), source.html(),
                comment.getAnchorExact(), comment.getAnchorPrefix(), comment.getAnchorSuffix());
        if (!r.found()) {
            throw new ConflictException("The text changed since this was suggested");
        }
        String updated = SourceQuoteLocator.apply(source.text(), r, comment.getSuggestedText(), source.html());
        projectDocService.updateDoc(projectId, docId, updated, actor, source.hash(), false,
                ProjectDocService.SaveOptions.suggestion(() -> markDecided(projectId, commentId, true, actor)));
    }

    private <T> T inReadTx(java.util.function.Supplier<T> step) {
        TransactionTemplate template = new TransactionTemplate(transactionManager);
        template.setReadOnly(true);
        return template.execute(status -> step.get());
    }

    private record SourceRef(String text, boolean html, String hash) {}

    /** The current source of a target, whether it is HTML, and its content hash. */
    private SourceRef sourceOf(String projectId, CommentTarget target) {
        return switch (target) {
            case CommentTarget.WorkItemDocument t -> {
                if (t.documentId() == null) {
                    throw new BusinessException("documentId is required");
                }
                // The lookup is its own short read; the download below runs with no transaction of ours open.
                Document d = inReadTx(() -> {
                    findWorkItemInProject(projectId, t.workItemId());
                    return documentRepository.findByIdAndWorkItemIdAndDeletedAtIsNull(t.documentId(), t.workItemId())
                            .orElseThrow(() -> new EntityNotFoundException("Document not found in Work Item"));
                });
                String text = documentContentReader.read(d);
                yield new SourceRef(text, DocumentContent.isHtml(d),
                        d.getContentHash() != null ? d.getContentHash() : DocumentContent.sha256Hex(text));
            }
            case CommentTarget.ProjectDoc t -> {
                ProjectDoc d = findProjectDocInProject(projectId, t.docId());
                yield new SourceRef(projectDocService.readContent(d), false, ProjectDocService.contentHash(d));
            }
        };
    }

    private static void requireDifferentText(String exact, String suggested) {
        if (suggested.equals(exact)) {
            throw new BusinessException("The suggested text is the same as the selected text");
        }
    }

    // ---------------------------------------------------------------------------------------------
    // Replies
    // ---------------------------------------------------------------------------------------------

    /** Adds a reply to a Work Item comment, checking the comment is on that Work Item. */
    public CommentReplyView addReply(String projectId, String workItemId, String commentId, String content,
                                     ProjectActor actor) {
        return AfterTransaction.execute(transactionManager, () -> {
            verifyMembership(projectId, actor);
            findWorkItemInProject(projectId, workItemId);
            return addReplyTo(findCommentInWorkItem(workItemId, commentId), content, actor);
        });
    }

    /** Adds a reply to any comment of the project. */
    public CommentReplyView addReply(String projectId, String commentId, String content, ProjectActor actor) {
        return AfterTransaction.execute(transactionManager, () ->
                addReplyTo(findComment(projectId, commentId, actor), content, actor));
    }

    private CommentReplyView addReplyTo(Comment comment, String content, ProjectActor actor) {
        requireContent(content);
        MentionParser.Parsed parsed = parseMentions(projectIdOf(comment), content, actor);
        content = parsed.content();
        CommentReply reply = new CommentReply();
        reply.setComment(comment);
        applyAuthor(reply, actor);
        reply.setContent(content);

        commentReplyRepository.save(reply);

        WorkItem workItem = comment.getWorkItem();
        if (workItem != null) {
            publishWorkItemSignal(SignalTypes.CONDUCTOR_WORK_ITEM_COMMENT_REPLIED, workItem, content, actor);
        } else {
            commentSignals.projectDocComment(SignalTypes.CONDUCTOR_PROJECT_DOC_COMMENT_REPLIED, comment, content, actor);
        }
        commentSignals.mentioned(comment, reply.getId(), parsed.mentions(), content, actor);
        if (actor.agentId() != null) {
            agentRequestService.linkReply(comment.getId(), actor.agentId(), reply.getId());
        }

        return toReplyView(reply, agentsFor(null, List.of(reply)));
    }

    /** Edits a reply's text. Only its author may; a machine actor may edit only machine-written replies. */
    public CommentReplyView updateReply(String projectId, String commentId, String replyId, String content,
                                        ProjectActor actor) {
        return AfterTransaction.execute(transactionManager, () -> {
            Comment comment = findComment(projectId, commentId, actor);
            CommentReply reply = findReply(comment, replyId);
            requireContent(content);
            if (!isAuthor(actor, reply.getAuthor(), reply.getAuthorLabel(), reply.getAuthorAgentId())) {
                throw new ForbiddenException("Only the author can edit this reply");
            }
            MentionParser.Parsed parsed = parseMentions(projectId, content, actor);
            List<Mention> added = MentionParser.added(reply.getContent(), parsed.content());
            reply.setContent(parsed.content());
            reply.setEditedAt(OffsetDateTime.now());
            commentReplyRepository.save(reply);
            commentSignals.mentioned(comment, reply.getId(), added, parsed.content(), actor);
            return toReplyView(reply, agentsFor(null, List.of(reply)));
        });
    }

    /** Deletes a reply: its author or a project admin; a machine actor only machine-written replies. */
    @Transactional
    public void deleteReply(String projectId, String commentId, String replyId, ProjectActor actor) {
        Comment comment = findComment(projectId, commentId, actor);
        CommentReply reply = findReply(comment, replyId);
        requireAuthorOrAdmin(projectId, actor, reply.getAuthor(), reply.getAuthorLabel(), reply.getAuthorAgentId(),
                "reply");
        commentReplyRepository.delete(reply);
    }

    // ---------------------------------------------------------------------------------------------
    // Update, resolve, delete
    // ---------------------------------------------------------------------------------------------

    /**
     * Edits a comment and/or sets whether it is resolved. Editing the text is for its author only (a machine
     * actor: machine-written comments only) and stamps {@code editedAt}. Resolving or reopening is open to
     * anyone with access; reopening clears who resolved it.
     */
    public CommentWithRepliesView updateComment(String projectId, String commentId, String content,
                                                Boolean resolved, ProjectActor actor) {
        return AfterTransaction.execute(transactionManager, () -> {
            Comment comment = findComment(projectId, commentId, actor);
            if (content == null && resolved == null) {
                throw new BusinessException("Nothing to update: send content and/or status");
            }
            if (content != null) {
                requireContent(content);
                if (!isAuthor(actor, comment.getAuthor(), comment.getAuthorLabel(), comment.getAuthorAgentId())) {
                    throw new ForbiddenException("Only the author can edit this comment");
                }
                MentionParser.Parsed parsed = parseMentions(projectId, content, actor);
                List<Mention> added = MentionParser.added(comment.getContent(), parsed.content());
                comment.setContent(parsed.content());
                comment.setEditedAt(OffsetDateTime.now());
                commentSignals.mentioned(comment, null, added, parsed.content(), actor);
            }
            if (resolved != null) {
                applyResolved(comment, resolved, actor);
            }
            commentRepository.save(comment);
            return viewOf(comment);
        });
    }

    /** Marks a Work Item comment resolved; what the original {@code /resolve} route calls. */
    @Transactional
    public CommentResult resolveComment(String projectId, String workItemId, String commentId, ProjectActor actor) {
        verifyMembership(projectId, actor);
        findWorkItemInProject(projectId, workItemId);

        Comment comment = findCommentInWorkItem(workItemId, commentId);
        applyResolved(comment, true, actor);

        commentRepository.save(comment);
        return new CommentResult(comment, isOutdated(comment));
    }

    /** Deletes a Work Item comment, checking it is on that Work Item. */
    @Transactional
    public void deleteComment(String projectId, String workItemId, String commentId, ProjectActor actor) {
        verifyMembership(projectId, actor);
        findWorkItemInProject(projectId, workItemId);
        deleteChecked(projectId, findCommentInWorkItem(workItemId, commentId), actor);
    }

    /** Deletes any comment of the project: its author or a project admin; a machine actor only machine-written ones. */
    @Transactional
    public void deleteComment(String projectId, String commentId, ProjectActor actor) {
        deleteChecked(projectId, findComment(projectId, commentId, actor), actor);
    }

    private void deleteChecked(String projectId, Comment comment, ProjectActor actor) {
        requireAuthorOrAdmin(projectId, actor, comment.getAuthor(), comment.getAuthorLabel(),
                comment.getAuthorAgentId(), "comment");
        commentRepository.delete(comment);
    }

    // ---------------------------------------------------------------------------------------------
    // Project-doc helpers used by DocCommentService (the v1 project-doc comment API)
    // ---------------------------------------------------------------------------------------------

    /** A project doc comment, checked to be on that doc. */
    @Transactional(readOnly = true)
    public CommentWithRepliesView getProjectDocThread(String projectId, String docId, String commentId,
                                                      ProjectActor actor) {
        return viewOf(findProjectDocComment(projectId, docId, commentId, actor));
    }

    @Transactional
    public void deleteProjectDocComment(String projectId, String docId, String commentId, ProjectActor actor) {
        deleteChecked(projectId, findProjectDocComment(projectId, docId, commentId, actor), actor);
    }

    public CommentReplyView addProjectDocReply(String projectId, String docId, String commentId, ProjectActor actor,
                                               String content) {
        return AfterTransaction.execute(transactionManager, () ->
                addReplyTo(findProjectDocComment(projectId, docId, commentId, actor), content, actor));
    }

    @Transactional
    public CommentWithRepliesView resolveProjectDocThread(String projectId, String docId, String commentId,
                                                          ProjectActor actor) {
        Comment comment = findProjectDocComment(projectId, docId, commentId, actor);
        applyResolved(comment, true, actor);
        commentRepository.save(comment);
        return viewOf(comment);
    }

    private Comment findProjectDocComment(String projectId, String docId, String commentId, ProjectActor actor) {
        Comment comment = findComment(projectId, commentId, actor);
        if (comment.getProjectDoc() == null || !comment.getProjectDoc().getId().equals(docId)) {
            throw new EntityNotFoundException("Comment not found: " + commentId);
        }
        return comment;
    }

    // ---------------------------------------------------------------------------------------------
    // Mapping
    // ---------------------------------------------------------------------------------------------

    /** The comment's text-selection anchor, or null for a line or whole-document comment. */
    public static CommentAnchor toAnchor(Comment comment) {
        if (comment.getAnchorExact() == null) {
            return null;
        }
        return new CommentAnchor(
                comment.getAnchorExact(),
                comment.getAnchorPrefix(),
                comment.getAnchorSuffix(),
                comment.getAnchorSectionId(),
                comment.getAnchorSectionTitle());
    }

    /** What a comment is anchored to, from its stored anchor columns. */
    public static CommentKind kindOf(Comment comment) {
        if (comment.getAnchorExact() != null) {
            return CommentKind.QUOTE;
        }
        return comment.getLineNumber() > 0 ? CommentKind.LINE : CommentKind.DOCUMENT;
    }

    /** A person's display name: their chosen display name, else their name, else their email. */
    static String displayName(User user) {
        if (user.getDisplayName() != null && !user.getDisplayName().isBlank()) {
            return user.getDisplayName();
        }
        if (user.getName() != null && !user.getName().isBlank()) {
            return user.getName();
        }
        return user.getEmail();
    }

    private CommentWithRepliesView viewOf(Comment comment) {
        return toViews(List.of(comment)).get(0);
    }

    /**
     * Views for a set of comments in a constant number of queries: replies for all of them (authors
     * fetch-joined), document names and hashes in one query that never touches documents.content, and the
     * agents behind any agent-authored rows.
     */
    private List<CommentWithRepliesView> toViews(List<Comment> comments) {
        if (comments.isEmpty()) {
            return List.of();
        }

        List<CommentReply> allReplies = commentReplyRepository.findAllByCommentIdIn(
                comments.stream().map(Comment::getId).toList());
        List<CommentAgentRequestService.RequestState> requestStates =
                agentRequestService.statesFor(comments.stream().map(Comment::getId).toList());
        Map<String, CommentAuthorAgentView> agents = agentsFor(comments, allReplies, requestStates);
        Map<String, List<CommentAgentRequestView>> requestsByComment = new HashMap<>();
        for (CommentAgentRequestService.RequestState state : requestStates) {
            CommentAuthorAgentView agent = agents.get(state.agentId());
            requestsByComment.computeIfAbsent(state.commentId(), id -> new ArrayList<>())
                    .add(new CommentAgentRequestView(
                            state.agentId(),
                            agent != null ? agent.name() : "Agent",
                            agent != null ? agent.avatarEmoji() : null,
                            agent != null ? agent.avatarColor() : null,
                            state.status().name(),
                            state.error(),
                            state.createdAt()));
        }
        Map<String, List<CommentReplyView>> repliesByComment = new HashMap<>();
        for (CommentReply reply : allReplies) {
            repliesByComment.computeIfAbsent(reply.getComment().getId(), id -> new ArrayList<>())
                    .add(toReplyView(reply, agents));
        }

        Map<String, String> filenames = new HashMap<>();
        Map<String, String> contentHashes = new HashMap<>();
        List<String> documentIds = comments.stream()
                .filter(c -> c.getDocument() != null)
                .map(c -> c.getDocument().getId())
                .distinct()
                .toList();
        if (!documentIds.isEmpty()) {
            for (Object[] row : commentRepository.findDocumentFilenames(documentIds)) {
                filenames.put((String) row[0], (String) row[1]);
                contentHashes.put((String) row[0], (String) row[2]);
            }
        }

        return comments.stream()
                .map(comment -> toView(comment, repliesByComment.getOrDefault(comment.getId(), List.of()), agents,
                        filenames, contentHashes, requestsByComment.getOrDefault(comment.getId(), List.of())))
                .toList();
    }

    private CommentWithRepliesView toView(Comment comment, List<CommentReplyView> replies,
                                          Map<String, CommentAuthorAgentView> agents,
                                          Map<String, String> filenames, Map<String, String> contentHashes,
                                          List<CommentAgentRequestView> agentRequests) {
        Document document = comment.getDocument();
        String documentId = document != null ? document.getId() : null;
        ProjectDoc projectDoc = comment.getProjectDoc();
        String documentName = document != null ? filenames.get(documentId)
                : projectDoc != null ? projectDoc.getTitle() : null;
        boolean outdated = document != null && comment.isOutdatedAgainst(contentHashes.get(documentId));
        boolean resolved = comment.getResolvedAt() != null;
        User author = comment.getAuthor();

        return new CommentWithRepliesView(
                comment.getId(),
                documentId,
                author != null ? author.getId() : null,
                comment.getContent(),
                comment.getCreatedAt(),
                authorName(author, comment.getAuthorLabel()),
                comment.getLineNumber(),
                comment.getQuotedText(),
                comment.isLineStale(),
                toAnchor(comment),
                outdated,
                documentName,
                comment.getResolvedAt(),
                replies,
                kindOf(comment),
                comment.getWorkItem() != null ? comment.getWorkItem().getId() : null,
                projectDoc != null ? projectDoc.getId() : null,
                comment.getDocumentHash(),
                authorKind(author, comment.getAuthorAgentId()),
                comment.getAuthorAgentId() != null ? agents.get(comment.getAuthorAgentId()) : null,
                comment.getEditedAt(),
                resolved ? resolverName(comment) : null,
                comment.getUpdatedAt(),
                comment.getAnchorStatus(),
                MentionParser.extract(comment.getContent()),
                agentRequests,
                suggestionOf(comment));
    }

    private static CommentSuggestionView suggestionOf(Comment comment) {
        if (comment.getSuggestionStatus() == null) {
            return null;
        }
        User by = comment.getSuggestionDecidedBy();
        return new CommentSuggestionView(
                comment.getSuggestedText(),
                comment.getSuggestionStatus(),
                by != null ? displayName(by) : comment.getSuggestionDecidedByLabel(),
                comment.getSuggestionDecidedAt());
    }

    private CommentReplyView toReplyView(CommentReply reply, Map<String, CommentAuthorAgentView> agents) {
        User author = reply.getAuthor();
        return new CommentReplyView(
                reply.getId(),
                reply.getComment().getId(),
                author != null ? author.getId() : null,
                reply.getContent(),
                reply.getCreatedAt(),
                authorName(author, reply.getAuthorLabel()),
                authorKind(author, reply.getAuthorAgentId()),
                reply.getAuthorAgentId() != null ? agents.get(reply.getAuthorAgentId()) : null,
                reply.getEditedAt(),
                MentionParser.extract(reply.getContent()));
    }

    private static String authorName(User author, String label) {
        if (author != null) {
            return displayName(author);
        }
        return label;
    }

    private static String authorKind(User author, String agentId) {
        return author == null || agentId != null ? "AGENT" : "USER";
    }

    private static String resolverName(Comment comment) {
        User resolvedBy = comment.getResolvedBy();
        if (resolvedBy != null) {
            return displayName(resolvedBy);
        }
        return comment.getResolvedByLabel();
    }

    /** The agents behind any agent-authored comments or replies, by id, in one query (none when there are none). */
    private Map<String, CommentAuthorAgentView> agentsFor(Collection<Comment> comments, Collection<CommentReply> replies) {
        return agentsFor(comments, replies, List.of());
    }

    private Map<String, CommentAuthorAgentView> agentsFor(Collection<Comment> comments, Collection<CommentReply> replies,
                                                          Collection<CommentAgentRequestService.RequestState> requests) {
        java.util.Set<String> ids = new java.util.HashSet<>();
        requests.stream().map(CommentAgentRequestService.RequestState::agentId).forEach(ids::add);
        if (comments != null) {
            comments.stream().map(Comment::getAuthorAgentId).filter(java.util.Objects::nonNull).forEach(ids::add);
        }
        replies.stream().map(CommentReply::getAuthorAgentId).filter(java.util.Objects::nonNull).forEach(ids::add);
        if (ids.isEmpty()) {
            return Map.of();
        }
        Map<String, CommentAuthorAgentView> byId = new HashMap<>();
        for (Agent agent : agentRepository.findAllById(ids)) {
            byId.put(agent.getId(), new CommentAuthorAgentView(
                    agent.getId(),
                    agent.getName(),
                    agent.getAvatarEmoji() != null ? agent.getAvatarEmoji()
                            : AgentAvatarDefaults.defaultEmoji(agent.getSlug()),
                    agent.getAvatarColor() != null ? agent.getAvatarColor()
                            : AgentAvatarDefaults.defaultColor(agent.getSlug())));
        }
        return byId;
    }

    // ---------------------------------------------------------------------------------------------
    // Internals
    // ---------------------------------------------------------------------------------------------

    /**
     * Whether the document changed after this comment was written. The comment's document is a lazy reference
     * here, so this reads the current hash on its own (the hash column only, never {@code content}), and not at
     * all when the comment has no hash; either hash missing reads as not outdated.
     */
    private boolean isOutdated(Comment comment) {
        if (comment.getDocumentHash() == null || comment.getDocument() == null) {
            return false;
        }
        return comment.isOutdatedAgainst(documentRepository.findContentHashById(comment.getDocument().getId()));
    }

    static String buildExcerpt(String content) {
        content = MentionParser.toPlainText(content);
        if (content == null) {
            return "";
        }
        if (content.length() > 100) {
            return content.substring(0, 100) + "...";
        }
        return content;
    }

    private void publishWorkItemSignal(String type, WorkItem workItem, String content, ProjectActor actor) {
        Map<String, Object> payload = new HashMap<>();
        payload.put("workItemId", workItem.getId());
        payload.put("workItemTitle", workItem.getTitle());
        payload.put("commentAuthor", actor.displayName());
        payload.put("excerpt", buildExcerpt(content));
        // Where the item stands, its noun and display id: a Grouped channel folds the comment into the item's
        // line, which shows its status, and the link needs the workflow-scoped route.
        commentSignals.stampItemContext(payload, workItem);
        signalBus.publish(Signal.of(
                type,
                workItem.getProject().getId(),
                workItem.getId(),
                Instant.now(),
                payload,
                new SignalOrigin("comment", workItem.getId())));
    }

    private static void requireContent(String content) {
        if (content == null || content.isBlank()) {
            throw new BusinessException("content must not be blank");
        }
    }

    private static void applyAuthor(Comment comment, ProjectActor actor) {
        comment.setAuthor(actor.user());
        comment.setAuthorLabel(actor.user() == null ? actor.label() : null);
        comment.setAuthorAgentId(actor.user() == null ? actor.agentId() : null);
    }

    private static void applyAuthor(CommentReply reply, ProjectActor actor) {
        reply.setAuthor(actor.user());
        reply.setAuthorLabel(actor.user() == null ? actor.label() : null);
        reply.setAuthorAgentId(actor.user() == null ? actor.agentId() : null);
    }

    /**
     * Validates the mention tokens in a body. An agent (any machine actor) may mention people but never another
     * agent: text a machine wrote can never start a run.
     */
    private MentionParser.Parsed parseMentions(String projectId, String content, ProjectActor actor) {
        MentionParser.Parsed parsed = mentionParser.parse(projectId, content, !actor.isMachine());
        return parsed != null ? parsed : new MentionParser.Parsed(content, List.of());
    }

    private static String projectIdOf(Comment comment) {
        return comment.getWorkItem() != null
                ? comment.getWorkItem().getProject().getId()
                : comment.getProjectDoc().getProject().getId();
    }

    /**
     * Fills in the prefix/suffix of an anchor that carries only the quoted text (an agent's {@code add_comment}),
     * the way the browser would, by finding the text in the document's current visible text. The first occurrence
     * wins when it appears more than once. A 400 when the text is not in the document at all.
     */
    private static <T> Supplier<T> memoized(Supplier<T> source) {
        Object[] box = new Object[1];
        boolean[] done = new boolean[1];
        return () -> {
            if (!done[0]) {
                box[0] = source.get();
                done[0] = true;
            }
            @SuppressWarnings("unchecked") T value = (T) box[0];
            return value;
        };
    }

    private static CommentAnchor withContext(CommentAnchor anchor, String sourceText, String contentType) {
        String text = TextProjection.project(sourceText == null ? "" : sourceText, contentType);
        QuoteMatcher.Match match = QuoteMatcher.find(text, anchor.exact(), null, null);
        if (match == null) {
            throw new BusinessException("That text isn't in the document");
        }
        QuoteMatcher.Context ctx = QuoteMatcher.contextOf(text, match);
        return new CommentAnchor(anchor.exact(), ctx.prefix(), ctx.suffix(), anchor.sectionId(),
                anchor.sectionTitle());
    }

    private static void applyResolved(Comment comment, boolean resolved, ProjectActor actor) {
        if (resolved) {
            comment.setResolvedAt(OffsetDateTime.now());
            comment.setResolvedBy(actor.user());
            comment.setResolvedByLabel(actor.user() == null ? actor.label() : null);
        } else {
            comment.setResolvedAt(null);
            comment.setResolvedBy(null);
            comment.setResolvedByLabel(null);
        }
    }

    /**
     * A person is the author when ids match. A machine actor is the author only of a row that same machine wrote:
     * the same agent when both sides carry an agent id, otherwise the same non-null label. A row a person wrote,
     * or one with no usable machine identity, is never a machine actor's own.
     */
    private static boolean isAuthor(ProjectActor actor, User author, String authorLabel, String authorAgentId) {
        if (actor.user() != null) {
            return author != null && author.getId().equals(actor.userId());
        }
        if (author != null) {
            return false;
        }
        if (actor.agentId() != null && authorAgentId != null) {
            return actor.agentId().equals(authorAgentId);
        }
        return actor.label() != null && authorLabel != null && actor.label().equals(authorLabel);
    }

    /**
     * Author-or-admin for a person. A machine actor may delete only what it wrote itself (see
     * {@link #isAuthor}): a run-scoped token is short-lived and non-attributable, and an agent's job is to answer
     * a reviewer, not to remove their comment or another agent's.
     */
    private void requireAuthorOrAdmin(String projectId, ProjectActor actor, User author, String authorLabel,
                                      String authorAgentId, String what) {
        boolean allowed;
        if (actor.user() != null) {
            allowed = isAuthor(actor, author, authorLabel, authorAgentId)
                    || projectSecurityService.isEditor(projectId, actor.userId());
        } else {
            allowed = isAuthor(actor, author, authorLabel, authorAgentId);
        }
        if (!allowed) {
            throw new ForbiddenException("Only the " + what + " author or a project admin can delete this " + what);
        }
    }

    private void verifyMembership(String projectId, ProjectActor actor) {
        if (actor.user() != null
                && !projectMemberRepository.existsByProjectIdAndUserId(projectId, actor.userId())) {
            throw new ForbiddenException("You must be a project member to perform this action");
        }
    }

    private void verifyReadAccess(String projectId, ProjectActor actor) {
        if (!projectRepository.existsById(projectId)) {
            throw new EntityNotFoundException("Project not found");
        }
        if (actor.user() != null
                && !projectMemberRepository.existsByProjectIdAndUserId(projectId, actor.userId())) {
            throw new ForbiddenException("You do not have access to this project");
        }
    }

    private WorkItem findWorkItemInProject(String projectId, String workItemId) {
        WorkItem workItem = workItemRepository.findById(workItemId)
                .orElseThrow(() -> new EntityNotFoundException("Work Item not found"));
        if (!workItem.getProject().getId().equals(projectId)) {
            throw new EntityNotFoundException("Work Item not found");
        }
        return workItem;
    }

    private ProjectDoc findProjectDocInProject(String projectId, String docId) {
        ProjectDoc doc = projectDocRepository.findByIdAndDeletedAtIsNull(docId)
                .orElseThrow(() -> new EntityNotFoundException("Document not found: " + docId));
        if (!doc.getProject().getId().equals(projectId)) {
            throw new EntityNotFoundException("Document not found: " + docId);
        }
        return doc;
    }

    private void requireProjectDoc(String projectId, String docId) {
        if (!projectDocRepository.existsByIdAndProjectIdAndDeletedAtIsNull(docId, projectId)) {
            throw new EntityNotFoundException("Document not found: " + docId);
        }
    }

    private Comment findCommentInWorkItem(String workItemId, String commentId) {
        Comment comment = commentRepository.findById(commentId)
                .orElseThrow(() -> new EntityNotFoundException("Comment not found"));
        if (comment.getWorkItem() == null || !comment.getWorkItem().getId().equals(workItemId)) {
            throw new EntityNotFoundException("Comment not found");
        }
        requireDocumentNotTrashed(comment);
        return comment;
    }

    /** A comment of this project, whatever it is on; anything else is a 404 (an id is not proof of access). */
    private Comment findComment(String projectId, String commentId, ProjectActor actor) {
        verifyMembership(projectId, actor);
        Comment comment = commentRepository.findByIdWithAuthors(commentId)
                .orElseThrow(() -> new EntityNotFoundException("Comment not found"));
        String owningProject = comment.getWorkItem() != null
                ? comment.getWorkItem().getProject().getId()
                : comment.getProjectDoc() != null ? comment.getProjectDoc().getProject().getId() : null;
        if (!projectId.equals(owningProject)) {
            throw new EntityNotFoundException("Comment not found");
        }
        // Every by-id comment path (v1 and v2, replies and suggestion decisions) comes through here: a thread on a
        // trashed doc waits with it and is unreachable until the doc is restored.
        if (comment.getProjectDoc() != null && comment.getProjectDoc().getDeletedAt() != null) {
            throw new EntityNotFoundException("Comment not found");
        }
        requireDocumentNotTrashed(comment);
        return comment;
    }

    /** A thread on a trashed Work Item document waits with it (COND-162), as one on a trashed Project Doc does. */
    private static void requireDocumentNotTrashed(Comment comment) {
        if (comment.getDocument() != null && comment.getDocument().getDeletedAt() != null) {
            throw new EntityNotFoundException("Comment not found");
        }
    }

    private CommentReply findReply(Comment comment, String replyId) {
        CommentReply reply = commentReplyRepository.findById(replyId)
                .orElseThrow(() -> new EntityNotFoundException("Reply not found"));
        if (!reply.getComment().getId().equals(comment.getId())) {
            throw new EntityNotFoundException("Reply not found");
        }
        return reply;
    }
}
