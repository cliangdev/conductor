package com.conductor.service;

import com.conductor.integration.OAuth2Connector;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.util.LinkedMultiValueMap;
import org.springframework.util.MultiValueMap;

/**
 * Builds the request every OAuth token-endpoint call shares (code exchange, refresh grant, credential
 * probe), so client authentication is decided in exactly one place and the paths cannot drift.
 */
final class TokenEndpointRequests {

    private TokenEndpointRequests() {}

    /**
     * A form POST for {@code connector}'s token endpoint carrying {@code grantParams} plus the client's
     * credentials, placed according to {@link OAuth2Connector#tokenEndpointAuth()}: in the body for
     * {@code CLIENT_SECRET_POST}, in an {@code Authorization: Basic} header (and nowhere in the body)
     * for {@code CLIENT_SECRET_BASIC}.
     */
    static HttpEntity<MultiValueMap<String, String>> build(OAuth2Connector connector, String clientId,
                                                           String clientSecret,
                                                           MultiValueMap<String, String> grantParams) {
        HttpHeaders headers = new HttpHeaders();
        headers.setContentType(MediaType.APPLICATION_FORM_URLENCODED);
        MultiValueMap<String, String> body = new LinkedMultiValueMap<>(grantParams);
        if (connector.tokenEndpointAuth() == OAuth2Connector.TokenEndpointAuth.CLIENT_SECRET_BASIC) {
            headers.setBasicAuth(clientId, clientSecret);
        } else {
            body.add(connector.clientIdParamName(), clientId);
            body.add("client_secret", clientSecret);
        }
        return new HttpEntity<>(body, headers);
    }
}
