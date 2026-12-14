package com.conductor.integration.connector.pinterest.model;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.annotation.JsonProperty;

/** One board of {@code GET /v5/boards}. {@code privacy} is {@code PUBLIC}, {@code PROTECTED} or {@code SECRET}. */
@JsonIgnoreProperties(ignoreUnknown = true)
public record PinterestBoard(
        @JsonProperty("id") String id,
        @JsonProperty("name") String name,
        @JsonProperty("description") String description,
        @JsonProperty("privacy") String privacy,
        @JsonProperty("pin_count") Long pinCount) {}
