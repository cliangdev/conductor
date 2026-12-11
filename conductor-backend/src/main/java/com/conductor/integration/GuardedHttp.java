package com.conductor.integration;

import org.apache.hc.client5.http.DnsResolver;
import org.apache.hc.client5.http.config.ConnectionConfig;
import org.apache.hc.client5.http.impl.classic.CloseableHttpClient;
import org.apache.hc.client5.http.impl.classic.HttpClients;
import org.apache.hc.client5.http.impl.io.PoolingHttpClientConnectionManagerBuilder;
import org.apache.hc.core5.util.Timeout;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.client.HttpComponentsClientHttpRequestFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestTemplate;

import java.io.IOException;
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
