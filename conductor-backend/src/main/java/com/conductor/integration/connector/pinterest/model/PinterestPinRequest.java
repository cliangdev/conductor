package com.conductor.integration.connector.pinterest.model;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonProperty;

import java.util.List;

/**
 * The body of {@code POST /v5/pins} ({@code PinCreate}) for an organic image Pin. Absent fields are
 * omitted rather than sent as null, because Pinterest treats an explicit null as a value to validate.
 *
 * <p>{@code mediaSource} is exactly one of {@link ImageUrl} (one image) or {@link MultipleImageUrls}
 * (a carousel of 2 to 5). Pinterest downloads the images itself, so each URL must stay publicly
 * fetchable for a while after the call.
 */
@JsonInclude(JsonInclude.Include.NON_NULL)
public record PinterestPinRequest(
        @JsonProperty("board_id") String boardId,
        @JsonProperty("title") String title,
        @JsonProperty("description") String description,
        @JsonProperty("link") String link,
        @JsonProperty("alt_text") String altText,
        @JsonProperty("ai_disclosures") AiDisclosures aiDisclosures,
        @JsonProperty("media_source") MediaSource mediaSource) {

    /** The marker Pinterest uses for an AI-edited image. */
    public static final String AI_MODIFIED = "AI_MODIFIED";

    /** Pinterest's {@code ai_disclosures}: which kinds of AI involvement the Pin declares. */
    public record AiDisclosures(@JsonProperty("values") List<String> values) {}

    /** {@code media_source}, discriminated by {@code source_type}. */
    public sealed interface MediaSource permits ImageUrl, MultipleImageUrls {}

    /** One image, fetched from {@code url}. */
    @JsonInclude(JsonInclude.Include.NON_NULL)
    public record ImageUrl(
            @JsonProperty("source_type") String sourceType,
            @JsonProperty("url") String url) implements MediaSource {

        public static ImageUrl of(String url) {
            return new ImageUrl("image_url", url);
        }
    }

    /** A carousel of 2 to 5 images, in order. */
    @JsonInclude(JsonInclude.Include.NON_NULL)
    public record MultipleImageUrls(
            @JsonProperty("source_type") String sourceType,
            @JsonProperty("items") List<Item> items) implements MediaSource {

        public static MultipleImageUrls of(List<String> urls) {
            return new MultipleImageUrls("multiple_image_urls", urls.stream().map(Item::new).toList());
        }
    }

    /** One carousel image. Per-image title, description and link are not used: the Pin's own apply. */
    public record Item(@JsonProperty("url") String url) {}
}
