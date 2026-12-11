package com.conductor.integration;

import org.apache.hc.client5.http.DnsResolver;
import org.apache.hc.client5.http.config.ConnectionConfig;
import org.apache.hc.client5.http.impl.classic.CloseableHttpClient;
import org.apache.hc.client5.http.impl.classic.HttpClients;
import org.apache.hc.client5.http.impl.io.PoolingHttpClientConnectionManagerBuilder;
import org.apache.hc.core5.http.ClassicHttpResponse;
import org.apache.hc.core5.io.CloseMode;
import org.apache.hc.core5.io.ModalCloseable;
import org.apache.hc.core5.http.ContentType;
import org.apache.hc.core5.http.HttpEntity;
import org.apache.hc.core5.http.io.entity.StringEntity;
import org.apache.hc.core5.http.io.support.ClassicRequestBuilder;
import org.apache.hc.core5.util.Timeout;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.client.HttpComponentsClientHttpRequestFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestTemplate;

import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.net.InetAddress;
import java.net.URI;
import java.net.UnknownHostException;
import java.time.Duration;

/**
 * Builds HTTP clients for requests to a user-influenced URL. Every client it hands out
 * <ul>
 *   <li>resolves host names only through {@link OutboundUrlGuard#resolveChecked}, at connect time, and
 *       connects to exactly the addresses that call returned. There is no second lookup between the check
 *       and the connection, so a DNS answer that flips to an internal address (rebinding) cannot be used.
 *       The request still carries the original host name, so the Host header and TLS SNI/certificate
 *       check are unchanged;</li>
 *   <li>never follows redirects (a 3xx comes back as a plain response), so a public URL cannot bounce the
 *       request to the metadata server;</li>
 *   <li>ignores system proxy settings and does not retry.</li>
 * </ul>
 * Call {@link #validate} on the URL first for the scheme, credentials and metadata-name rules.
 */
@Component
public class GuardedHttp {

    private final OutboundUrlGuard guard;

    @Autowired
    public GuardedHttp(OutboundUrlGuard guard) {
        this.guard = guard;
    }

    /** A {@link RestTemplate} on a pinned, redirect-free client. Close it when done. */
    public Client client(Duration timeout) {
        DnsResolver pinned = new DnsResolver() {
            @Override
            public InetAddress[] resolve(String host) throws UnknownHostException {
                try {
                    return guard.resolveChecked(host);
                } catch (IllegalArgumentException e) {
                    throw new UnknownHostException(e.getMessage());
                }
            }

            @Override
            public String resolveCanonicalHostname(String host) {
                return host;
            }
        };
        Timeout t = Timeout.ofMilliseconds(timeout.toMillis());
        CloseableHttpClient http = HttpClients.custom()
                .setConnectionManager(PoolingHttpClientConnectionManagerBuilder.create()
                        .setDnsResolver(pinned)
                        .setDefaultConnectionConfig(ConnectionConfig.custom()
                                .setConnectTimeout(t).setSocketTimeout(t).build())
                        .build())
                .disableRedirectHandling()
                .disableAutomaticRetries()
                .disableCookieManagement()
                .build();
        return new Client(http);
    }

    /** A rest template whose lifetime the caller owns. */
    public static final class Client implements AutoCloseable {
        private final CloseableHttpClient http;
        private final RestTemplate restTemplate;

        Client(CloseableHttpClient http) {
            this.http = http;
            this.restTemplate = new RestTemplate(new HttpComponentsClientHttpRequestFactory(http));
        }

        public RestTemplate restTemplate() {
            return restTemplate;
        }

        /** A response whose body was read only up to a limit; {@code truncated} when more was on offer. */
        public record BoundedResponse(int status, String body, boolean truncated) {}

        /**
         * Sends one request and reads at most {@code maxBodyBytes} of the response. Past that the connection
         * is closed without draining the rest, so a server streaming gigabytes costs the backend about the
         * limit, not the whole body. Any status (including 3xx and 4xx/5xx) comes back as a response.
         */
        public BoundedResponse send(String method, URI uri, Map<String, String> headers, String body,
                                    int maxBodyBytes) throws IOException {
            ClassicRequestBuilder request = ClassicRequestBuilder.create(method).setUri(uri);
            headers.forEach(request::addHeader);
            if (body != null) {
                request.setEntity(new StringEntity(body, ContentType.TEXT_PLAIN.withCharset(StandardCharsets.UTF_8)));
            }
            ClassicHttpResponse response = http.executeOpen(null, request.build(), null);
            boolean aborted = false;
            try {
                int status = response.getCode();
                HttpEntity entity = response.getEntity();
                if (entity == null) {
                    return new BoundedResponse(status, null, false);
                }
                // The stream is deliberately not closed here: closing a chunked or sized entity stream reads
                // the remainder so the connection can be reused, which is exactly what must not happen.
                InputStream in = entity.getContent();
                byte[] bytes = in.readNBytes(maxBodyBytes);
                boolean truncated = bytes.length == maxBodyBytes && in.read() != -1;
                if (truncated && response instanceof ModalCloseable abortable) {
                    abortable.close(CloseMode.IMMEDIATE);
                    aborted = true;
                }
                return new BoundedResponse(status, new String(bytes, StandardCharsets.UTF_8), truncated);
            } finally {
                if (!aborted) {
                    response.close();
                }
            }
        }

        @Override
        public void close() {
            try {
                http.close();
            } catch (IOException ignored) {
                // nothing useful to do when closing an idle pool
            }
        }
    }

    /**
     * Early, readable refusal of a bad URL before any client is built. This is a courtesy; the
     * enforcement that matters is the connect-time check inside {@link #client}.
     */
    public URI validate(String url) {
        return guard.validate(url);
    }
}
