package com.conductor.trash;

import com.conductor.entity.User;
import com.conductor.knowledge.page.KnowledgePage;
import com.conductor.knowledge.page.KnowledgePageService;
import com.conductor.repository.UserRepository;
import org.springframework.stereotype.Component;

import java.time.OffsetDateTime;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;

/** Wiki pages in the trash (deleted or dismissed since the trash existed; older tombstones are not listed). */
@Component
public class WikiPageTrashSource implements TrashSource {

    public static final String KIND = "wiki_page";

    private final KnowledgePageService pages;
    private final UserRepository users;

    public WikiPageTrashSource(KnowledgePageService pages, UserRepository users) {
        this.pages = pages;
        this.users = users;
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
}
