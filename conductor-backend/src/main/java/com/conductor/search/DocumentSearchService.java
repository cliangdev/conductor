package com.conductor.search;

import com.conductor.entity.DocFolder;
import com.conductor.entity.WorkItem;
import com.conductor.notification.DiscordProvider;
import com.conductor.repository.WorkItemRepository;
import com.conductor.service.DocFolderService;
import com.conductor.service.WorkItemWorkflowService;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.function.Function;
import java.util.stream.Collectors;

/**
 * Ranked full-text search across every kind in {@code document_search_index} (Project Docs, Work Item documents,
 * wiki pages), always inside one Workspace. A hit names its kind and where it lives: a Project Doc's folder path, a
 * Work Item's display id with the document's filename, or a wiki page's path. A hit whose source row is gone (an
 * index row the reconciler has not yet removed) is left out.
 */
@Service
public class DocumentSearchService {

    public static final String ALL = "all";
    private static final Set<String> KINDS = Set.of(SearchIndexWriter.KIND_PROJECT_DOC,
            SearchIndexWriter.KIND_WORK_ITEM_DOCUMENT, SearchIndexWriter.KIND_WIKI_PAGE);

    public record Hit(String kind, String id, String title, String snippet, String folderId, String location,
                      String link, String workItemId, String displayId, String filename, String path) { }

    private final JdbcTemplate jdbc;
    private final DocFolderService folderService;
    private final WorkItemRepository workItems;
    private final WorkItemWorkflowService workflows;

    public DocumentSearchService(JdbcTemplate jdbc, DocFolderService folderService, WorkItemRepository workItems,
                                 WorkItemWorkflowService workflows) {
        this.jdbc = jdbc;
        this.folderService = folderService;
        this.workItems = workItems;
        this.workflows = workflows;
    }

    /** @param kind a single kind, or {@link #ALL}; anything else is an IllegalArgumentException */
    @Transactional(readOnly = true)
    public List<Hit> search(String projectId, String query, String kind, int limit) {
        List<String> kinds = kind == null || ALL.equals(kind) ? List.copyOf(new LinkedHashSet<>(KINDS)) : List.of(kind);
        if (!KINDS.containsAll(kinds)) {
            throw new IllegalArgumentException("Unknown kind '" + kind + "'");
        }
        String marks = kinds.stream().map(k -> "?").collect(Collectors.joining(", "));
        List<Object> args = new ArrayList<>();
        args.add(query);
        args.add(projectId);
        args.add(projectId);
        args.add(projectId);
        args.add(projectId);
        args.addAll(kinds);
        args.add(query);
        args.add(query);
        args.add(limit);
        List<Row> rows = jdbc.query("""
                SELECT i.kind, i.document_id, i.title,
                       ts_headline('english', i.plain_text, websearch_to_tsquery('english', ?),
                                   'StartSel=, StopSel=, MaxFragments=1, MaxWords=35, MinWords=15') AS snippet,
                       pd.folder_id, kp.path AS wiki_path, d.filename, d.work_item_id
                FROM document_search_index i
                LEFT JOIN project_docs pd ON i.kind = 'project_doc' AND pd.id = i.document_id AND pd.project_id = ?
                     AND pd.deleted_at IS NULL
                LEFT JOIN knowledge_pages kp ON i.kind = 'wiki_page' AND kp.id = i.document_id
                     AND kp.project_id = ? AND kp.deleted = false
                LEFT JOIN documents d ON i.kind = 'work_item_document' AND d.id = i.document_id
                     AND d.deleted_at IS NULL
                LEFT JOIN work_items w ON w.id = d.work_item_id AND w.project_id = ?
                WHERE i.project_id = ? AND i.kind IN (%s)
                  AND i.search_vector @@ websearch_to_tsquery('english', ?)
                  AND (pd.id IS NOT NULL OR kp.id IS NOT NULL OR w.id IS NOT NULL)
                ORDER BY ts_rank(i.search_vector, websearch_to_tsquery('english', ?)) DESC, i.kind, i.title
                LIMIT ?
                """.formatted(marks), (rs, n) -> new Row(rs.getString("kind"), rs.getString("document_id"),
                rs.getString("title"), rs.getString("snippet"), rs.getString("folder_id"),
                rs.getString("wiki_path"), rs.getString("filename"), rs.getString("work_item_id")), args.toArray());
        return describe(projectId, rows);
    }

    private record Row(String kind, String id, String title, String snippet, String folderId, String wikiPath,
                       String filename, String workItemId) { }

    private List<Hit> describe(String projectId, List<Row> rows) {
        Map<String, String> folderPaths = rows.stream().anyMatch(r -> r.folderId() != null)
                ? folderPaths(projectId) : Map.of();
        Map<String, WorkItem> items = new HashMap<>();
        Set<String> itemIds = rows.stream().map(Row::workItemId).filter(java.util.Objects::nonNull)
                .collect(Collectors.toSet());
        if (!itemIds.isEmpty()) {
            workItems.findAllById(itemIds).forEach(w -> items.put(w.getId(), w));
        }
        List<Hit> hits = new ArrayList<>();
        for (Row r : rows) {
            hits.add(switch (r.kind()) {
                case SearchIndexWriter.KIND_WIKI_PAGE -> new Hit(r.kind(), r.id(), r.title(), r.snippet(), null,
                        r.wikiPath(), "/app/projects/" + projectId + "/knowledge/page?path=" + encode(r.wikiPath()),
                        null, null, null, r.wikiPath());
                case SearchIndexWriter.KIND_WORK_ITEM_DOCUMENT -> workItemHit(projectId, r, items.get(r.workItemId()));
                default -> {
                    String folder = r.folderId() == null ? "" : folderPaths.getOrDefault(r.folderId(), "");
                    yield new Hit(r.kind(), r.id(), r.title(), r.snippet(), r.folderId(),
                            folder.isEmpty() ? r.title() : folder + "/" + r.title(),
                            "/app/projects/" + projectId + "/docs/" + r.id(), null, null, null, null);
                }
            });
        }
        return hits;
    }

    private Hit workItemHit(String projectId, Row r, WorkItem item) {
        WorkItemRef ref = workItemRef(projectId, r.workItemId(), item);
        String label = ref.displayId() != null ? ref.displayId() : r.workItemId();
        return new Hit(r.kind(), r.id(), r.filename(), r.snippet(), null, label + " / " + r.filename(),
                ref.link() + "?doc=" + encode(r.filename()), r.workItemId(), ref.displayId(), r.filename(), null);
    }

    /** A Work Item as the app names and links it: its display id (null when unknown) and its page's path. */
    public record WorkItemRef(String displayId, String link) { }

    public WorkItemRef workItemRef(String projectId, WorkItem item) {
        return workItemRef(projectId, item.getId(), item);
    }

    /** As above for a Work Item the caller holds only the id of (it may not be inside a transaction). */
    @Transactional(readOnly = true)
    public WorkItemRef workItemRef(String projectId, String workItemId) {
        return workItemRef(projectId, workItemId, workItems.findById(workItemId).orElse(null));
    }

    private WorkItemRef workItemRef(String projectId, String workItemId, WorkItem item) {
        Map<String, Object> meta = new HashMap<>();
        workflows.stampItemContext(meta, projectId, item, null, false);
        String displayId = (String) meta.get("displayId");
        if (displayId == null && item != null && item.getProject() != null && item.getSequenceNumber() != null) {
            displayId = item.getProject().getKey() + "-" + item.getSequenceNumber();
        }
        String area = (String) meta.get("area");
        String noun = (String) meta.get("noun");
        String base = "/app/projects/" + projectId + "/";
        base += area == null || noun == null || displayId == null
                ? "issues/" + workItemId
                : area.toLowerCase(Locale.ROOT) + "/" + DiscordProvider.pluralize(noun).toLowerCase(Locale.ROOT)
                        + "/" + displayId;
        return new WorkItemRef(displayId, base);
    }

    private Map<String, String> folderPaths(String projectId) {
        Map<String, DocFolder> byId = folderService.getFolders(projectId).stream()
                .collect(Collectors.toMap(DocFolder::getId, Function.identity()));
        Map<String, String> paths = new HashMap<>();
        for (DocFolder folder : byId.values()) {
            List<String> names = new ArrayList<>();
            DocFolder current = folder;
            for (int depth = 0; current != null && depth < 64; depth++) {
                names.add(0, current.getName());
                current = current.getParent() == null ? null : byId.get(current.getParent().getId());
            }
            paths.put(folder.getId(), String.join("/", names));
        }
        return paths;
    }

    private static String encode(String value) {
        return URLEncoder.encode(value, StandardCharsets.UTF_8).replace("+", "%20");
    }
}
