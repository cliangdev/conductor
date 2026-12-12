package com.conductor.trash;

import com.conductor.entity.User;
import com.conductor.knowledge.page.KnowledgePage;
import com.conductor.knowledge.page.KnowledgePageService;
import com.conductor.repository.UserRepository;
import org.springframework.jdbc.core.JdbcTemplate;
import com.conductor.search.SearchIndexWriter;
import org.springframework.stereotype.Component;

import java.time.OffsetDateTime;
import java.util.HashMap;
import java.util.List;
import java.util.Optional;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;

/** Wiki pages in the trash (deleted or dismissed since the trash existed; older tombstones are not listed). */
@Component
public class WikiPageTrashSource implements TrashSource {

    public static final String KIND = "wiki_page";

    private final KnowledgePageService pages;
    private final UserRepository users;
    private final JdbcTemplate jdbc;
    private final SearchIndexWriter searchIndex;
    private final TrashPurger purger;

    public WikiPageTrashSource(KnowledgePageService pages, UserRepository users, JdbcTemplate jdbc,
                               SearchIndexWriter searchIndex, TrashPurger purger) {
        this.pages = pages;
        this.users = users;
        this.jdbc = jdbc;
        this.searchIndex = searchIndex;
        this.purger = purger;
    }

    @Override
    public String kind() {
        return KIND;
    }

    @Override
    public List<TrashItem> list(String projectId) {
        List<KnowledgePage> trashed = pages.getTrashedPages(projectId);
        if (trashed.isEmpty()) {
            return List.of();
        }
        Set<String> userIds = trashed.stream().map(KnowledgePage::getDeletedBy).filter(id -> id != null)
                .collect(Collectors.toSet());
        Map<String, User> byId = new HashMap<>();
        users.findAllById(userIds).forEach(u -> byId.put(u.getId(), u));
        OffsetDateTime now = OffsetDateTime.now();
        return trashed.stream().map(page -> {
            User by = page.getDeletedBy() == null ? null : byId.get(page.getDeletedBy());
            return new TrashItem(KIND, page.getId(), nameOf(page), page.getPath(), linkOf(projectId),
                    by == null ? null : by.getId(), TrashActors.name(by, page.getDeletedByLabel()),
                    page.getDeletedAt(), TrashService.daysLeft(page.getDeletedAt(), now));
        }).toList();
    }

    @Override
    public TrashRestored restore(String projectId, String id) {
        KnowledgePage page = pages.restorePage(projectId, id);
        return new TrashRestored(KIND, page.getId(), nameOf(page), page.getPath());
    }

    private static String nameOf(KnowledgePage page) {
        return page.getTitle() != null && !page.getTitle().isBlank() ? page.getTitle() : page.getPath();
    }

    private static String linkOf(String projectId) {
        return "/app/projects/" + projectId + "/knowledge";
    }

    /**
     * Pages trashed since the trash existed only: an older tombstone (deleted = true, no deleted_at) is not in the trash
     * and is never purged. Revisions (with the DELETE one) and links go with the row (ON DELETE CASCADE).
     */
    @Override
    public TrashPurgeService.Result purgeOlderThan(OffsetDateTime cutoff, int limit) {
        List<TrashPurger.Expired> batch = jdbc.query(
                "SELECT id, project_id FROM knowledge_pages WHERE deleted_at IS NOT NULL AND deleted_at <= ? "
                        + "ORDER BY deleted_at LIMIT ?",
                (rs, n) -> new TrashPurger.Expired(rs.getString("id"), List.of(
                        rs.getString("project_id") + "/knowledge/" + rs.getString("id") + "/")),
                cutoff, limit);
        return purger.purgeBatch(KIND, batch,
                id -> locked("SELECT 1 FROM knowledge_pages WHERE id = ? AND deleted_at IS NOT NULL AND deleted_at <= ? FOR UPDATE",
                        id, cutoff),
                id -> {
                    boolean deleted = jdbc.update(
                            "DELETE FROM knowledge_pages WHERE id = ? AND deleted_at IS NOT NULL AND deleted_at <= ?", id, cutoff) == 1;
                    if (deleted) {
                        searchIndex.remove(SearchIndexWriter.KIND_WIKI_PAGE, id);
                    }
                    return deleted;
                },
                () -> count("SELECT count(*) FROM knowledge_pages WHERE deleted_at IS NOT NULL AND deleted_at <= ?", cutoff));
    }

    /** A page whose deleted_at is null (a live page, or an older tombstone) is never selected. */
    @Override
    public void purgeNow(String projectId, String id) {
        Optional<TrashPurger.Expired> item = jdbc.query(
                "SELECT id, project_id FROM knowledge_pages WHERE id = ? AND project_id = ? AND deleted_at IS NOT NULL",
                (rs, n) -> new TrashPurger.Expired(rs.getString("id"), List.of(
                        rs.getString("project_id") + "/knowledge/" + rs.getString("id") + "/")),
                id, projectId).stream().findFirst();
        purger.purgeNow(KIND, id, item,
                pageId -> locked("SELECT 1 FROM knowledge_pages WHERE id = ? AND project_id = ? AND deleted_at IS NOT NULL FOR UPDATE",
                        pageId, projectId),
                pageId -> {
                    boolean deleted = jdbc.update(
                            "DELETE FROM knowledge_pages WHERE id = ? AND project_id = ? AND deleted_at IS NOT NULL",
                            pageId, projectId) == 1;
                    if (deleted) {
                        searchIndex.remove(SearchIndexWriter.KIND_WIKI_PAGE, pageId);
                    }
                    return deleted;
                });
    }

    /** Locks the matching row until the purge's transaction ends; false when nothing matches. */
    private boolean locked(String sql, Object... args) {
        return !jdbc.queryForList(sql, Integer.class, args).isEmpty();
    }

    private long count(String sql, Object... args) {
        Long n = jdbc.queryForObject(sql, Long.class, args);
        return n == null ? 0 : n;
    }
}
