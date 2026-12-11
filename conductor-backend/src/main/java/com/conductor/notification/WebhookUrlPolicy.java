package com.conductor.notification;

import com.conductor.integration.OutboundUrlGuard;

import java.net.URI;
import java.util.Locale;
import java.util.Set;

/**
 * Which URLs a notification channel may post to. A webhook URL is typed in by a workspace admin and the
 * backend POSTs to it, so an unchecked one is a server-side request forgery primitive. Applied when a
 * channel is saved and again just before every send (a row saved before this rule existed is checked
 * too).
 *
 * <ul>
 *   <li>DISCORD: {@code https://discord.com/api/webhooks/...} on one of {@link #DISCORD_HOSTS} (discord.com,
 *       discordapp.com and their canary/ptb hosts);
 *       nothing else, so no DNS or address question arises;</li>
 *   <li>any other provider: https plus the {@link OutboundUrlGuard} address rules. Those providers have
 *       no sender yet; the rule is here so the first one cannot ship unguarded.</li>
 * </ul>
 */
public final class WebhookUrlPolicy {

    /** The one list of hosts a Discord webhook may live on; every place that stores or sends one uses it. */
    public static final Set<String> DISCORD_HOSTS = Set.of(
            "discord.com", "discordapp.com",
            "canary.discord.com", "ptb.discord.com",
            "canary.discordapp.com", "ptb.discordapp.com");
    private static final String DISCORD_PATH = "/api/webhooks/";
    private static final OutboundUrlGuard STRICT = new OutboundUrlGuard(false);

    private WebhookUrlPolicy() {}

    /** @throws IllegalArgumentException with a plain message when {@code url} is not allowed for {@code provider}. */
    public static void requireAllowed(ProviderType provider, String url) {
        if (provider == ProviderType.DISCORD) {
            if (!isDiscordWebhook(url)) {
                throw new IllegalArgumentException(
                        "A Discord webhook URL must look like https://discord.com/api/webhooks/...");
            }
            return;
        }
        STRICT.validate(url);
    }

    public static boolean isDiscordWebhook(String url) {
        if (url == null) return false;
        try {
            URI uri = URI.create(url.trim());
            String host = uri.getHost();
            return "https".equalsIgnoreCase(uri.getScheme())
                    && host != null && DISCORD_HOSTS.contains(host.toLowerCase(Locale.ROOT))
                    && uri.getUserInfo() == null
                    && (uri.getPort() == -1 || uri.getPort() == 443)
                    && uri.getPath() != null && uri.getPath().startsWith(DISCORD_PATH)
                    && !uri.getPath().contains("..");
        } catch (IllegalArgumentException e) {
            return false;
        }
    }
}
