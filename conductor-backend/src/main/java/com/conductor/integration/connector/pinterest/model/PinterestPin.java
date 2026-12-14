package com.conductor.integration.connector.pinterest.model;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.annotation.JsonProperty;

/**
 * A Pin as {@code POST /v5/pins} and {@code GET /v5/pins/{pin_id}} return it (scope {@code pins:read}).
 * Only the fields Conductor reports are mapped; {@code createdAt} is an ISO-8601 timestamp.
 */
@JsonIgnoreProperties(ignoreUnknown = true)
public record PinterestPin(
        @JsonProperty("id") String id,
        @JsonProperty("board_id") String boardId,
        @JsonProperty("title") String title,
        @JsonProperty("description") String description,
        @JsonProperty("link") String link,
        @JsonProperty("alt_text") String altText,
        @JsonProperty("created_at") String createdAt) {}
