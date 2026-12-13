package com.conductor.e2e;

import com.conductor.support.AbstractE2ETest;
import org.junit.jupiter.api.RepeatedTest;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Random;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * COND-196: workspaces created at the same moment with names that derive the same key all succeed, each with its
 * own key. Before the fix the key was checked, then inserted, so concurrent creates picked the same key and the
 * losers got a 500 from uq_projects_key. Over HTTP against real Postgres.
 */
class ProjectKeyConcurrencyTest extends AbstractE2ETest {

    private static final int CREATES = 8;

    @RepeatedTest(3)
    @SuppressWarnings("rawtypes")
    void concurrentCreatesWithTheSameNameAllSucceedWithDistinctKeys() throws Exception {
        String tag = UUID.randomUUID().toString().substring(0, 8);
        var login = rest.postForEntity(url("/api/v1/auth/local"),
                Map.of("email", "keyrace-" + tag + "@project-key.test", "password", "conductor"), Map.class);
        HttpHeaders auth = new HttpHeaders();
        auth.setBearerAuth((String) login.getBody().get("accessToken"));
        auth.setContentType(MediaType.APPLICATION_JSON);

        // One word of letters only, so every create derives the same base key (its first four letters).
        String name = randomWord(8);

        ExecutorService pool = Executors.newFixedThreadPool(CREATES);
        CountDownLatch start = new CountDownLatch(1);
        try {
            List<Future<ResponseEntity<Map>>> results = new ArrayList<>();
            for (int i = 0; i < CREATES; i++) {
                results.add(pool.submit(() -> {
                    start.await();
                    return rest.postForEntity(url("/api/v1/projects"),
                            new HttpEntity<>(Map.of("name", name, "description", "race"), auth), Map.class);
                }));
            }
            start.countDown();

            List<String> keys = new ArrayList<>();
            for (Future<ResponseEntity<Map>> f : results) {
                ResponseEntity<Map> res = f.get(60, TimeUnit.SECONDS);
                assertThat(res.getStatusCode().value()).as("create response: %s", res.getBody()).isEqualTo(201);
                keys.add((String) res.getBody().get("key"));
            }
            assertThat(keys).doesNotHaveDuplicates().hasSize(CREATES);
            assertThat(keys).allSatisfy(k -> assertThat(k).startsWith(name.substring(0, 4).toUpperCase()));
        } finally {
            pool.shutdownNow();
        }
    }

    private static String randomWord(int length) {
        Random random = new Random();
        StringBuilder sb = new StringBuilder("Q");
        for (int i = 1; i < length; i++) sb.append((char) ('a' + random.nextInt(26)));
        return sb.toString();
    }
}
