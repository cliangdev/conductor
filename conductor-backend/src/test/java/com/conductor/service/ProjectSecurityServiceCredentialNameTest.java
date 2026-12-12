package com.conductor.service;

import com.conductor.entity.User;
import com.conductor.security.ApiKeyAuthenticationToken;
import com.conductor.security.UserApiKeyAuthenticationToken;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;

/** TP-136: the key name shown as a History byline is cleaned, and never blank. */
class ProjectSecurityServiceCredentialNameTest {

    private final ProjectSecurityService service =
            new ProjectSecurityService(null);

    @AfterEach
    void clear() {
        SecurityContextHolder.clearContext();
    }

    private String nameOf(String keyName) {
        SecurityContextHolder.getContext().setAuthentication(new ApiKeyAuthenticationToken("p1", keyName));
        return service.credentialName();
    }

    @Test
    void controlCharactersAreStripped() {
        assertThat(nameOf("bo\u0000t\n\tname\u0007")).isEqualTo("botname");
    }

    @Test
    void surroundingWhitespaceIsTrimmed() {
        assertThat(nameOf("   release bot  ")).isEqualTo("release bot");
    }

    @Test
    void aNameOverOneHundredCharactersIsCapped() {
        assertThat(nameOf("x".repeat(250))).hasSize(100);
    }

    @Test
    void aBlankOrControlOnlyNameIsNull_soTheCallerFallsBackToAnotherLabel() {
        assertThat(nameOf("   ")).isNull();
        assertThat(nameOf("\u0000\n")).isNull();
        assertThat(nameOf(null)).isNull();
    }

    @Test
    void aUserKeyNameIsCleanedToo() {
        SecurityContextHolder.getContext().setAuthentication(
                new UserApiKeyAuthenticationToken(mock(User.class), " laptop\u0000 "));
        assertThat(service.credentialName()).isEqualTo("laptop");
    }

    @Test
    void aSessionHasNoCredentialName() {
        SecurityContextHolder.getContext().setAuthentication(new UsernamePasswordAuthenticationToken("u", "p"));
        assertThat(service.credentialName()).isNull();
    }
}
