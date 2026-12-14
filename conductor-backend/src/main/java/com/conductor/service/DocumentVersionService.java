package com.conductor.service;

import com.conductor.entity.Document;
import com.conductor.entity.DocumentVersion;
import com.conductor.entity.User;
import com.conductor.exception.BusinessException;
import com.conductor.exception.UnprocessableEntityException;
import com.conductor.repository.DocumentVersionRepository;
import com.conductor.repository.UserRepository;
import org.springframework.data.domain.PageRequest;
import org.springframework.stereotype.Service;

import java.time.OffsetDateTime;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;

/**
 * Records and lists the versions of Work Item documents. A version is written by the save that made it, inside that
 * save's transaction (see {@link DocumentService}), so the row and its history commit or roll back together.
 */
@Service
public class DocumentVersionService {

    public static final int DEFAULT_LIMIT = 50;
    public static final int MAX_LIMIT = 200;

    public static final String WEB = "web";
    public static final String API = "api";
    public static final String AGENT = "agent";
    public static final String SUGGESTION = "suggestion";
    public static final String RESTORE = "restore";

    private final DocumentVersionRepository versionRepository;
    private final UserRepository userRepository;

    public DocumentVersionService(DocumentVersionRepository versionRepository, UserRepository userRepository) {
        this.versionRepository = versionRepository;
        this.userRepository = userRepository;
    }

    /** Who saved and how: an author (a user id, or a label for a machine) and a source. */
    public record Stamp(String authorId, String authorLabel, String source, Integer restoredFrom) {
        public Stamp(String authorId, String authorLabel, String source) {
            this(authorId, authorLabel, source, null);
        }

        /**
         * A restore of version {@code number}: source {@code restore} for a person, but an agent's credential keeps
         * {@code agent} so History shows who really did it; {@code restoredFrom} says it was a restore either way.
         */
        public Stamp restoring(int number) {
            return new Stamp(authorId, authorLabel, AGENT.equals(source) ? AGENT : RESTORE, number);
        }
    }

    public record Summary(int number, String contentHash, Long sizeBytes, String authorUserId, String authorLabel,
                          String source, String name, Integer restoredFrom, OffsetDateTime createdAt) { }

    public record Page(List<Summary> versions, String nextCursor) { }

    /**
     * Source of a save from how the request authenticated: a browser session is {@code web}, a bearer token
     * {@code api}, and an API key or run token (the CLI and MCP, so agents) {@code agent}.
     */
    public static String sourceFor(String credentialType) {
        return sourceFor(credentialType, null);
    }

    /**
     * As {@link #sourceFor(String)}, but a bearer token from a client that identifies itself as {@code web} through
     * {@code X-Conductor-Client} (the browser app sends its JWT in the Authorization header) is {@code web} too.
     */
    public static String sourceFor(String credentialType, String clientHeader) {
        return switch (credentialType == null ? "UNKNOWN" : credentialType) {
            case "JWT_COOKIE" -> WEB;
            case "JWT_HEADER" -> clientHeader != null && WEB.equalsIgnoreCase(clientHeader.trim()) ? WEB : API;
            case "USER_API_KEY", "PROJECT_API_KEY", "RUN_TOKEN" -> AGENT;
            default -> API;
        };
    }

    /**
     * Adds the next version of {@code locked}. Call it only in the transaction that holds the document row's lock
     * (the save's commit step): the lock is what makes the next number safe, and the unique (document, number)
     * constraint is the backstop. Numbers are never reused because versions are only removed with their document.
     * Returns the new version's summary for a restore, null for any other save or when there is nothing to record
     * (see {@link #hasContent}).
     */
    public Summary record(Document locked, String contentHash, Long sizeBytes, Stamp stamp) {
        if (!hasContent(contentHash, sizeBytes)) {
            return null;
        }
        String id = UUID.randomUUID().toString();
        versionRepository.insertNext(id, locked.getId(), contentHash, sizeBytes,
                locked.getContentType(), locked.getStoragePath(), stamp.authorId(), stamp.authorLabel(),
                stamp.source(), stamp.restoredFrom(), OffsetDateTime.now());
        // Only a restore answers with the version it made, so only a restore pays for reading it back (every save
        // is held to a small query budget).
        return stamp.restoredFrom() == null ? null
                : versionRepository.findById(id).map(v -> summariesOf(List.of(v)).get(0)).orElse(null);
    }

    /**
     * Whether a save made something worth a version: a null hash means no content was saved and 0 bytes means empty
     * text, and a version of neither can be read back or compared. Shared by every kind of document.
     */
    public static boolean hasContent(String contentHash, Long sizeBytes) {
        return contentHash != null && (sizeBytes == null || sizeBytes > 0);
    }

    /** The newest version of a document, or empty. */
    public java.util.Optional<Summary> latest(String documentId) {
        return versionRepository.findPage(documentId, Integer.MAX_VALUE, PageRequest.of(0, 1)).stream().findFirst()
                .map(v -> summariesOf(List.of(v)).get(0));
    }

    /** Newest first. The cursor is the last number of the previous page. */
    public Page list(String documentId, Integer limit, String cursor) {
        return list(documentId, limit, cursor, false);
    }

    /** As {@link #list(String, Integer, String)}; {@code namedOnly} filters in SQL, before paging. */
    public Page list(String documentId, Integer limit, String cursor, boolean namedOnly) {
        int size = pageSize(limit);
        int before = beforeNumber(cursor);
        PageRequest window = PageRequest.of(0, size + 1);
        List<DocumentVersion> rows = namedOnly ? versionRepository.findNamedPage(documentId, before, window)
                : versionRepository.findPage(documentId, before, window);
        boolean more = rows.size() > size;
        List<DocumentVersion> page = more ? rows.subList(0, size) : rows;
        List<Summary> summaries = summariesOf(page);
        String next = more ? String.valueOf(page.get(page.size() - 1).getVersionNumber()) : null;
        return new Page(summaries, next);
    }

    /** The page size asked for, held to 1..{@link #MAX_LIMIT}; {@link #DEFAULT_LIMIT} when none. Shared by every kind of document. */
    public static int pageSize(Integer limit) {
        return limit == null ? DEFAULT_LIMIT : Math.max(1, Math.min(limit, MAX_LIMIT));
    }

    /** The version number a page starts below: the cursor's, or no bound for the first page. */
    public static int beforeNumber(String cursor) {
        if (cursor == null || cursor.isBlank()) {
            return Integer.MAX_VALUE;
        }
        try {
            return Integer.parseInt(cursor);
        } catch (NumberFormatException e) {
            throw new BusinessException("cursor is not one this endpoint returned");
        }
    }

    public static final int MAX_NAME_LENGTH = 100;

    /**
     * A version name as stored: trimmed, null when blank (clears it). Over 100 characters or any control character
     * (newlines included) is a 422. Shared by every kind of document.
     */
    public static String normalizeName(String rawName) {
        String name = rawName == null ? "" : rawName.strip();
        if (name.length() > MAX_NAME_LENGTH) {
            throw new UnprocessableEntityException("A version name is at most " + MAX_NAME_LENGTH + " characters.");
        }
        if (name.codePoints().anyMatch(Character::isISOControl)) {
            throw new UnprocessableEntityException("A version name cannot contain control characters or line breaks.");
        }
        return name.isEmpty() ? null : name;
    }

    /**
     * Sets, changes or clears (blank) a version's name. Trimmed; over 100 characters or any control character
     * (newlines included) is a 422. Returns the updated summary, or empty when there is no such version.
     */
    @org.springframework.transaction.annotation.Transactional
    public java.util.Optional<Summary> rename(String documentId, int number, String rawName) {
        int changed = versionRepository.updateName(documentId, number, normalizeName(rawName));
        if (changed == 0) {
            return java.util.Optional.empty();
        }
        return versionRepository.findByDocumentIdAndVersionNumber(documentId, number)
                .map(v -> summariesOf(List.of(v)).get(0));
    }

    /** Moves this document's versions of {@code hash} onto the hash-named object at {@code path}. */
    public void pointAtHashNamed(String documentId, String hash, String path) {
        versionRepository.pointAtHashNamed(documentId, hash, path);
    }

    /** One version with the storage object its text lives in. */
    public record Located(Summary summary, String storagePath) { }

    /** One version by number, or empty. */
    public java.util.Optional<Located> find(String documentId, int number) {
        return versionRepository.findByDocumentIdAndVersionNumber(documentId, number)
                .map(v -> new Located(summariesOf(List.of(v)).get(0), v.getStoragePath()));
    }

    private List<Summary> summariesOf(List<DocumentVersion> page) {
        Map<String, String> names = namesOf(page);
        return page.stream().map(v -> new Summary(v.getVersionNumber(), v.getContentHash(),
                v.getSizeBytes(), v.getAuthorId(),
                authorText(v, names),
                v.getSource(), v.getName(), v.getRestoredFrom(), v.getCreatedAt())).toList();
    }

    private static String authorText(DocumentVersion v, Map<String, String> names) {
        return attribution(v.getAuthorId(), v.getAuthorLabel(), names.get(v.getAuthorId()));
    }

    /**
     * Who a version shows as: the owner's name; a key's name alone; or both, "owner via key", for a save made with a
     * user's key (the person first, so a list of saves reads by who made them). {@code ownerName} is the author user's name, null when it is not known. Shared by every kind of
     * document.
     */
    public static String attribution(String authorId, String label, String ownerName) {
        if (authorId == null) {
            return label;
        }
        String owner = ownerName == null ? "Unknown" : ownerName;
        return label == null || label.isBlank() ? owner : owner + " via " + label;
    }

    /** A user's name, falling back to their email. */
    public static String nameOf(User user) {
        return user.getName() != null && !user.getName().isBlank() ? user.getName() : user.getEmail();
    }

    private Map<String, String> namesOf(List<DocumentVersion> versions) {
        Set<String> ids = versions.stream().map(DocumentVersion::getAuthorId).filter(java.util.Objects::nonNull)
                .collect(Collectors.toSet());
        Map<String, String> names = new HashMap<>();
        if (!ids.isEmpty()) {
            for (User user : userRepository.findAllById(ids)) {
                names.put(user.getId(), nameOf(user));
            }
        }
        return names;
    }
}
