package com.conductor.observability;

import org.junit.jupiter.api.Test;

import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;

class RequestStatsTest {

    @Test
    void normalizesLiteralsAndWhitespace() {
        String sql = "SELECT *  FROM work_items\n WHERE id = 42 AND name = 'it''s' AND price > 1.5";
        assertThat(RequestStats.normalizeSql(sql))
                .isEqualTo("SELECT * FROM work_items WHERE id = ? AND name = ? AND price > ?");
    }

    @Test
    void collapsesInListsAndKeepsIdentifierDigits() {
        assertThat(RequestStats.normalizeSql("select * from t1 where a in (?, ?, ?, ?)"))
                .isEqualTo("select * from t1 where a in (?)");
        assertThat(RequestStats.normalizeSql("select c2 from t where x in (1, 2, 3)"))
                .isEqualTo("select c2 from t where x in (?)");
    }

    @Test
    void capsLengthAndDistinctStatements() {
        assertThat(RequestStats.normalizeSql("select " + "a, ".repeat(500)).length())
                .isLessThanOrEqualTo(RequestStats.MAX_SQL_LENGTH + 3);
        try (RequestStats.Scope scope = RequestStats.start()) {
            for (int i = 0; i < RequestStats.MAX_DISTINCT_SQL + 50; i++) {
                RequestStats.recordQuery("select * from t_" + "y".repeat(i + 1), 1, 1);
            }
            assertThat(scope.stats().sqlCounts().size()).isLessThanOrEqualTo(RequestStats.MAX_DISTINCT_SQL + 1);
            assertThat(scope.stats().dbQueries()).isEqualTo(RequestStats.MAX_DISTINCT_SQL + 50);
        }
    }

    @Test
    void recordingWithoutAScopeIsANoOp() {
        RequestStats.clear();
        RequestStats.recordQuery("select 1", 5, 1);
        RequestStats.recordConnectionCheckout(5);
        RequestStats.recordGcsCall(5);
        RequestStats.recordSignedUrl(5);
        assertThat(RequestStats.get()).isNull();
    }

    @Test
    void nestedScopesRestoreThePreviousOne() {
        try (RequestStats.Scope outer = RequestStats.start()) {
            RequestStats.recordQuery("select 1", 1, 1);
            try (RequestStats.Scope inner = RequestStats.start()) {
                RequestStats.recordQuery("select 2", 1, 1);
                assertThat(inner.stats().dbQueries()).isEqualTo(1);
            }
            assertThat(RequestStats.get()).isSameAs(outer.stats());
            assertThat(outer.stats().dbQueries()).isEqualTo(1);
        }
        assertThat(RequestStats.get()).isNull();
    }

    @Test
    void reportsRepeatedSqlMostFrequentFirst() {
        try (RequestStats.Scope scope = RequestStats.start()) {
            for (int i = 0; i < 3; i++) RequestStats.recordQuery("select * from a where id = " + i, 1, 1);
            for (int i = 0; i < 5; i++) RequestStats.recordQuery("select * from b where id = " + i, 1, 1);
            RequestStats.recordQuery("select * from c", 1, 1);
            assertThat(scope.stats().topRepeatedSql(5)).extracting(Map.Entry::getKey)
                    .containsExactly("select * from b where id = ?", "select * from a where id = ?");
        }
    }

    @Test
    void aJdbcBatchCountsAsOneQueryButListsEveryRow() {
        try (RequestStats.Scope scope = RequestStats.start()) {
            // What StatsListener does for a 3-row batch: the first row is the round trip, the rest are rows only.
            RequestStats.recordQuery("insert into t (a) values (1)", 1_000, 1);
            RequestStats.recordBatchedRow("insert into t (a) values (2)");
            RequestStats.recordBatchedRow("insert into t (a) values (3)");
            assertThat(scope.stats().dbQueries()).isEqualTo(1);
            assertThat(scope.stats().sqlCounts()).containsEntry("insert into t (a) values (?)", 3);
        }
    }

    @Test
    void recordingABatchedRowWithoutAScopeIsANoOp() {
        RequestStats.clear();
        RequestStats.recordBatchedRow("insert into t (a) values (1)");
        assertThat(RequestStats.get()).isNull();
    }

    @Test
    void theStatsListenerChargesABatchOfRowsAsOneRoundTrip() {
        QueryStatsDataSourcePostProcessor.StatsListener listener = new QueryStatsDataSourcePostProcessor.StatsListener();
        java.util.List<net.ttddyy.dsproxy.QueryInfo> rows = new java.util.ArrayList<>();
        for (int i = 0; i < 4; i++) {
            net.ttddyy.dsproxy.QueryInfo info = new net.ttddyy.dsproxy.QueryInfo();
            info.setQuery("insert into t (a) values (?)");
            rows.add(info);
        }
        try (RequestStats.Scope scope = RequestStats.start()) {
            listener.beforeQuery(new net.ttddyy.dsproxy.ExecutionInfo(), rows);
            listener.afterQuery(new net.ttddyy.dsproxy.ExecutionInfo(), rows);
            assertThat(scope.stats().dbQueries()).isEqualTo(1);
            assertThat(scope.stats().sqlCounts()).containsEntry("insert into t (a) values (?)", 4);

            // A plain (non-batch) statement is still one.
            listener.afterQuery(new net.ttddyy.dsproxy.ExecutionInfo(), rows.subList(0, 1));
            assertThat(scope.stats().dbQueries()).isEqualTo(2);
        }
    }

    @Test
    void hugeInAndValuesListsDoNotOverflowTheStack() throws Exception {
        // A repeated regex group recursed once per bind and overflowed the request thread on a few hundred
        // binds (prod, 2026-12-08). Run on a small stack so a regression fails here, not in production.
        String in = "select * from t where id in (?" + ", ?".repeat(5_000) + ") and x = 'it''s'";
        String values = "insert into t (a, b) values (?, ?)" + ", (?, ?)".repeat(2_000);
        String[] out = new String[2];
        Throwable[] failure = new Throwable[1];
        Thread thread = new Thread(null, () -> {
            try {
                out[0] = RequestStats.normalizeSql(in);
                out[1] = RequestStats.normalizeSql(values);
            } catch (Throwable t) {
                failure[0] = t;
            }
        }, "small-stack", 256 * 1024);
        thread.start();
        thread.join();

        assertThat(failure[0]).isNull();
        assertThat(out[0]).isEqualTo("select * from t where id in (?) and x = ?");
        assertThat(out[1]).isEqualTo("insert into t (a, b) values (?)");
    }

    @Test
    void masksEveryLiteralInALongStatementBeforeCuttingIt() {
        StringBuilder sql = new StringBuilder("insert into users (id, email) values (0, 'user0@example.com')");
        for (int i = 1; i < 2_000; i++) {
            sql.append(", (").append(i).append(", 'user").append(i).append("@example.com')");
        }
        String out = RequestStats.normalizeSql(sql.toString());

        assertThat(out).isEqualTo("insert into users (id, email) values (?)");
        assertThat(out).doesNotContain("@");
    }

    @Test
    void collapsesAHugeInListAndKeepsTheRestOfTheStatement() {
        String sql = "select * from t where id in (?" + ", ?".repeat(7_000) + ") and tenant = ?";
        assertThat(RequestStats.normalizeSql(sql)).isEqualTo("select * from t where id in (?) and tenant = ?");
    }

    @Test
    void keepsParenthesesBalancedAroundAValuesSubquery() {
        assertThat(RequestStats.normalizeSql("select * from (values (?, ?), (?, ?)) as v(a, b) where x = 1"))
                .isEqualTo("select * from (values (?)) as v(a, b) where x = ?");
    }
}
