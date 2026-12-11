package com.conductor.workflow;

import com.conductor.entity.WorkflowJobRun;
import com.conductor.entity.WorkflowRun;
import com.conductor.integration.GuardedHttp;
import com.conductor.integration.OutboundUrlGuard;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;

class HttpStepExecutorSsrfTest {

    private static final String METADATA =
            "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token";

    private HttpServer server;
    private int port;
    private final AtomicInteger secretHits = new AtomicInteger();

    @BeforeEach
    void start() throws Exception {
        server = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
        server.createContext("/ok", ex -> {
            byte[] body = "{\"name\":\"conductor\"}".getBytes(StandardCharsets.UTF_8);
            ex.sendResponseHeaders(200, body.length);
            ex.getResponseBody().write(body);
            ex.close();
        });
        server.createContext("/hop", ex -> {
            ex.getResponseHeaders().add("Location", "http://127.0.0.1:" + server.getAddress().getPort() + "/secret");
            ex.sendResponseHeaders(302, -1);
            ex.close();
        });
        server.createContext("/secret", ex -> {
            secretHits.incrementAndGet();
            ex.sendResponseHeaders(200, -1);
            ex.close();
        });
        server.start();
        port = server.getAddress().getPort();
    }

    @AfterEach
    void stop() {
        server.stop(0);
    }

    private HttpStepExecutor strictExecutor() {
        return new HttpStepExecutor(new WorkflowInterpolator(), new ObjectMapper(),
                new GuardedHttp(new OutboundUrlGuard(false)));
    }

    private HttpStepExecutor permissiveExecutor() {
        return new HttpStepExecutor(new WorkflowInterpolator(), new ObjectMapper(),
                new GuardedHttp(new OutboundUrlGuard(true)));
    }

    private StepResult run(HttpStepExecutor executor, String url) {
        Map<String, Object> step = new LinkedHashMap<>();
        step.put("url", url);
        step.put("headers", Map.of("Metadata-Flavor", "Google"));
        step.put("outputs", Map.of("name", "body.name"));
        RuntimeContext rc = new RuntimeContext(Map.of(), Map.of(), Map.of(), Map.of());
        return executor.execute(new StepExecutionContext(new WorkflowRun(), new WorkflowJobRun(), step, rc, "p1"));
    }

    @Test
    void metadataServerIsRefusedInEveryForm() {
        for (String url : new String[] {METADATA, "https://metadata.google.internal/x", "https://169.254.169.254/x",
                "https://2852039166/x", "https://[::ffff:169.254.169.254]/x", "https://[fd00:ec2::254]/x"}) {
            StepResult r = run(strictExecutor(), url);
            assertThat(r.getStatus().name()).as(url).isEqualTo("FAILED");
            assertThat(r.getLog()).as(url).doesNotContain("access_token");
        }
    }

    @Test
    void localhostAndPrivateRangesAreRefused() {
        for (String url : new String[] {"https://localhost/x", "https://127.0.0.1/x", "https://10.1.2.3/x",
                "https://192.168.1.1/x", "https://172.16.0.9/x"}) {
            assertThat(run(strictExecutor(), url).getStatus().name()).as(url).isEqualTo("FAILED");
        }
    }

    @Test
    void plainHttpIsRefusedInProduction() {
        StepResult r = run(strictExecutor(), "http://example.com/x");
        assertThat(r.getStatus().name()).isEqualTo("FAILED");
        assertThat(r.getErrorReason()).contains("https://");
    }

    @Test
    void aRedirectIsNotFollowedAndFailsTheStep() {
        StepResult r = run(permissiveExecutor(), "http://localhost:" + port + "/hop");
        assertThat(r.getStatus().name()).isEqualTo("FAILED");
        assertThat(r.getErrorReason()).contains("redirect");
        assertThat(secretHits.get()).isZero();
    }

    @Test
    void anOrdinaryRequestStillWorksAndExtractsOutputs() {
        StepResult r = run(permissiveExecutor(), "http://localhost:" + port + "/ok");
        assertThat(r.getStatus().name()).isEqualTo("SUCCESS");
        assertThat(r.getOutputs()).containsEntry("name", "conductor");
    }
}
