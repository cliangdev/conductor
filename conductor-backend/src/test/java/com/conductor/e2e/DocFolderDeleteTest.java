package com.conductor.e2e;

import com.conductor.support.AbstractE2ETest;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;

import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * TP-124 (characterization, COND-161): deleting a folder deletes it and its subfolders, and its docs move to the
 * Workspace root. Written before the trash change and must keep passing after it: a folder delete is not a doc delete.
 */
@SuppressWarnings({"rawtypes", "unchecked"})
class DocFolderDeleteTest extends AbstractE2ETest {

    @Autowired JdbcTemplate jdbc;

    HttpHeaders admin;
    String projectId;

    @BeforeEach
    void setUp() {
        String tag = UUID.randomUUID().toString().substring(0, 8);
        var login = rest.postForEntity(url("/api/v1/auth/local"),
                Map.of("email", "admin-" + tag + "@fd.test", "password", "conductor"), Map.class);
        admin = new HttpHeaders();
        admin.setBearerAuth((String) login.getBody().get("accessToken"));
        admin.setContentType(MediaType.APPLICATION_JSON);
        projectId = (String) post("/api/v1/projects", Map.of("name", "FD " + tag, "description", "t")).get("id");
    }

    @Test
    void deletingAFolderMovesItsDocsToTheRootAndRemovesTheFolderAndSubfolders() {
        String folder = (String) post(docs() + "/folders", Map.of("name", "Specs")).get("id");
        String sub = (String) post(docs() + "/folders", Map.of("name", "Old", "parentId", folder)).get("id");
        String inFolder = (String) post(docs(), Map.of("title", "Plan", "content", "one", "folderId", folder)).get("id");
        post(docs(), Map.of("title", "Elsewhere", "content", "two", "folderId", sub));

        var deleted = rest.exchange(url(docs() + "/folders/" + folder), HttpMethod.DELETE,
                new HttpEntity<>(admin), Void.class);

        assertThat(deleted.getStatusCode()).isEqualTo(HttpStatus.NO_CONTENT);
        List<Map> folders = rest.exchange(url(docs() + "/folders"), HttpMethod.GET, new HttpEntity<>(admin),
                List.class).getBody();
        assertThat(folders).isEmpty();
        List<Map> all = rest.exchange(url(docs() + "?recursive=true"), HttpMethod.GET, new HttpEntity<>(admin),
                List.class).getBody();
        assertThat(all).extracting(d -> d.get("title")).containsExactlyInAnyOrder("Plan", "Elsewhere");
        assertThat(all).allSatisfy(d -> assertThat(d.get("folderId")).isNull());
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM doc_versions WHERE doc_id = ?", Integer.class, inFolder))
                .isEqualTo(1);
    }

    private String docs() {
        return "/api/v1/projects/" + projectId + "/docs";
    }

    private Map<String, Object> post(String path, Map<String, Object> body) {
        var resp = rest.exchange(url(path), HttpMethod.POST, new HttpEntity<>(body, admin), Map.class);
        assertThat(resp.getStatusCode().is2xxSuccessful()).as(String.valueOf(resp.getBody())).isTrue();
        return resp.getBody();
    }
}
