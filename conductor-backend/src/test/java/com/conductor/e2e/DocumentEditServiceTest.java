package com.conductor.e2e;

import com.conductor.service.DocumentContent;
import com.conductor.support.AbstractE2ETest;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * One exact-match edit saved through the hash check (COND-124): the saved content is the old content with that one
 * span replaced, nothing else; the response is small whatever the document size; refusals save nothing and never
 * echo document text. Over HTTP against real Postgres.
 */
class DocumentEditServiceTest extends AbstractE2ETest {

    private static final String V1 = "# Plan\nKeep this line\nShipping date is March\nlast line";

    @Autowired JdbcTemplate jdbc;

    HttpHeaders admin;
    String projectId;
    String workItemId;
    String documentId;

    @BeforeEach
    @SuppressWarnings("unchecked")
    void setUp() {
        String tag = UUID.randomUUID().toString().substring(0, 8);
        var login = rest.postForEntity(url("/api/v1/auth/local"),
                Map.of("email", "admin-" + tag + "@doc-edit.test", "password", "conductor"), Map.class);
        admin = bearer((String) login.getBody().get("accessToken"));
        projectId = (String) post("/api/v1/projects", Map.of("name", "Edit " + tag, "description", "t")).get("id");
        workItemId = (String) post("/api/v2/projects/" + projectId + "/work-items",
                Map.of("title", "PRD", "type", "PRD", "workflow", "ENGINEERING")).get("id");
        documentId = seed("spec.md", V1);
    }

    /** TP-15 */
    @Test
    @SuppressWarnings("unchecked")
    void oneEditWhoseOldTextOccursOnceIsSavedAndReturnsTheNewHash() {
        var ok = edit("spec.md", DocumentContent.sha256Hex(V1), "Shipping date is March", "Shipping date is April");

        String expected = "# Plan\nKeep this line\nShipping date is April\nlast line";
        assertThat(ok.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(ok.getBody().get("contentHash")).isEqualTo(DocumentContent.sha256Hex(expected));
        assertThat(ok.getBody().get("replacements")).isEqualTo(1);
        assertThat(stored("spec.md")).isEqualTo(expected);
        var read = rest.exchange(url("/api/v2/projects/" + projectId + "/work-items/" + workItemId
                + "/documents/by-filename/spec.md"), HttpMethod.GET, new HttpEntity<>(admin), Map.class);
        assertThat(read.getBody().get("contentHash")).isEqualTo(ok.getBody().get("contentHash"));
        assertThat(read.getBody().get("contentType")).isEqualTo("text/markdown");
    }

    /** Contract invariant: exactly the old content with that one span replaced, however odd the text. */
    @Test
    void theSavedContentIsExactlyTheOldContentWithOneSpanReplaced() {
        record Case(String content, String oldText, String newText) { }
        List<Case> cases = List.of(
                new Case("a (b|c)* [x] \\d $1 ^$ .+ end", "(b|c)* [x] \\d $1", "$1 \\1 ${x} $0 (z)"),
                new Case("one\ntwo\nthree\nfour", "two\nthree", "2\n3\n3.5"),
                new Case("héllo wörld 🎉 done 🎉x", "wörld 🎉 done", "мир 👩‍👩‍👧 ok"),
                new Case("start middle end", "start", "BEGIN"),
                new Case("start middle end", "end", "FINISH"),
                new Case("Case case CASE", "case", "x"),
                new Case("  padded  \n", "  padded  \n", ""),
                new Case("tabs\tand \"quotes\"", "\t", " "));
        int n = 0;
        for (Case c : cases) {
            String filename = "case-" + n++ + ".md";
            seed(filename, c.content());
            var ok = edit(filename, DocumentContent.sha256Hex(c.content()), c.oldText(), c.newText());
            int at = c.content().indexOf(c.oldText());
            String expected = c.content().substring(0, at) + c.newText() + c.content().substring(at + c.oldText().length());
            assertThat(ok.getStatusCode()).as(c.oldText()).isEqualTo(HttpStatus.OK);
            assertThat(stored(filename)).as(c.oldText()).isEqualTo(expected);
            assertThat(ok.getBody().get("contentHash")).isEqualTo(DocumentContent.sha256Hex(expected));
        }
    }

    @Test
    void matchingIsCaseSensitiveAndNeverTrims() {
        String before = V1;
        var refused = edit("spec.md", DocumentContent.sha256Hex(V1), "keep this line", "x");
        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        refused = edit("spec.md", DocumentContent.sha256Hex(V1), " Keep this line", "x");
        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(stored("spec.md")).isEqualTo(before);
    }

    /** TP-16 */
    @Test
    void oldTextWithNoMatchIs422AndNothingIsSaved() {
        var before = snapshot();
        var refused = edit("spec.md", DocumentContent.sha256Hex(V1), "Shipping date is June", "x");

        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(refused.getBody().get("detail")).isEqualTo("no match for edit 1 of 1");
        assertThat(refused.getBody().toString()).doesNotContain("Shipping").doesNotContain("Keep this");
        assertThat(snapshot()).isEqualTo(before);
    }

    @Test
    void requestsThisVersionCannotHonourAreRefusedWith422AndSaveNothing() {
        String hash = DocumentContent.sha256Hex(V1);
        String twice = "dup dup";
        seed("dup.md", twice);
        var before = snapshot();
        var dupBefore = jdbc.queryForList("SELECT * FROM documents WHERE filename = 'dup.md' AND work_item_id = ?",
                workItemId);

        List<ResponseEntity<Map>> refusals = new ArrayList<>();
        refusals.add(patch("spec.md", Map.of("baseContentHash", hash, "edits", List.of(
                Map.of("oldText", "Plan", "newText", "A"), Map.of("oldText", "last", "newText", "B")))));
        refusals.add(patch("dup.md", Map.of("baseContentHash", DocumentContent.sha256Hex(twice),
                "edits", List.of(Map.of("oldText", "dup", "newText", "x")))));
        refusals.add(patch("spec.md", Map.of("baseContentHash", hash, "edits", List.of(
                Map.of("oldText", "Plan", "newText", "A", "replaceAll", true)))));
        refusals.add(patch("spec.md", Map.of("baseContentHash", hash, "edits", List.of(
                Map.of("oldText", "", "newText", "A")))));
        refusals.add(patch("spec.md", Map.of("baseContentHash", hash, "edits", List.of(
                Map.of("oldText", "Plan", "newText", "Plan")))));
        refusals.add(patch("spec.md", Map.of("baseContentHash", hash, "edits", List.of())));

        for (var r : refusals) {
            assertThat(r.getStatusCode()).as(String.valueOf(r.getBody())).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
            assertThat(r.getBody().toString()).doesNotContain("Keep this").doesNotContain("last line");
        }
        assertThat(snapshot()).isEqualTo(before);
        assertThat(jdbc.queryForList("SELECT * FROM documents WHERE filename = 'dup.md' AND work_item_id = ?",
                workItemId)).isEqualTo(dupBefore);
    }

    @Test
    void replaceAllFalseIsAccepted() {
        var ok = patch("spec.md", Map.of("baseContentHash", DocumentContent.sha256Hex(V1), "edits", List.of(
                Map.of("oldText", "Plan", "newText", "Spec", "replaceAll", false))));
        assertThat(ok.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(stored("spec.md")).startsWith("# Spec\n");
    }

    @Test
    void aMissingOrBlankBaseHashIs428AndNothingIsSaved() {
        var before = snapshot();
        var none = patch("spec.md", Map.of("edits", List.of(Map.of("oldText", "Plan", "newText", "x"))));
        var blank = patch("spec.md", Map.of("baseContentHash", " ", "edits",
                List.of(Map.of("oldText", "Plan", "newText", "x"))));
        for (var r : List.of(none, blank)) {
            assertThat(r.getStatusCode()).isEqualTo(HttpStatus.PRECONDITION_REQUIRED);
            assertThat(String.valueOf(r.getBody().get("detail"))).contains("Read it first").contains("baseContentHash");
        }
        assertThat(snapshot()).isEqualTo(before);
    }

    @Test
    void aStaleBaseHashIs409WithTheCurrentHashAndNothingIsSaved() {
        var before = snapshot();
        var stale = edit("spec.md", DocumentContent.sha256Hex("something older"), "Plan", "x");
        assertThat(stale.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(stale.getBody().get("currentContentHash")).isEqualTo(DocumentContent.sha256Hex(V1));
        assertThat(stale.getBody().toString()).doesNotContain("Keep this");
        assertThat(snapshot()).isEqualTo(before);
    }

    @Test
    void aMissingDocumentIs404AndAnEditNeverCreatesOne() {
        var missing = edit("nope.md", DocumentContent.sha256Hex("x"), "a", "b");
        assertThat(missing.getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM documents WHERE work_item_id = ? AND filename = 'nope.md'",
                Integer.class, workItemId)).isZero();
    }

    @Test
    void theNewHashChainsIntoTheNextEditWithoutReReading() {
        String h1 = DocumentContent.sha256Hex(V1);
        var first = edit("spec.md", h1, "Plan", "Spec");
        var second = edit("spec.md", (String) first.getBody().get("contentHash"), "last line", "final line");
        assertThat(second.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(stored("spec.md")).isEqualTo("# Spec\nKeep this line\nShipping date is March\nfinal line");
    }

    @Test
    @SuppressWarnings("unchecked")
    void anEditMovesOrOrphansOpenCommentsLikeAPut() {
        Map<String, Object> kept = comment("Keep this line");
        Map<String, Object> gone = comment("Shipping date is March");

        edit("spec.md", DocumentContent.sha256Hex(V1), "Shipping date is March", "Shipping date is April");

        var threads = rest.exchange(url("/api/v2/projects/" + projectId + "/comments?workItemId=" + workItemId
                + "&documentId=" + documentId), HttpMethod.GET, new HttpEntity<>(admin), List.class).getBody();
        Map<String, Object> keptNow = byId(threads, kept.get("id"));
        Map<String, Object> goneNow = byId(threads, gone.get("id"));
        assertThat(keptNow).containsEntry("anchorStatus", "ANCHORED");
        assertThat(goneNow).containsEntry("anchorStatus", "ORPHANED");
    }

    /** TP-34 */
    @Test
    void anEditToA2point3MbDocumentReturnsUnder1000Characters() {
        String line = "The quick brown fox jumps over the lazy dog, again and again and again.\n";
        String big = line.repeat(32_000) + "NEEDLE here\n" + line.repeat(100);
        assertThat(big.length()).isGreaterThan(2_300_000);
        seed("big.md", big);

        var raw = rest.exchange(docUrl("big.md"), HttpMethod.PATCH, new HttpEntity<>(
                Map.of("baseContentHash", DocumentContent.sha256Hex(big), "edits",
                        List.of(Map.of("oldText", "NEEDLE", "newText", "HAYSTACK"))), admin), String.class);

        assertThat(raw.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(raw.getBody().length()).isLessThan(1000);
        assertThat(raw.getBody()).contains("HAYSTACK here").contains("\"replacements\":1")
                .contains(DocumentContent.sha256Hex(big.replace("NEEDLE", "HAYSTACK")));
    }

    @Test
    void theExcerptShowsTheChangedLinesWithTwoLinesOfContext() {
        String content = "l1\nl2\nl3\nl4\nl5\nl6\nl7\nl8\nl9";
        seed("ctx.md", content);
        var ok = edit("ctx.md", DocumentContent.sha256Hex(content), "l5", "L5");
        String changes = (String) ok.getBody().get("changes");
        assertThat(changes).contains("l3").contains("l4").contains("L5").contains("l6").contains("l7")
                .doesNotContain("l2").doesNotContain("l8").doesNotContain("l9").doesNotContain("l5");
        assertThat(changes.length()).isLessThanOrEqualTo(600);
    }

    @Test
    void aHugeSingleLineAndAHugeNewTextStillGiveASmallResponseWithAVisibleCut() {
        String oneLine = "x".repeat(2_000_000) + "TARGET" + "y".repeat(10);
        seed("line.md", oneLine);
        var a = rest.exchange(docUrl("line.md"), HttpMethod.PATCH, new HttpEntity<>(
                Map.of("baseContentHash", DocumentContent.sha256Hex(oneLine), "edits",
                        List.of(Map.of("oldText", "TARGET", "newText", "DONE"))), admin), String.class);
        assertThat(a.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(a.getBody().length()).isLessThan(1000);

        String hugeNew = "z\"\n".repeat(170_000); // 500 KB of quotes and newlines: worst case for escaping
        var b = rest.exchange(docUrl("spec.md"), HttpMethod.PATCH, new HttpEntity<>(
                Map.of("baseContentHash", DocumentContent.sha256Hex(V1), "edits",
                        List.of(Map.of("oldText", "Keep this line", "newText", hugeNew))), admin), String.class);
        assertThat(b.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(b.getBody().length()).isLessThan(1000);
        assertThat(b.getBody()).contains("truncated");
        assertThat(stored("spec.md")).contains(hugeNew);
    }

    // ---------------------------------------------------------------------------------------------------

    private String docUrl(String filename) {
        return url("/api/v2/projects/" + projectId + "/work-items/" + workItemId + "/documents/" + filename);
    }

    private String seed(String filename, String content) {
        var resp = rest.exchange(docUrl(filename), HttpMethod.PUT,
                new HttpEntity<>(Map.of("content", content, "contentType", "text/markdown"), admin), Map.class);
        assertThat(resp.getStatusCode()).isEqualTo(HttpStatus.CREATED);
        return (String) resp.getBody().get("id");
    }

    @SuppressWarnings("rawtypes")
    private ResponseEntity<Map> edit(String filename, String base, String oldText, String newText) {
        return patch(filename, Map.of("baseContentHash", base,
                "edits", List.of(Map.of("oldText", oldText, "newText", newText))));
    }

    @SuppressWarnings("rawtypes")
    private ResponseEntity<Map> patch(String filename, Map<String, Object> body) {
        return rest.exchange(docUrl(filename), HttpMethod.PATCH, new HttpEntity<>(body, admin), Map.class);
    }

    private String stored(String filename) {
        return jdbc.queryForObject("SELECT content FROM documents WHERE work_item_id = ? AND filename = ?",
                String.class, workItemId, filename);
    }

    private List<Map<String, Object>> snapshot() {
        List<Map<String, Object>> rows = new ArrayList<>(jdbc.queryForList("SELECT * FROM documents WHERE id = ?",
                documentId));
        rows.addAll(jdbc.queryForList("SELECT * FROM comments WHERE document_id = ? ORDER BY id", documentId));
        return rows;
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> comment(String quote) {
        return post("/api/v2/projects/" + projectId + "/comments", Map.of(
                "target", Map.of("workItemId", workItemId, "documentId", documentId),
                "content", "note", "anchor", Map.of("exact", quote)));
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> byId(List<?> threads, Object id) {
        return threads.stream().map(t -> (Map<String, Object>) t).filter(t -> id.equals(t.get("id")))
                .findFirst().orElseThrow();
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> post(String path, Map<String, Object> body) {
        var resp = rest.exchange(url(path), HttpMethod.POST, new HttpEntity<>(body, admin), Map.class);
        assertThat(resp.getStatusCode()).as(String.valueOf(resp.getBody())).isEqualTo(HttpStatus.CREATED);
        return resp.getBody();
    }

    private static HttpHeaders bearer(String token) {
        HttpHeaders headers = new HttpHeaders();
        headers.setBearerAuth(token);
        headers.setContentType(MediaType.APPLICATION_JSON);
        return headers;
    }
}
