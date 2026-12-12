package com.conductor.e2e;

import com.conductor.controller.ProjectDocsController;
import com.conductor.service.DocCommentService;
import com.conductor.service.DocFolderService;
import com.conductor.service.DocVersionService;
import com.conductor.service.DocumentContent;
import com.conductor.service.ProjectActor;
import com.conductor.service.ProjectDocService;
import com.conductor.service.ProjectSecurityService;
import com.conductor.service.StorageService;
import com.conductor.generated.model.UpdateDocRequest;
import com.conductor.exception.PreconditionRequiredException;
import com.conductor.support.AbstractE2ETest;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;

import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * Overwriting a Project Doc needs the hash of the version the writer started from (COND-145): a stale one is a
 * 409 carrying the current hash, a missing one a 428 for clients held to the rule (CLI 0.73.0 and later, or
 * everyone when the legacy switch is on). Older clients and the web app of an older tab are let through with a
 * deprecation warning. Creates need no hash. Everything but the switch runs over HTTP against real Postgres.
 */
class ProjectDocConflictTest extends AbstractE2ETest {

    private HttpHeaders strict;
    private String projectId;
    private String docId;

    @BeforeEach
    @SuppressWarnings("unchecked")
    void setUp() {
        String tag = UUID.randomUUID().toString().substring(0, 8);
        var login = rest.postForEntity(url("/api/v1/auth/local"),
                Map.of("email", "admin-" + tag + "@doc-conflict.test", "password", "conductor"), Map.class);
        strict = headers((String) login.getBody().get("accessToken"), "cli/0.73.0");
        projectId = (String) post("/api/v1/projects", Map.of("name", "Docs " + tag, "description", "t")).get("id");
        docId = (String) post(docs(), Map.of("title", "Plan", "content", "version one")).get("id");
    }

    /** TP-45 / AC-P0-3.1 / AC-P0-3.2 */
    @Test
    void secondSaveFromTheSameBaseIs409ThenReplaceWithTheNewBaseMakesTheNextVersion() {
        String base = hashOf(get());
        assertThat(put(Map.of("content", "version two", "baseContentHash", base), strict).getStatusCode())
                .isEqualTo(HttpStatus.OK);
        int versionsAfterFirst = versions().size();

        var refused = put(Map.of("content", "mine", "baseContentHash", base), strict);

        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(refused.getBody().get("currentContentHash")).isEqualTo(DocumentContent.sha256Hex("version two"));
        assertThat(String.valueOf(refused.getBody())).doesNotContain("version two").doesNotContain("mine");
        assertThat(get().get("content")).isEqualTo("version two");
        assertThat(versions()).hasSize(versionsAfterFirst);

        var replaced = put(Map.of("content", "mine", "baseContentHash", hashOf(get())), strict);

        assertThat(replaced.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(get().get("content")).isEqualTo("mine");
        assertThat(versions()).hasSize(versionsAfterFirst + 1);
        assertThat(versionContents()).contains("version one", "version two", "mine");
    }

    /** TP-46 / AC-P0-3.3: the hash-less overwrite of a client held to the rule saves nothing. */
    @Test
    void anOverwriteWithoutABaseHashFromCli072Is428AndSavesNothing() {
        int versionsBefore = versions().size();

        var refused = put(Map.of("content", "sneaky"), strict);

        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.PRECONDITION_REQUIRED);
        assertThat(String.valueOf(refused.getBody().get("detail"))).contains("Update your Conductor client");
        assertThat(refused.getHeaders().getFirst("Deprecation")).isNull();
        assertThat(get().get("content")).isEqualTo("version one");
        assertThat(versions()).hasSize(versionsBefore);
    }

    /** TP-46: a blank hash counts as missing; creating a doc needs none. */
    @Test
    void aBlankHashIs428AndCreatingNeedsNoHash() {
        assertThat(put(Map.of("content", "x", "baseContentHash", " "), strict).getStatusCode())
                .isEqualTo(HttpStatus.PRECONDITION_REQUIRED);
        var created = rest.exchange(url(docs()), HttpMethod.POST,
                new HttpEntity<>(Map.of("title", "Another", "content", "fresh"), strict), Map.class);
        assertThat(created.getStatusCode()).isEqualTo(HttpStatus.CREATED);
    }

    /** TP-303: an older CLI, no header, and an older web tab are allowed, with the deprecation headers. */
    @Test
    void olderClientsMayStillOverwriteWithoutAHashAndAreToldToUpdate() {
        for (String client : new String[] {"cli/0.71.0", "web", null}) {
            HttpHeaders legacy = headers(strict.getFirst(HttpHeaders.AUTHORIZATION).substring(7), client);

            var accepted = put(Map.of("content", "from " + client), legacy);

            assertThat(accepted.getStatusCode()).as(String.valueOf(client)).isEqualTo(HttpStatus.OK);
            assertThat(accepted.getHeaders().getFirst("Deprecation")).isEqualTo("true");
            assertThat(accepted.getHeaders().getFirst("Warning")).startsWith("299 -")
                    .contains("Update the Conductor CLI");
            assertThat(get().get("content")).isEqualTo("from " + client);
        }
    }

    /** TP-303: a stale hash is 409 whoever sends it. */
    @Test
    void aStaleHashIs409ForALegacyClientToo() {
        HttpHeaders web = headers(strict.getFirst(HttpHeaders.AUTHORIZATION).substring(7), "web");

        var refused = put(Map.of("content", "x", "baseContentHash", DocumentContent.sha256Hex("old")), web);

        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(refused.getBody().get("currentContentHash")).isEqualTo(DocumentContent.sha256Hex("version one"));
    }

    /** The editor needs the hash to start from: GET returns it. */
    @Test
    void getReturnsTheContentHashTheEditorStartsFrom() {
        assertThat(hashOf(get())).isEqualTo(DocumentContent.sha256Hex("version one"));
    }

    /** Checkbox toggles stay line-level and exempt. */
    @Test
    void taskToggleNeedsNoHash() {
        String task = (String) post(docs(), Map.of("title", "Tasks", "content", "- [ ] one\n")).get("id");
        var toggled = rest.exchange(url(docs() + "/" + task + "/tasks/1"), HttpMethod.PATCH,
                new HttpEntity<>(Map.of("checked", true), strict), Map.class);
        assertThat(toggled.getStatusCode()).isEqualTo(HttpStatus.OK);
    }

    /** TP-303: with the switch on, a client that would be let through gets the same 428. */
    @Test
    void withTheSwitchOnEveryoneGets428() {
        ProjectDocService service = mock(ProjectDocService.class);
        ProjectSecurityService security = mock(ProjectSecurityService.class);
        when(security.requireProjectEditor("p")).thenReturn(mock(ProjectActor.class));
        when(service.updateDoc(any(), any(), any(), any(), any(), org.mockito.ArgumentMatchers.eq(false)))
                .thenThrow(new PreconditionRequiredException("update"));
        var controller = new ProjectDocsController(mock(DocFolderService.class), service, mock(DocVersionService.class),
                mock(DocCommentService.class), mock(StorageService.class), security,
                mock(com.conductor.search.DocumentSearchService.class), 15, true);

        assertThatThrownBy(() -> controller.updateProjectDoc("p", "d", new UpdateDocRequest().content("x"), "web"))
                .isInstanceOf(PreconditionRequiredException.class);
        verify(service, never()).updateDoc(any(), any(), any(), any(), any(), org.mockito.ArgumentMatchers.eq(true));
    }

    private String docs() {
        return "/api/v1/projects/" + projectId + "/docs";
    }

    private Map<String, Object> get() {
        var resp = rest.exchange(url(docs() + "/" + docId), HttpMethod.GET, new HttpEntity<>(strict), Map.class);
        return resp.getBody();
    }

    private static String hashOf(Map<String, Object> doc) {
        return (String) doc.get("contentHash");
    }

    private ResponseEntity<Map> put(Map<String, Object> body, HttpHeaders headers) {
        return rest.exchange(url(docs() + "/" + docId), HttpMethod.PUT, new HttpEntity<>(body, headers), Map.class);
    }

    @SuppressWarnings("unchecked")
    private List<Map<String, Object>> versions() {
        return rest.exchange(url(docs() + "/" + docId + "/versions"), HttpMethod.GET,
                new HttpEntity<>(strict), List.class).getBody();
    }

    @SuppressWarnings("unchecked")
    private List<String> versionContents() {
        return versions().stream().map(v -> rest.exchange(
                        url(docs() + "/" + docId + "/versions/" + v.get("id")), HttpMethod.GET,
                        new HttpEntity<>(strict), Map.class).getBody().get("content").toString()).toList();
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> post(String path, Map<String, Object> body) {
        var resp = rest.exchange(url(path), HttpMethod.POST, new HttpEntity<>(body, strict), Map.class);
        assertThat(resp.getStatusCode()).as(String.valueOf(resp.getBody())).isEqualTo(HttpStatus.CREATED);
        return resp.getBody();
    }

    private static HttpHeaders headers(String token, String client) {
        HttpHeaders headers = new HttpHeaders();
        headers.setBearerAuth(token);
        headers.setContentType(MediaType.APPLICATION_JSON);
        if (client != null) {
            headers.set("X-Conductor-Client", client);
        }
        return headers;
    }
}
