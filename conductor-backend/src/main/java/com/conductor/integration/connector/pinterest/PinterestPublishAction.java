package com.conductor.integration.connector.pinterest;

import com.conductor.integration.ActionResult;
import com.conductor.integration.ConnectionContext;
import com.conductor.integration.media.PublishMedia;
import com.conductor.integration.media.PublishMediaResolver;
import com.conductor.integration.connector.pinterest.PinterestClient.PinterestApiException;
import com.conductor.integration.connector.pinterest.PinterestClient.PinterestRequestOutcomeUnknownException;
import com.conductor.integration.connector.pinterest.model.PinterestPin;
import com.conductor.integration.connector.pinterest.model.PinterestPinRequest;
import com.conductor.integration.connector.pinterest.model.PinterestPinRequest.AiDisclosures;
import com.conductor.integration.connector.pinterest.model.PinterestPinRequest.ImageUrl;
import com.conductor.integration.connector.pinterest.model.PinterestPinRequest.MediaSource;
import com.conductor.integration.connector.pinterest.model.PinterestPinRequest.MultipleImageUrls;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.net.URI;
import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * {@code publish_pin} and {@code get_pin}: an organic image or image-carousel Pin on a board of the
 * connected account, through {@code POST /v5/pins}.
 *
 * <h2>Media</h2>
 * The destination's chosen assets ({@code asset_ids}) are resolved through the same
 * {@link PublishMediaResolver} the Meta publishers use, so each read URL is signed <b>now</b>, inside the
 * invocation. Pinterest downloads the image itself, so the URL has to stay fetchable for a while: the
 * resolver's hour-long signed URLs are enough. One image becomes an {@code image_url} source; two to five
 * become {@code multiple_image_urls}. A video, or more than five images, is refused as a permanent error
 * (the approval gate should have refused it first).
 *
 * <h2>Duplicate safety: a create is never retried unless it certainly did not happen</h2>
 * Pinterest has no idempotency key and its spam policy penalises duplicate Pins, so a blind retry of a
 * create that actually succeeded is the worst outcome here. The failure classes are therefore:
 * <ul>
 *   <li><b>Transient (thrown, retried):</b> {@code 429} (Pinterest refused before acting) and a transport
 *       failure that proves the request was never sent (connection refused, unknown host, connect
 *       timeout).</li>
 *   <li><b>Permanent ({@link ActionResult#error}, dead-lettered):</b> every other 4xx (Pinterest rejected
 *       this exact request), <em>and</em> every failure where Pinterest may have processed the request: a
 *       5xx, a 408, a read timeout or a dropped response. The message tells the human to check the
 *       Pinterest profile before retrying, because the Pin may already be live.</li>
 * </ul>
 *
 * <p>Pinterest has no native scheduling, so this runs at fire time on the APP_MANAGED lane; there is no
 * revoke or confirm action.
 */
class PinterestPublishAction {

    private static final Logger log = LoggerFactory.getLogger(PinterestPublishAction.class);

    static final String ACTION_PUBLISH = "publish_pin";
    static final String ACTION_GET_PIN = "get_pin";

    static final int MAX_IMAGES = 5;
    static final int MAX_TITLE_CHARS = 100;
    static final int MAX_DESCRIPTION_CHARS = 800;
    static final int MAX_ALT_TEXT_CHARS = 500;
    static final int MAX_LINK_CHARS = 2048;

    static final String PERMALINK_FORMAT = "https://www.pinterest.com/pin/%s/";

    /**
     * Leads every "outcome unknown" failure. It is the <em>first sentence</em> on purpose: the failed row's
     * human-readable message keeps only a platform error's first sentence ({@code PlatformErrorText#humanize}),
     * and this is the instruction a person needs before touching Retry. The detail follows and survives only
     * in the row's debug detail.
     */
    static final String CHECK_PROFILE = "Check the Pinterest profile before retrying: the Pin may already be "
            + "live, and a retry would post a duplicate.";

    private static String unknownOutcome(String detail) {
        return CHECK_PROFILE + " Pinterest did not confirm it (" + detail + ").";
    }

    private final PinterestClient client;
    private final PublishMediaResolver mediaResolver;

    PinterestPublishAction(PinterestClient client, PublishMediaResolver mediaResolver) {
        this.client = client;
        this.mediaResolver = mediaResolver;
    }

    ActionResult publish(Map<String, Object> input, ConnectionContext ctx) {
        String token = ctx == null ? null : ctx.accessToken();
        if (token == null || token.isBlank()) {
            return ActionResult.error("This Pinterest connection has no access token; reconnect the account");
        }
        String boardId = string(input, "board_id");
        if (boardId == null) {
            return ActionResult.error("publish_pin requires a board_id: choose the board this Pin goes on");
        }
        String title = string(input, "title");
        String description = string(input, "description");
        String link = string(input, "link");
        String altText = string(input, "alt_text");
        String tooLong = firstTooLong(title, description, link, altText);
        if (tooLong != null) {
            return ActionResult.error(tooLong);
        }
        if (link != null && !isAbsoluteHttpUrl(link)) {
            return ActionResult.error("The Pin link must be an absolute http(s) URL; got '" + link + "'");
        }

        List<PublishMedia> media;
        try {
            media = mediaResolver.resolve(string(input, "work_item_id"), stringList(input, "asset_ids")).stream()
                    .filter(item -> item.url() != null && !item.url().isBlank())
                    .toList();
        } catch (RuntimeException e) {
            log.warn("Could not resolve Pinterest media for work item {}: {}", string(input, "work_item_id"),
                    e.getMessage());
            return ActionResult.error("Could not resolve media for this post: " + e.getMessage());
        }
        ActionResult mediaProblem = checkMedia(media);
        if (mediaProblem != null) {
            return mediaProblem;
        }

        boolean single = media.size() == 1;
        MediaSource source = single
                ? ImageUrl.of(media.get(0).url())
                : MultipleImageUrls.of(media.stream().map(PublishMedia::url).toList());
        if (!single && altText != null) {
            // Pinterest's carousel items carry no alt text of their own, and the Pin-level field describes a
            // single image; sending it would describe only one slide.
            log.info("Pinterest carousel Pins take no alt text; dropping it for work item {}",
                    string(input, "work_item_id"));
            altText = null;
        }
        PinterestPinRequest request = new PinterestPinRequest(boardId, title, description, link, altText,
                bool(input.get("ai_modified")) ? new AiDisclosures(List.of(PinterestPinRequest.AI_MODIFIED)) : null,
                source);

        PinterestPin pin;
        try {
            pin = client.createPin(token, request);
        } catch (PinterestApiException e) {
            if (e.status() == 429) {
                throw e; // Pinterest refused before acting: certainly not created, retry with backoff.
            }
            if (e.mayHaveBeenProcessed()) {
                return ActionResult.error(unknownOutcome(e.getMessage()));
            }
            return ActionResult.error(permanentMessage(e));
        } catch (PinterestRequestOutcomeUnknownException e) {
            return ActionResult.error(unknownOutcome(e.getMessage()));
        }
        // A transport failure that proves nothing was sent (ResourceAccessException) propagates: transient.

        Map<String, Object> output = new LinkedHashMap<>();
        output.put("pin_id", pin.id());
        output.put("permalink", permalink(pin.id()));
        return ActionResult.ok(output);
    }

    ActionResult getPin(Map<String, Object> input, ConnectionContext ctx) {
        String token = ctx == null ? null : ctx.accessToken();
        if (token == null || token.isBlank()) {
            return ActionResult.error("This Pinterest connection has no access token; reconnect the account");
        }
        String pinId = string(input, "pin_id");
        if (pinId == null) {
            return ActionResult.error("get_pin requires a pin_id");
        }
        try {
            PinterestPin pin = client.getPin(token, pinId);
            Map<String, Object> output = new LinkedHashMap<>();
            putIfPresent(output, "pin_id", pin.id());
            putIfPresent(output, "board_id", pin.boardId());
            putIfPresent(output, "title", pin.title());
            putIfPresent(output, "link", pin.link());
            putIfPresent(output, "created_at", pin.createdAt());
            output.put("permalink", permalink(pin.id()));
            return ActionResult.ok(output);
        } catch (PinterestApiException e) {
            if (e.isTransient()) {
                throw e; // a read: retrying cannot duplicate anything
            }
            return ActionResult.error(permanentMessage(e));
        }
    }

    static String permalink(String pinId) {
        return String.format(PERMALINK_FORMAT, pinId);
    }

    private static ActionResult checkMedia(List<PublishMedia> media) {
        if (media.isEmpty()) {
            return ActionResult.error("publish_pin needs at least one image: a Pin cannot be text-only");
        }
        if (media.stream().anyMatch(PublishMedia::isVideo)) {
            return ActionResult.error("Pinterest video Pins aren't supported yet; publish images only");
        }
        if (media.stream().anyMatch(item -> !item.isImage())) {
            return ActionResult.error("publish_pin publishes images only");
        }
        if (media.size() > MAX_IMAGES) {
            return ActionResult.error("A Pinterest carousel Pin holds at most " + MAX_IMAGES
                    + " images; this post selected " + media.size());
        }
        return null;
    }

    private static String firstTooLong(String title, String description, String link, String altText) {
        if (title != null && title.length() > MAX_TITLE_CHARS) {
            return "The Pin title is " + title.length() + " characters; Pinterest allows " + MAX_TITLE_CHARS;
        }
        if (description != null && description.length() > MAX_DESCRIPTION_CHARS) {
            return "The Pin description is " + description.length() + " characters; Pinterest allows "
                    + MAX_DESCRIPTION_CHARS;
        }
        if (altText != null && altText.length() > MAX_ALT_TEXT_CHARS) {
            return "The Pin alt text is " + altText.length() + " characters; Pinterest allows " + MAX_ALT_TEXT_CHARS;
        }
        if (link != null && link.length() > MAX_LINK_CHARS) {
            return "The Pin link is " + link.length() + " characters; Pinterest allows " + MAX_LINK_CHARS;
        }
        return null;
    }

    private static boolean isAbsoluteHttpUrl(String value) {
        try {
            URI uri = URI.create(value);
            String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
            return ("http".equals(scheme) || "https".equals(scheme)) && uri.getHost() != null;
        } catch (IllegalArgumentException e) {
            return false;
        }
    }

    static String permanentMessage(PinterestApiException e) {
        if (e.status() == 401) {
            return "Pinterest rejected the access token (expired or revoked); reconnect the account. "
                    + e.getMessage();
        }
        if (e.status() == 403) {
            return "Pinterest denied access (missing scope, a board this account cannot write to, or a trial app "
                    + "limit); reconnect the account and grant every requested permission. " + e.getMessage();
        }
        return e.getMessage();
    }

    private static String string(Map<String, Object> input, String key) {
        Object value = input == null ? null : input.get(key);
        if (value == null) {
            return null;
        }
        String text = value.toString().trim();
        return text.isEmpty() ? null : text;
    }

    private static List<String> stringList(Map<String, Object> input, String key) {
        Object value = input == null ? null : input.get(key);
        if (value instanceof String single) {
            return single.isBlank() ? List.of() : List.of(single.trim());
        }
        if (value instanceof Collection<?> collection) {
            List<String> out = new ArrayList<>();
            for (Object item : collection) {
                if (item != null && !item.toString().isBlank()) {
                    out.add(item.toString().trim());
                }
            }
            return out;
        }
        return List.of();
    }

    /** A boolean option as the stored bag delivers it: a real boolean, or the string a form wrote. */
    private static boolean bool(Object value) {
        return value instanceof Boolean flag ? flag : value != null && "true".equalsIgnoreCase(value.toString().trim());
    }

    private static void putIfPresent(Map<String, Object> target, String key, Object value) {
        if (value != null && !(value instanceof String s && s.isBlank())) {
            target.put(key, value);
        }
    }
}
