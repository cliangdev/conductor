package com.conductor.integration;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.core.env.Environment;
import org.springframework.core.env.Profiles;
import org.springframework.stereotype.Component;

import java.net.InetAddress;
import java.net.URI;
import java.net.UnknownHostException;
import java.util.Locale;
import java.util.Set;

/**
 * Guards outbound requests to a user-supplied URL (server-side request forgery). Requires https and
 * refuses any host that resolves to a loopback, private (RFC 1918), link-local (169.254.0.0/16, which
 * includes the cloud metadata address), unique-local (fc00::/7), wildcard or multicast address, any
 * IPv4 address hidden inside an IPv6 one (mapped, compatible, NAT64), and the well-known metadata host
 * names. Because the check is made on what the name <em>resolves to</em>, every spelling of an address
 * (decimal, octal, hex, short forms) is judged by the address it ends up as. The {@code local} profile
 * relaxes the scheme and address rules so a developer can point at a server on localhost.
 *
 * <p>{@link #validate} resolves at validation time, which leaves a DNS-rebinding gap if the caller then
 * connects by name. Callers that send a request must connect through {@link GuardedHttp}, which resolves
 * through {@link #resolveChecked} at connect time and connects to exactly the addresses it validated, and
 * which never follows redirects.
 */
@Component
public class OutboundUrlGuard {

    /** Looks up a host name; the seam tests use to stand in for DNS. */
    @FunctionalInterface
    public interface HostResolver {
        InetAddress[] resolve(String host) throws UnknownHostException;
    }

    private static final Set<String> METADATA_HOSTS = Set.of("metadata", "metadata.google.internal");

    private final boolean permissive;
    private final HostResolver resolver;

    @Autowired
    public OutboundUrlGuard(Environment environment) {
        this(environment.acceptsProfiles(Profiles.of("local")));
    }

    /** {@code permissive=true} allows http and private addresses; production beans are strict. */
    public OutboundUrlGuard(boolean permissive) {
        this(permissive, InetAddress::getAllByName);
    }

    public OutboundUrlGuard(boolean permissive, HostResolver resolver) {
        this.permissive = permissive;
        this.resolver = resolver;
    }

    /** Validate and return the parsed URI, or throw {@link IllegalArgumentException} with a plain message. */
    public URI validate(String url) {
        URI uri = validateSyntax(url);
        if (!permissive) {
            resolveChecked(uri.getHost());
        }
        return uri;
    }

    /** Everything {@link #validate} checks except the address lookup: scheme, host, credentials, metadata names. */
    public URI validateSyntax(String url) {
        if (url == null || url.isBlank()) {
            throw new IllegalArgumentException("The server URL is required.");
        }
        URI uri;
        try {
            uri = URI.create(url.trim());
        } catch (IllegalArgumentException e) {
            throw new IllegalArgumentException("The server URL is not a valid URL.");
        }
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
        if (!scheme.equals("https") && !(permissive && scheme.equals("http"))) {
            throw new IllegalArgumentException("The server URL must start with https://.");
        }
        String host = uri.getHost();
        if (host == null || host.isBlank()) {
            throw new IllegalArgumentException("The server URL is not a valid URL.");
        }
        if (uri.getUserInfo() != null) {
            throw new IllegalArgumentException("The server URL must not contain a username or password.");
        }
        if (!permissive && isMetadataHost(host)) {
            throw new IllegalArgumentException(
                    "The server URL points at a private or internal address, which is not allowed.");
        }
        return uri;
    }

    /**
     * Resolve {@code host} and return its addresses, or throw {@link IllegalArgumentException} when any of
     * them is private or internal. In permissive mode nothing is refused. The returned addresses are the
     * ones to connect to; resolving again would reopen the rebinding gap.
     */
    public InetAddress[] resolveChecked(String host) {
        if (!permissive && isMetadataHost(host)) {
            throw new IllegalArgumentException(
                    "The server URL points at a private or internal address, which is not allowed.");
        }
        InetAddress[] addresses;
        try {
            addresses = resolver.resolve(host);
        } catch (UnknownHostException e) {
            throw new IllegalArgumentException("Could not find the server host \"" + host + "\".");
        }
        if (!permissive) {
            for (InetAddress a : addresses) {
                if (isBlocked(a)) {
                    throw new IllegalArgumentException(
                            "The server URL points at a private or internal address, which is not allowed.");
                }
            }
        }
        return addresses;
    }

    private static boolean isMetadataHost(String host) {
        String h = host.toLowerCase(Locale.ROOT);
        while (h.endsWith(".")) h = h.substring(0, h.length() - 1);
        return METADATA_HOSTS.contains(h) || h.endsWith(".internal");
    }

    static boolean isBlocked(InetAddress a) {
        if (a.isLoopbackAddress() || a.isAnyLocalAddress() || a.isSiteLocalAddress()
                || a.isLinkLocalAddress() || a.isMulticastAddress()) {
            return true;
        }
        byte[] b = a.getAddress();
        if (b.length == 16) {
            // Unique-local fc00::/7 (isSiteLocalAddress only covers the deprecated fec0::/10); this
            // includes the AWS metadata address fd00:ec2::254.
            if ((b[0] & 0xFE) == 0xFC) return true;
            byte[] embedded = embeddedIpv4(b);
            if (embedded != null) {
                try {
                    return isBlocked(InetAddress.getByAddress(embedded));
                } catch (UnknownHostException e) {
                    return true;
                }
            }
            return false;
        }
        if (b.length == 4) {
            // Carrier-grade NAT 100.64.0.0/10 and the "this network" block 0.0.0.0/8.
            int first = b[0] & 0xFF;
            int second = b[1] & 0xFF;
            return (first == 100 && second >= 64 && second <= 127) || first == 0;
        }
        return false;
    }

    /** The IPv4 address inside an IPv4-mapped (::ffff:a.b.c.d), -compatible (::a.b.c.d) or NAT64 (64:ff9b::/96) address. */
    private static byte[] embeddedIpv4(byte[] b) {
        boolean zeroPrefix = true;
        for (int i = 0; i < 10; i++) if (b[i] != 0) zeroPrefix = false;
        boolean mapped = zeroPrefix && (b[10] & 0xFF) == 0xFF && (b[11] & 0xFF) == 0xFF;
        boolean compatible = zeroPrefix && b[10] == 0 && b[11] == 0;
        boolean nat64 = (b[0] & 0xFF) == 0x00 && (b[1] & 0xFF) == 0x64 && (b[2] & 0xFF) == 0xFF && (b[3] & 0xFF) == 0x9B;
        if (nat64) {
            for (int i = 4; i < 12; i++) if (b[i] != 0) return null;
        }
        if (!(mapped || compatible || nat64)) return null;
        return new byte[] {b[12], b[13], b[14], b[15]};
    }
}
