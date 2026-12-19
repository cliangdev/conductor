package com.conductor.integration.connector.pinterest.model;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.annotation.JsonProperty;

import java.util.List;

/** One page of {@code GET /v5/boards}; {@code bookmark} is null on the last page. */
@JsonIgnoreProperties(ignoreUnknown = true)
public record PinterestBoardPage(
        @JsonProperty("items") List<PinterestBoard> items,
        @JsonProperty("bookmark") String bookmark) {}
