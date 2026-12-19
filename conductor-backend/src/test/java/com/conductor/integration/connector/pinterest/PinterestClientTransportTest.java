package com.conductor.integration.connector.pinterest;

import com.conductor.integration.connector.pinterest.PinterestClient.PinterestRequestOutcomeUnknownException;
import com.conductor.integration.connector.pinterest.model.PinterestPinRequest;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.web.client.ResourceAccessException;

import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.http.HttpConnectTimeoutException;
import java.time.Duration;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * The transport under {@link PinterestClient#createPin}, over a real socket. A Pin create has no
 * idempotency key, so the one thing that must never happen is the HTTP stack sending it twice behind the
 * client's back; {@code HttpURLConnection} does exactly that for a POST whose connection drops before any
 * response ({@code sun.net.http.retryPost}).
 */
class PinterestClientTransportTest {

    private static final PinterestPinRequest PIN = new PinterestPinRequest("b1", "t", "d", null, null, null,
            PinterestPinRequest.ImageUrl.of("https://img.test/a.jpg"));

    private ServerSocket server;
    private final CopyOnWriteArrayList<Socket> held = new CopyOnWriteArrayList<>();

    @AfterEach
    void tearDown() throws Exception {
        for (Socket socket : held) {
            socket.close();
        }
        if (server != null) {
            server.close();
        }
    }

    private String serve(boolean closeImmediately, AtomicInteger connections) throws Exception {
        server = new ServerSocket(0, 10, InetAddress.getLoopbackAddress());
        Thread acceptor = new Thread(() -> {
            try {
                while (!server.isClosed()) {
                    Socket socket = server.accept();
                    connections.incrementAndGet();
                    held.add(socket);
                    if (closeImmediately) {
                        // Take the request off the wire, then drop the connection without answering.
                        socket.getInputStream().read(new byte[4096]);
                        socket.close();
                    }
                }
            } catch (Exception ignored) {
                // closed by tearDown
            }
        });
        acceptor.setDaemon(true);
        acceptor.start();
        return "http://127.0.0.1:" + server.getLocalPort() + "/v5";
    }

    @Test
    void aPostWhoseConnectionDropsWithoutAResponseIsSentExactlyOnceAndReportedAsOutcomeUnknown() throws Exception {
        AtomicInteger connections = new AtomicInteger();
        PinterestClient client = new PinterestClient(PinterestClient.noSilentRetryRestTemplate(), serve(true, connections));

        assertThatThrownBy(() -> client.createPin("token", PIN))
                .isInstanceOf(PinterestRequestOutcomeUnknownException.class);

        // Give a (wrongly) retrying stack time to reconnect before counting.
        Thread.sleep(500);
        assertThat(connections.get()).as("the create was transmitted once, never silently re-sent").isEqualTo(1);
    }

    @Test
    void aReadTimeoutIsOutcomeUnknownNotNotSent() throws Exception {
        PinterestClient client = new PinterestClient(
                PinterestClient.noSilentRetryRestTemplate(Duration.ofMillis(400)), serve(false, new AtomicInteger()));

        assertThatThrownBy(() -> client.createPin("token", PIN))
                .isInstanceOf(PinterestRequestOutcomeUnknownException.class);
    }

    @Test
    void aRefusedConnectionCertainlyNeverReachedPinterestSoItPropagatesForARetry() throws Exception {
        int closedPort;
        try (ServerSocket probe = new ServerSocket(0, 1, InetAddress.getLoopbackAddress())) {
            closedPort = probe.getLocalPort();
        }
        PinterestClient client = new PinterestClient(PinterestClient.noSilentRetryRestTemplate(),
                "http://127.0.0.1:" + closedPort + "/v5");

        assertThatThrownBy(() -> client.createPin("token", PIN)).isInstanceOf(ResourceAccessException.class);
    }

    @Test
    void theJdkClientsConnectTimeoutCountsAsCertainlyNotSent() {
        assertThat(PinterestClient.certainlyNotSent(new ResourceAccessException("connect",
                new HttpConnectTimeoutException("HTTP connect timed out")))).isTrue();
        assertThat(PinterestClient.certainlyNotSent(new ResourceAccessException("read",
                new java.net.http.HttpTimeoutException("request timed out")))).isFalse();
    }
}
