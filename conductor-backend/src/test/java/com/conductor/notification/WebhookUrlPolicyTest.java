package com.conductor.notification;

import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class WebhookUrlPolicyTest {

    private static final String[] ALLOWED_HOSTS = {"discord.com", "discordapp.com", "canary.discord.com",
            "ptb.discord.com", "canary.discordapp.com", "ptb.discordapp.com"};

    @Test
    void acceptsEveryAllowedHost_onSave() {
        for (String host : ALLOWED_HOSTS) {
            assertThatCode(() -> WebhookUrlPolicy.requireAllowed(ProviderType.DISCORD,
                    "https://" + host + "/api/webhooks/1/token?thread_id=5")).as(host).doesNotThrowAnyException();
            assertThatCode(() -> WebhookUrlPolicy.requireAllowed(ProviderType.DISCORD,
                    "https://" + host + ":443/api/webhooks/1/token")).as(host + ":443").doesNotThrowAnyException();
        }
    }

    @Test
    void refusesLookalikeHostsAndOtherShapes() {
        for (String url : new String[] {
                "https://evil-discord.com/api/webhooks/1/t", "https://discord.com.evil.com/api/webhooks/1/t",
                "https://canary.discord.com.evil.com/api/webhooks/1/t", "https://evil.canary.discord.com/api/webhooks/1/t",
                "https://xcanary.discord.com/api/webhooks/1/t", "https://discord.com@evil.com/api/webhooks/1/t",
                "https://user:pw@discord.com/api/webhooks/1/t", "http://canary.discord.com/api/webhooks/1/t",
                "https://canary.discord.com:8443/api/webhooks/1/t", "https://canary.discord.com/api/v10/channels",
                "https://canary.discord.com/api/webhooks/../x", "https://localhost/api/webhooks/1/t"}) {
            assertThatThrownBy(() -> WebhookUrlPolicy.requireAllowed(ProviderType.DISCORD, url))
                    .as(url).isInstanceOf(IllegalArgumentException.class);
            assertThat(WebhookUrlPolicy.isDiscordWebhook(url)).as(url).isFalse();
        }
    }

    @Test
    void sendTimeCheckUsesTheSameList() {
        for (String host : ALLOWED_HOSTS) {
            assertThat(WebhookUrlPolicy.isDiscordWebhook("https://" + host + "/api/webhooks/1/t")).as(host).isTrue();
        }
    }
}
