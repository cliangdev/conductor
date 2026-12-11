package com.conductor.integration;

import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpMethod;
import org.springframework.http.ResponseEntity;

import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class GuardedHttpTest {

    private HttpServer server;
    private int port;
    private final List<String> hostHeaders = new CopyOnWriteArrayList<>();
    private final AtomicInteger metadataHits = new AtomicInteger();

    @BeforeEach
    void start() throws Exception {
        server = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
        server.createContext("/ok", ex -> {
            hostHeaders.add(ex.getRequestHeaders().getFirst("Host"));
            byte[] body = "hello".getBytes(StandardCharsets.UTF_8);
            ex.sendResponseHeaders(200, body.length);
            ex.getResponseBody().write(body);
            ex.close();
        });
        server.createContext("/redirect", ex -> {
            ex.getResponseHeaders().add("Location",
                    "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token");
            ex.sendResponseHeaders(302, -1);
            ex.close();
        });
        server.createContext("/redirect-local", ex -> {
            ex.getResponseHeaders().add("Location", "http://127.0.0.1:" + port + "/secret");
            ex.sendResponseHeaders(302, -1);
            ex.close();
        });
        server.createContext("/secret", ex -> {
            metadataHits.incrementAndGet();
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

    @Test
    void connectsToTheValidatedAddressKeepingTheHostHeader() throws Exception {
        // permissive guard (allows loopback) whose resolver maps a fake name to the test server.
        OutboundUrlGuard guard = new OutboundUrlGuard(true,
                host -> new InetAddress[] {InetAddress.getLoopbackAddress()});
        try (GuardedHttp.Client client = new GuardedHttp(guard).client(Duration.ofSeconds(5))) {
            ResponseEntity<String> r = client.restTemplate().exchange(
                    "http://app.example.test:" + port + "/ok", HttpMethod.GET, null, String.class);
            assertThat(r.getBody()).isEqualTo("hello");
        }
        assertThat(hostHeaders).containsExactly("app.example.test:" + port);
    }

    @Test
    void resolvesOncePerConnectionSoARebindingAnswerIsNeverUsed() throws Exception {
        AtomicInteger lookups = new AtomicInteger();
        OutboundUrlGuard guard = new OutboundUrlGuard(true, host -> {
            lookups.incrementAndGet();
            return new InetAddress[] {InetAddress.getLoopbackAddress()};
        });
        try (GuardedHttp.Client client = new GuardedHttp(guard).client(Duration.ofSeconds(5))) {
            client.restTemplate().getForEntity("http://rebind.example.test:" + port + "/ok", String.class);
        }
        assertThat(lookups.get()).isEqualTo(1);
    }

    @Test
    void strictGuardRefusesAHostnameThatResolvesToAPrivateAddressWithoutConnecting() throws Exception {
        OutboundUrlGuard guard = new OutboundUrlGuard(false,
                host -> new InetAddress[] {InetAddress.getLoopbackAddress()});
        try (GuardedHttp.Client client = new GuardedHttp(guard).client(Duration.ofSeconds(5))) {
            assertThatThrownBy(() -> client.restTemplate().getForEntity(
                    "https://sneaky.example.test:" + port + "/ok", String.class))
                    .hasMessageContaining("private or internal");
        }
        assertThat(hostHeaders).isEmpty();
    }

    @Test
    void doesNotFollowRedirects() throws Exception {
        OutboundUrlGuard guard = new OutboundUrlGuard(true,
                host -> new InetAddress[] {InetAddress.getLoopbackAddress()});
        try (GuardedHttp.Client client = new GuardedHttp(guard).client(Duration.ofSeconds(5))) {
            ResponseEntity<String> r = client.restTemplate().getForEntity(
                    "http://pub.example.test:" + port + "/redirect-local", String.class);
            assertThat(r.getStatusCode().value()).isEqualTo(302);
        }
        assertThat(metadataHits.get()).isZero();
    }
}
