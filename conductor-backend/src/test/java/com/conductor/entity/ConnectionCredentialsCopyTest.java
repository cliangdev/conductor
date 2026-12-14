package com.conductor.entity;

import org.junit.jupiter.api.Test;

import java.time.OffsetDateTime;

import static org.assertj.core.api.Assertions.assertThat;

class ConnectionCredentialsCopyTest {

    @Test
    void copiesOnlyTheCredentialStateNotConfigOrIdentity() {
        Connection stale = new Connection();
        stale.setId("stale");
        stale.setConfigJson("{\"keep\":true}");
        stale.setEncryptedRefreshToken("old");

        Connection fresh = new Connection();
        fresh.setId("fresh");
        fresh.setConfigJson("{}");
        fresh.setEncryptedAccessToken("new-access");
        fresh.setEncryptedRefreshToken("new-refresh");
        fresh.setEncryptedWebhookSecret("secret");
        fresh.setKmsKeyReference("dek");
        OffsetDateTime expiry = OffsetDateTime.now().plusHours(1);
        fresh.setTokenExpiresAt(expiry);

        stale.copyCredentialsFrom(fresh);

        assertThat(stale.getEncryptedAccessToken()).isEqualTo("new-access");
        assertThat(stale.getEncryptedRefreshToken()).isEqualTo("new-refresh");
        assertThat(stale.getEncryptedWebhookSecret()).isEqualTo("secret");
        assertThat(stale.getKmsKeyReference()).isEqualTo("dek");
        assertThat(stale.getTokenExpiresAt()).isEqualTo(expiry);
        assertThat(stale.getId()).isEqualTo("stale");
        assertThat(stale.getConfigJson()).isEqualTo("{\"keep\":true}");
    }
}
