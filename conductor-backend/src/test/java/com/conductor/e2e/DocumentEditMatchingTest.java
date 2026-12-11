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
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * The matching rules of edit batches (COND-125): each old text matches exactly once unless replaceAll, a batch is
 * applied in order and is all or nothing, limits and a missing base hash refuse before anything is applied, CRLF
 * documents match LF text. Over HTTP against real Postgres.
 */
class DocumentEditMatchingTest extends AbstractE2ETest {

    private static final String V1 = "# Plan\nKeep this line\nShipping date is March\nlast line";

    @Autowired JdbcTemplate jdbc;

    HttpHeaders admin;
    String projectId;
    String workItemId;
    String documentId;

    @BeforeEach
    void setUp() {
        String tag = UUID.randomUUID().toString().substring(0, 8);
        var login = rest.postForEntity(url("/api/v1/auth/local"),
                Map.of("email", "admin-" + tag + "@doc-match.test", "password", "conductor"), Map.class);
        admin = bearer((String) login.getBody().get("accessToken"));
        projectId = (String) post("/api/v1/projects", Map.of("name", "Match " + tag, "description", "t")).get("id");
        workItemId = (String) post("/api/v2/projects/" + projectId + "/work-items",
                Map.of("title", "PRD", "type", "PRD", "workflow", "ENGINEERING")).get("id");
        documentId = seed("spec.md", V1);
    }

    /** TP-19 */
    @Test
    void oldTextWithSeveralMatchesAndNoReplaceAllIs422NamingTheCount() {
        seed("dup.md", "dup one\ndup two\ndup three");
        var before = snapshot("dup.md");

        var refused = edit("dup.md", DocumentContent.sha256Hex("dup one\ndup two\ndup three"), "dup", "x");

        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat((String) refused.getBody().get("detail")).contains("edit 1 of 1").contains("3 matches")
                .containsIgnoringCase("replaceAll");
        assertThat(refused.getBody()).containsEntry("editIndex", 1).containsEntry("matchCount", 3);
        assertThat(refused.getBody().toString()).doesNotContain("one").doesNotContain("three");
        assertThat(snapshot("dup.md")).isEqualTo(before);
    }

    /** TP-20 */
    @Test
    void aBatchWhereEditTwoOfThreeFailsChangesNothingAndNamesEditTwoOfThree() {
        Map<String, Object> note = comment("Keep this line");
        var before = snapshot("spec.md");
        var refused = batch("spec.md", DocumentContent.sha256Hex(V1), List.of(
                e("Plan", "Spec"), e("not in the document", "x"), e("last line", "final line")));

        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(refused.getBody().get("detail")).isEqualTo("no match for edit 2 of 3");
        assertThat(refused.getBody()).containsEntry("editIndex", 2).doesNotContainKey("matchCount");
        assertThat(snapshot("spec.md")).isEqualTo(before);
        assertThat(note.get("id")).isNotNull();
    }

    @Test
    void aBatchIsAppliedInOrderToTheRunningResultAndCountsReplacements() {
        var ok = batch("spec.md", DocumentContent.sha256Hex(V1), List.of(
                e("Plan", "Spec"), e("# Spec", "# Final spec"), e("March", "April")));

        String expected = "# Final spec\nKeep this line\nShipping date is April\nlast line";
        assertThat(ok.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(ok.getBody()).containsEntry("replacements", 3);
        assertThat(ok.getBody().get("contentHash")).isEqualTo(DocumentContent.sha256Hex(expected));
        assertThat(stored("spec.md")).isEqualTo(expected);
    }

    @Test
    void anEditThatOnlyMatchesBecauseOfAnEarlierEditInTheBatchSucceeds() {
        var ok = batch("spec.md", DocumentContent.sha256Hex(V1), List.of(e("March", "ZZZ-new"), e("ZZZ-new", "May")));
        assertThat(ok.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(stored("spec.md")).contains("Shipping date is May");
    }

    @Test
    void aTextThatBecomesAmbiguousThroughAnEarlierEditIsRefusedWithItsOwnIndex() {
        var refused = batch("spec.md", DocumentContent.sha256Hex(V1), List.of(e("March", "line"), e("line", "x")));
        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(refused.getBody()).containsEntry("editIndex", 2).containsEntry("matchCount", 3);
        assertThat(stored("spec.md")).isEqualTo(V1);
    }

    /** TP-21 */
    @Test
    void noBaseHashIs428TellingTheCallerToReadFirstEvenWhenTheTextDoesNotMatch() {
        var before = snapshot("spec.md");
        var none = patch("spec.md", Map.of("edits", List.of(e("not there", "x"))));
        assertThat(none.getStatusCode()).isEqualTo(HttpStatus.PRECONDITION_REQUIRED);
        assertThat((String) none.getBody().get("detail"))
                .isEqualTo("This document already exists. Read it first, then send its contentHash as baseContentHash.");
        assertThat(snapshot("spec.md")).isEqualTo(before);
    }

    /** TP-23 */
    @Test
    void emptyOldTextOldEqualToNewZeroEditsAndMoreThan50EditsAreRefusedWithNothingSaved() {
        String hash = DocumentContent.sha256Hex(V1);
        var before = snapshot("spec.md");
        List<Map<String, Object>> fifty = new ArrayList<>();
        for (int i = 0; i < 51; i++) {
            fifty.add(e("Plan", "Plan"));
        }
        var empty = batch("spec.md", hash, List.of(e("Plan", "A"), e("", "B")));
        var same = batch("spec.md", hash, List.of(e("Plan", "Plan")));
        var none = batch("spec.md", hash, List.of());
        var tooMany = batch("spec.md", hash, fifty);

        for (var r : List.of(empty, same, none, tooMany)) {
            assertThat(r.getStatusCode()).as(String.valueOf(r.getBody())).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        }
        assertThat(empty.getBody()).containsEntry("editIndex", 2);
        assertThat((String) empty.getBody().get("detail")).isEqualTo("edit 2 of 2: oldText must not be empty");
        assertThat(same.getBody()).containsEntry("editIndex", 1);
        assertThat((String) tooMany.getBody().get("detail")).contains("50").contains("51");
        assertThat(tooMany.getBody()).doesNotContainKey("editIndex");
        assertThat(snapshot("spec.md")).isEqualTo(before);
    }

    /** TP-23: exactly 50 edits are fine. */
    @Test
    void fiftyEditsAreAccepted() {
        String content = "a0 ".repeat(1) + String.join(" ", java.util.stream.IntStream.range(1, 50)
                .mapToObj(i -> "a" + i).toList());
        seed("fifty.md", content);
        List<Map<String, Object>> edits = new ArrayList<>();
        for (int i = 0; i < 50; i++) {
            edits.add(e("a" + i + (i < 49 ? " " : ""), "b" + i + (i < 49 ? " " : "")));
        }
        var ok = batch("fifty.md", DocumentContent.sha256Hex(content), edits);
        assertThat(ok.getStatusCode()).as(String.valueOf(ok.getBody())).isEqualTo(HttpStatus.OK);
        assertThat(ok.getBody()).containsEntry("replacements", 50);
    }

    /** TP-23: a request over 1 MB is refused, over HTTP, before anything is applied. */
    @Test
    void aRequestBodyOver1MbIs413AndNothingIsSaved() {
        var before = snapshot("spec.md");
        String big = "x".repeat(1_100_000);
        var raw = rest.exchange(docUrl("spec.md"), HttpMethod.PATCH, new HttpEntity<>(
                Map.of("baseContentHash", DocumentContent.sha256Hex(V1),
                        "edits", List.of(e("Plan", big))), admin), Map.class);

        assertThat(raw.getStatusCode().value()).isEqualTo(413);
        assertThat((String) raw.getBody().get("detail")).contains("1 MB");
        assertThat(snapshot("spec.md")).isEqualTo(before);

        String underTheLimit = "y".repeat(1_000_000);
        var ok = edit("spec.md", DocumentContent.sha256Hex(V1), "Plan", underTheLimit);
        assertThat(ok.getStatusCode()).isEqualTo(HttpStatus.OK);
    }

    /** TP-23 */
    @Test
    void replaceAllReplacesEveryMatchLeftToRightWithoutOverlapAndCountsThem() {
        String content = "cat dog cat\ncat";
        seed("many.md", content);
        var ok = patch("many.md", Map.of("baseContentHash", DocumentContent.sha256Hex(content),
                "edits", List.of(Map.of("oldText", "cat", "newText", "bird", "replaceAll", true))));
        assertThat(ok.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(ok.getBody()).containsEntry("replacements", 3);
        assertThat(stored("many.md")).isEqualTo("bird dog bird\nbird");

        seed("aaaa.md", "aaaa");
        var overlap = patch("aaaa.md", Map.of("baseContentHash", DocumentContent.sha256Hex("aaaa"),
                "edits", List.of(Map.of("oldText", "aa", "newText", "b", "replaceAll", true))));
        assertThat(overlap.getBody()).containsEntry("replacements", 2);
        assertThat(stored("aaaa.md")).isEqualTo("bb");
    }

    @Test
    void replaceAllWithNoMatchIs422AndTheTotalIsAcrossTheBatch() {
        String hash = DocumentContent.sha256Hex(V1);
        var none = patch("spec.md", Map.of("baseContentHash", hash,
                "edits", List.of(Map.of("oldText", "zzz", "newText", "x", "replaceAll", true))));
        assertThat(none.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(none.getBody().get("detail")).isEqualTo("no match for edit 1 of 1");

        var ok = patch("spec.md", Map.of("baseContentHash", hash, "edits", List.of(
                Map.of("oldText", "line", "newText", "row", "replaceAll", true), e("Plan", "Spec"))));
        assertThat(ok.getBody()).containsEntry("replacements", 3);
    }

    @Test
    void overlappingOccurrencesWithoutReplaceAllAreRefusedAsMoreThanOne() {
        seed("aaa.md", "aaa");
        var refused = edit("aaa.md", DocumentContent.sha256Hex("aaa"), "aa", "b");
        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(refused.getBody()).containsEntry("matchCount", 2);
        assertThat(stored("aaa.md")).isEqualTo("aaa");
    }

    @Test
    void newTextContainingOldTextIsAppliedOnceNotRecursively() {
        seed("rec.md", "x a y");
        var ok = edit("rec.md", DocumentContent.sha256Hex("x a y"), "a", "aa");
        assertThat(ok.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(stored("rec.md")).isEqualTo("x aa y");

        seed("rec2.md", "a a");
        var all = patch("rec2.md", Map.of("baseContentHash", DocumentContent.sha256Hex("a a"),
                "edits", List.of(Map.of("oldText", "a", "newText", "aa", "replaceAll", true))));
        assertThat(all.getBody()).containsEntry("replacements", 2);
        assertThat(stored("rec2.md")).isEqualTo("aa aa");
    }

    @Test
    void aRowWithNoTextAndAnEmptyDocumentAreRefused() {
        seed("nulltext.md", "x");
        jdbc.update("UPDATE documents SET content = NULL WHERE work_item_id = ? AND filename = 'nulltext.md'",
                workItemId);
        String nullHash = jdbc.queryForObject(
                "SELECT content_hash FROM documents WHERE work_item_id = ? AND filename = 'nulltext.md'",
                String.class, workItemId);
        var none = edit("nulltext.md", nullHash, "x", "y");
        assertThat(none.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(none.getBody().get("detail")).isEqualTo("This document has no text to edit.");

        seed("empty.md", "");
        var empty = edit("empty.md", DocumentContent.sha256Hex(""), "x", "y");
        assertThat(empty.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(empty.getBody().get("detail")).isEqualTo("no match for edit 1 of 1");
    }

    @Test
    void aNullEditInTheListIs422NotA500() {
        var before = snapshot("spec.md");
        List<Object> edits = new ArrayList<>();
        edits.add(null);
        var refused = patch("spec.md", Map.of("baseContentHash", DocumentContent.sha256Hex(V1), "edits", edits));
        assertThat(refused.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        assertThat(refused.getBody()).containsEntry("editIndex", 1);
        assertThat(snapshot("spec.md")).isEqualTo(before);
    }

    @Test
    void anUnpairedSurrogateInOldOrNewTextIs422AndAWholePairStillWorks() {
        String content = "smile 😀 end";
        seed("emoji.md", content);
        String hash = DocumentContent.sha256Hex(content);
        var half = edit("emoji.md", hash, "\uD83D", "");
        var lowHalf = edit("emoji.md", hash, "\uDE00", "x");
        var newHalf = edit("emoji.md", hash, "end", "\uD83D");
        for (var r : List.of(half, lowHalf, newHalf)) {
            assertThat(r.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
            assertThat(r.getBody()).containsEntry("editIndex", 1);
        }
        assertThat(stored("emoji.md")).isEqualTo(content);

        var whole = edit("emoji.md", hash, "😀", "ok");
        assertThat(whole.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(stored("emoji.md")).isEqualTo("smile ok end");
    }

    /** TP-33 */
    @Test
    void inAnAllCrlfDocumentLfOldAndNewTextMatchAndTheSavedDocumentHasOnlyCrlf() {
        String content = "# Plan\r\nKeep this line\r\nShipping date is March\r\nlast line\r\n";
        seed("crlf.md", content);

        var ok = edit("crlf.md", DocumentContent.sha256Hex(content),
                "Keep this line\nShipping date is March", "Keep\nthis\nShipping date is April");

        assertThat(ok.getStatusCode()).isEqualTo(HttpStatus.OK);
        String expected = "# Plan\r\nKeep\r\nthis\r\nShipping date is April\r\nlast line\r\n";
        assertThat(stored("crlf.md")).isEqualTo(expected);
        assertThat(stored("crlf.md").replace("\r\n", "")).doesNotContain("\n").doesNotContain("\r");
        assertThat(ok.getBody().get("contentHash")).isEqualTo(DocumentContent.sha256Hex(expected));
    }

    @Test
    void crlfTextSentForACrlfDocumentIsNotDoubleConvertedAndLaterEditsStayCrlf() {
        String content = "a\r\nb\r\nc";
        seed("crlf2.md", content);
        var ok = batch("crlf2.md", DocumentContent.sha256Hex(content), List.of(
                e("a\r\nb", "A\r\nB"), e("c", "c\nd\r\ne\rf")));
        assertThat(ok.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(stored("crlf2.md")).isEqualTo("A\r\nB\r\nc\r\nd\r\ne\r\nf");
    }

    @Test
    void mixedLineEndingsMatchExactlyAndKeepEveryOtherLineBreakByteForByte() {
        String content = "one\r\ntwo\nthree\r\nfour\n";
        seed("mixed.md", content);
        String hash = DocumentContent.sha256Hex(content);

        var lf = edit("mixed.md", hash, "one\ntwo", "x");
        assertThat(lf.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);

        var ok = edit("mixed.md", hash, "two\nthree", "2\n3");
        assertThat(ok.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(stored("mixed.md")).isEqualTo("one\r\n2\n3\r\nfour\n");
    }

    @Test
    void aDocumentWithALoneCarriageReturnOrNoLineBreakIsNotCrlfAndLfDocumentsStoreCrlfNewTextAsGiven() {
        String lone = "a\r\nb\rc";
        seed("lone.md", lone);
        assertThat(edit("lone.md", DocumentContent.sha256Hex(lone), "a\nb", "x").getStatusCode())
                .isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);

        String lf = "p\nq";
        seed("lf.md", lf);
        edit("lf.md", DocumentContent.sha256Hex(lf), "q", "r\r\ns");
        assertThat(stored("lf.md")).isEqualTo("p\nr\r\ns");

        seed("flat.md", "flat");
        edit("flat.md", DocumentContent.sha256Hex("flat"), "flat", "a\nb");
        assertThat(stored("flat.md")).isEqualTo("a\nb");
    }

    @Test
    void aBatchOf50EditsSpreadOverALargeDocumentKeepsTheResponseUnder1000Characters() {
        String line = "The quick brown fox jumps over the lazy dog, again and again and again.\n";
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < 50; i++) {
            sb.append(line.repeat(600)).append("MARK").append(i).append(" here\n");
        }
        String big = sb.toString();
        seed("big.md", big);
        List<Map<String, Object>> edits = new ArrayList<>();
        for (int i = 0; i < 50; i++) {
            edits.add(e("MARK" + i + " ", "DONE" + i + " "));
        }

        var raw = rest.exchange(docUrl("big.md"), HttpMethod.PATCH, new HttpEntity<>(
                Map.of("baseContentHash", DocumentContent.sha256Hex(big), "edits", edits), admin), String.class);

        assertThat(raw.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(raw.getBody().length()).isLessThan(1000);
        assertThat(raw.getBody()).contains("\"replacements\":50").contains("DONE0 here").contains("truncated");
    }

    @Test
    void theExcerptShowsEveryChangedRegionWhileTheBudgetLasts() {
        String content = "l1\nl2\nl3\nl4\nl5\nl6\nl7\nl8\nl9\nl10\nl11\nl12\nl13\nl14\nl15\nl16";
        seed("two.md", content);
        var ok = batch("two.md", DocumentContent.sha256Hex(content), List.of(e("l3", "L3"), e("l14", "L14")));
        String changes = (String) ok.getBody().get("changes");
        assertThat(changes).contains("> 3 | L3").contains("> 14 | L14").doesNotContain("truncated");
    }

    @Test
    void sixHundredControlCharactersInNewTextStillGiveAResponseUnder1000Characters() {
        var raw = rest.exchange(docUrl("spec.md"), HttpMethod.PATCH, new HttpEntity<>(
                Map.of("baseContentHash", DocumentContent.sha256Hex(V1), "edits",
                        List.of(e("Keep this line", "\u0001".repeat(600)))), admin), String.class);
        assertThat(raw.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(raw.getBody().length()).isLessThan(1000);
    }

    /** Cost: 50 replaceAll edits on a 2.3 MB document. Prints the time; no assertion on it. */
    @Test
    void fiftyReplaceAllEditsOnA2point3MbDocumentFinish() {
        String line = "The quick brown fox jumps over the lazy dog, again and again and again.\n";
        String big = line.repeat(32_000);
        seed("cost.md", big);
        List<Map<String, Object>> edits = new ArrayList<>();
        for (int i = 0; i < 50; i++) {
            edits.add(i % 2 == 0 ? Map.of("oldText", "dog", "newText", "cat", "replaceAll", true)
                    : Map.of("oldText", "cat", "newText", "dog", "replaceAll", true));
        }
        long start = System.nanoTime();
        var ok = patch("cost.md", Map.of("baseContentHash", DocumentContent.sha256Hex(big), "edits", edits));
        long ms = (System.nanoTime() - start) / 1_000_000;
        System.out.println("COND-125 cost: 50 replaceAll edits (32000 matches each) on " + big.length()
                + " chars took " + ms + " ms over HTTP");
        assertThat(ok.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(ok.getBody()).containsEntry("replacements", 50 * 32_000);
        assertThat(stored("cost.md")).isEqualTo(big);
    }

    /** Two requests with the same valid base hash: exactly one wins and the saved text is one whole outcome. */
    @Test
    void twoEditsWithTheSameBaseHashHaveExactlyOneWinnerAndNeverMixed() throws Exception {
        for (int round = 0; round < 8; round++) {
            String content = "alpha " + round + "\nbeta\ngamma";
            seed("race-" + round + ".md", content);
            String hash = DocumentContent.sha256Hex(content);
            String name = "race-" + round + ".md";
            List<ResponseEntity<Map>> results = race(
                    () -> edit(name, hash, "alpha", "ONE"),
                    () -> batch(name, hash, List.of(e("alpha", "TWO"), e("gamma", "TWO-gamma"))));
            assertThat(results.stream().map(ResponseEntity::getStatusCode))
                    .containsExactlyInAnyOrder(HttpStatus.OK, HttpStatus.CONFLICT);
            assertThat(stored(name)).isIn("ONE " + round + "\nbeta\ngamma", "TWO " + round + "\nbeta\nTWO-gamma");
        }
    }

    @Test
    void anEditAndAPutWithTheSameBaseHashHaveExactlyOneWinnerAndNeverMixed() throws Exception {
        for (int round = 0; round < 8; round++) {
            String content = "alpha " + round + "\nbeta";
            String name = "mix-" + round + ".md";
            seed(name, content);
            String hash = DocumentContent.sha256Hex(content);
            String putContent = "put wins " + round;
            List<ResponseEntity<Map>> results = race(
                    () -> edit(name, hash, "alpha", "EDITED"),
                    () -> rest.exchange(docUrl(name), HttpMethod.PUT, new HttpEntity<>(
                            Map.of("content", putContent, "contentType", "text/markdown", "baseContentHash", hash),
                            admin), Map.class));
            assertThat(results.stream().map(ResponseEntity::getStatusCode))
                    .containsExactlyInAnyOrder(HttpStatus.OK, HttpStatus.CONFLICT);
            assertThat(stored(name)).isIn("EDITED " + round + "\nbeta", putContent);
            assertThat(jdbc.queryForObject("SELECT content_hash FROM documents WHERE work_item_id = ? AND filename = ?",
                    String.class, workItemId, name)).isEqualTo(DocumentContent.sha256Hex(stored(name)));
        }
    }

    private static final String TOO_LARGE = "File exceeds maximum allowed size of 50 MB";

    /** A tiny request whose result would pass the 50 MB cap is refused before the result is built, like a PUT. */
    @Test
    void aReplaceAllThatWouldGrowTheDocumentPastTheCapIs413BeforeAnythingIsBuilt() {
        String content = "a".repeat(1_000_000);
        seed("grow.md", content);
        var before = snapshot("grow.md");
        String hash = DocumentContent.sha256Hex(content);

        long start = System.nanoTime();
        var refused = patch("grow.md", Map.of("baseContentHash", hash, "edits", List.of(
                Map.of("oldText", "a", "newText", "b".repeat(100), "replaceAll", true))));
        long ms = (System.nanoTime() - start) / 1_000_000;

        assertThat(refused.getStatusCode().value()).isEqualTo(413);
        assertThat(refused.getBody().get("detail")).isEqualTo(TOO_LARGE);
        assertThat(ms).as("the refusal does not build the result").isLessThan(3_000);
        assertThat(snapshot("grow.md")).isEqualTo(before);

        var follow = patch("grow.md", Map.of("baseContentHash", hash, "edits", List.of(e("aaaa", "b".repeat(2)))));
        assertThat(follow.getStatusCode().value()).as("an ambiguous text, but the server is healthy").isEqualTo(422);
        var ok = patch("grow.md", Map.of("baseContentHash", hash, "edits", List.of(
                Map.of("oldText", "aa", "newText", "b", "replaceAll", true))));
        assertThat(ok.getStatusCode()).isEqualTo(HttpStatus.OK);
    }

    /** 1,000,000 matches x 2,999 extra characters does not fit an int: the check must use long arithmetic. */
    @Test
    void aGrowthWhoseIntProductOverflowsIsStillRefused() {
        String content = "a".repeat(1_000_000);
        seed("overflow.md", content);
        var before = snapshot("overflow.md");
        var refused = patch("overflow.md", Map.of("baseContentHash", DocumentContent.sha256Hex(content), "edits",
                List.of(Map.of("oldText", "a", "newText", "b".repeat(3000), "replaceAll", true))));
        assertThat(refused.getStatusCode().value()).isEqualTo(413);
        assertThat(refused.getBody().get("detail")).isEqualTo(TOO_LARGE);
        assertThat(snapshot("overflow.md")).isEqualTo(before);
    }

    @Test
    void aBatchWhoseSecondEditWouldExceedTheCapIsRefusedAndNothingIsSaved() {
        String content = "z" + "a".repeat(1_000_000);
        seed("batchgrow.md", content);
        var before = snapshot("batchgrow.md");
        var refused = batch("batchgrow.md", DocumentContent.sha256Hex(content), List.of(
                e("z", "y"), Map.of("oldText", "a", "newText", "b".repeat(100), "replaceAll", true)));
        assertThat(refused.getStatusCode().value()).isEqualTo(413);
        assertThat(refused.getBody().get("detail")).isEqualTo(TOO_LARGE);
        assertThat(snapshot("batchgrow.md")).isEqualTo(before);
    }

    @Test
    void aGrowthThatEndsJustUnderTheCapStillWorks() {
        String content = "a".repeat(100_000);
        seed("near.md", content);
        var ok = patch("near.md", Map.of("baseContentHash", DocumentContent.sha256Hex(content), "edits", List.of(
                Map.of("oldText", "a", "newText", "b".repeat(500), "replaceAll", true))));
        assertThat(ok.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(ok.getBody()).containsEntry("replacements", 100_000);
        assertThat(jdbc.queryForObject("SELECT length(content) FROM documents WHERE work_item_id = ? AND filename = ?",
                Integer.class, workItemId, "near.md")).isEqualTo(50_000_000);
    }

    @Test
    void textsThatAreOnlyDifferentBeforeCrlfConversionAreTheSameEditAndRefused() {
        String content = "a\r\nb\r\nc";
        seed("same.md", content);
        var before = snapshot("same.md");
        String hash = DocumentContent.sha256Hex(content);

        var single = edit("same.md", hash, "a\nb", "a\r\nb");
        var inBatch = batch("same.md", hash, List.of(e("c", "d"), e("a\r\nb", "a\nb")));

        for (var r : List.of(single, inBatch)) {
            assertThat(r.getStatusCode()).isEqualTo(HttpStatus.UNPROCESSABLE_CONTENT);
        }
        assertThat(single.getBody()).containsEntry("editIndex", 1);
        assertThat(single.getBody().get("detail")).isEqualTo("edit 1 of 1: oldText and newText are the same");
        assertThat(inBatch.getBody()).containsEntry("editIndex", 2);
        assertThat(snapshot("same.md")).isEqualTo(before);
    }

    // ---------------------------------------------------------------------------------------------------

    @SuppressWarnings("rawtypes")
    private List<ResponseEntity<Map>> race(Callable<ResponseEntity<Map>> a, Callable<ResponseEntity<Map>> b)
            throws Exception {
        ExecutorService pool = Executors.newFixedThreadPool(2);
        CountDownLatch go = new CountDownLatch(1);
        try {
            List<Future<ResponseEntity<Map>>> futures = new ArrayList<>();
            for (var call : List.of(a, b)) {
                futures.add(pool.submit(() -> {
                    go.await();
                    return call.call();
                }));
            }
            go.countDown();
            List<ResponseEntity<Map>> out = new ArrayList<>();
            for (var f : futures) {
                out.add(f.get(60, TimeUnit.SECONDS));
            }
            return out;
        } finally {
            pool.shutdownNow();
        }
    }

    private static Map<String, Object> e(String oldText, String newText) {
        return Map.of("oldText", oldText, "newText", newText);
    }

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
        return batch(filename, base, List.of(e(oldText, newText)));
    }

    @SuppressWarnings("rawtypes")
    private ResponseEntity<Map> batch(String filename, String base, List<Map<String, Object>> edits) {
        return patch(filename, Map.of("baseContentHash", base, "edits", edits));
    }

    @SuppressWarnings("rawtypes")
    private ResponseEntity<Map> patch(String filename, Map<String, Object> body) {
        return rest.exchange(docUrl(filename), HttpMethod.PATCH, new HttpEntity<>(body, admin), Map.class);
    }

    private String stored(String filename) {
        return jdbc.queryForObject("SELECT content FROM documents WHERE work_item_id = ? AND filename = ?",
                String.class, workItemId, filename);
    }

    private List<Map<String, Object>> snapshot(String filename) {
        List<Map<String, Object>> rows = new ArrayList<>(jdbc.queryForList(
                "SELECT * FROM documents WHERE work_item_id = ? AND filename = ?", workItemId, filename));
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
