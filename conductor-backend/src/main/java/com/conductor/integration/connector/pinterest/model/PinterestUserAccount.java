package com.conductor.integration.connector.pinterest.model;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.annotation.JsonProperty;

/**
 * Response of {@code GET /v5/user_account} (scope {@code user_accounts:read}). {@code accountType} is
 * {@code PINNER} (personal) or {@code BUSINESS}.
 */
@JsonIgnoreProperties(ignoreUnknown = true)
public record PinterestUserAccount(
        @JsonProperty("id") String id,
        @JsonProperty("username") String username,
        @JsonProperty("account_type") String accountType,
        @JsonProperty("business_name") String businessName,
        @JsonProperty("profile_image") String profileImage,
        @JsonProperty("website_url") String websiteUrl,
        @JsonProperty("follower_count") Long followerCount,
        @JsonProperty("following_count") Long followingCount,
        @JsonProperty("pin_count") Long pinCount,
        @JsonProperty("board_count") Long boardCount,
        @JsonProperty("monthly_views") Long monthlyViews) {

    public static final String ACCOUNT_TYPE_BUSINESS = "BUSINESS";

    public boolean isBusiness() {
        return ACCOUNT_TYPE_BUSINESS.equalsIgnoreCase(accountType);
    }
}
