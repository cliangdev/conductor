package com.conductor.integration;

import org.junit.jupiter.api.Test;

import java.net.InetAddress;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class OutboundUrlGuardTest {

    private final OutboundUrlGuard strict = new OutboundUrlGuard(false);

    @Test
    void rejectsPlainHttp() {
        assertThatThrownBy(() -> strict.validate("http://example.com/mcp"))
                .isInstanceOf(IllegalArgumentException.class).hasMessageContaining("https://");
    }

    @Test
    void rejectsLoopbackPrivateAndMetadataAddresses() {
        for (String url : new String[] {
                "https://127.0.0.1/mcp", "https://10.1.2.3/mcp",
                "https://192.168.0.5/mcp", "https://172.16.0.1/mcp", "https://169.254.169.254/latest",
                "https://[::1]/mcp", "https://[fd00::1]/mcp", "https://100.64.0.1/mcp", "https://0.0.0.0/mcp"}) {
            assertThatThrownBy(() -> strict.validate(url))
                    .as(url).isInstanceOf(IllegalArgumentException.class)
                    .hasMessageContaining("private or internal");
        }
    }

    @Test
    void rejectsHostnameResolvingToPrivateAddress() {
        // localhost resolves to a loopback address on every machine.
        assertThatThrownBy(() -> strict.validate("https://localhost:8443/mcp"))
                .isInstanceOf(IllegalArgumentException.class).hasMessageContaining("private or internal");
    }

    @Test
    void rejectsCredentialsInUrlAndGarbage() {
        assertThatThrownBy(() -> strict.validate("https://user:pw@8.8.8.8/mcp"))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> strict.validate("not a url")).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> strict.validate(" ")).isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void acceptsPublicHttpsAddress() {
        assertThat(strict.validate("https://8.8.8.8/mcp").getHost()).isEqualTo("8.8.8.8");
    }

    @Test
    void permissiveModeAllowsHttpLocalhost() {
        assertThat(new OutboundUrlGuard(true).validate("http://127.0.0.1:8080/mcp")).isNotNull();
    }

    @Test
    void rejectsMetadataAddressInEveryForm() {
        for (String url : new String[] {
                "https://metadata.google.internal/computeMetadata/v1/", "https://metadata/computeMetadata/v1/",
                "https://METADATA.GOOGLE.INTERNAL./x", "https://169.254.169.254/latest/meta-data/",
                "https://2852039166/", "https://0xa9fea9fe/", "https://0251.0376.0251.0376/",
                "https://0xa9.0xfe.0xa9.0xfe/", "https://169.254.43518/",
                "https://[::ffff:169.254.169.254]/", "https://[::ffff:a9fe:a9fe]/",
                "https://[::169.254.169.254]/", "https://[64:ff9b::a9fe:a9fe]/", "https://[fd00:ec2::254]/",
                "https://[::ffff:127.0.0.1]/", "https://2130706433/", "https://127.1/"}) {
            assertThatThrownBy(() -> strict.validate(url)).as(url).isInstanceOf(IllegalArgumentException.class);
        }
    }

    @Test
    void rejectsHostnameThatResolvesToPrivateAddressAndAcceptsPublicOne() throws Exception {
        OutboundUrlGuard stubbed = new OutboundUrlGuard(false, host -> switch (host) {
            case "internal.example.com" -> new InetAddress[] {InetAddress.getByName("10.0.0.5")};
            case "mixed.example.com" -> new InetAddress[] {
                    InetAddress.getByName("93.184.216.34"), InetAddress.getByName("192.168.1.1")};
            default -> new InetAddress[] {InetAddress.getByName("93.184.216.34")};
        });
        assertThatThrownBy(() -> stubbed.validate("https://internal.example.com/x"))
                .isInstanceOf(IllegalArgumentException.class).hasMessageContaining("private or internal");
        assertThatThrownBy(() -> stubbed.validate("https://mixed.example.com/x"))
                .isInstanceOf(IllegalArgumentException.class).hasMessageContaining("private or internal");
        assertThat(stubbed.validate("https://public.example.com/x").getHost()).isEqualTo("public.example.com");
    }
}
