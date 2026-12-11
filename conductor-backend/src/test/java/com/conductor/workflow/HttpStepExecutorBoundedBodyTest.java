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

import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.util.Arrays;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;

import static org.assertj.core.api.Assertions.assertThat;

class HttpStepExecutorBoundedBodyTest {

    private static final int CHUNK = 64 * 1024;
    private static final long SERVER_WOULD_SEND = 512L * 1024 * 1024;

    private HttpServer server;
    private final AtomicLong written = new AtomicLong();
    private final CountDownLatch handlerDone = new CountDownLatch(1);

    @BeforeEach
    void start() throws Exception {
        server = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
        server.createContext("/huge", ex -> {
            byte[] chunk = new byte[CHUNK];
            Arrays.fill(chunk, (byte) 'a');
            ex.sendResponseHeaders(200, 0); // chunked, endless as far as the client is concerned
            try (OutputStream out = ex.getResponseBody()) {
                while (written.get() < SERVER_WOULD_SEND) {
                    out.write(chunk);
                    written.addAndGet(CHUNK);
                }
            } catch (java.io.IOException clientHungUp) {
                // expected: the client stopped reading
            } finally {
                handlerDone.countDown();
            }
        });
        server.start();
    }

    @AfterEach
    void stop() {
        server.stop(0);
    }

    @Test
    void stopsReadingAfterAboutOneMegabyteInsteadOfBufferingTheWholeBody() throws Exception {
        HttpStepExecutor executor = new HttpStepExecutor(new WorkflowInterpolator(), new ObjectMapper(),
                new GuardedHttp(new OutboundUrlGuard(true)));
        RuntimeContext rc = new RuntimeContext(Map.of(), Map.of(), Map.of(), Map.of());
        long started = System.nanoTime();

        StepResult r = executor.execute(new StepExecutionContext(new WorkflowRun(), new WorkflowJobRun(),
                Map.of("url", "http://localhost:" + server.getAddress().getPort() + "/huge"), rc, "p1"));

        assertThat(r.getStatus().name()).as(r.getLog()).isEqualTo("SUCCESS");
        assertThat(r.getLog()).contains("[truncated");
        assertThat(handlerDone.await(10, TimeUnit.SECONDS)).as("server saw the client hang up").isTrue();
        // Socket buffers let some more through after the 1 MB mark, but nowhere near the 512 MB on offer.
        assertThat(written.get()).isLessThan(64L * 1024 * 1024);
        assertThat(TimeUnit.NANOSECONDS.toSeconds(System.nanoTime() - started)).isLessThan(20);
    }
}
