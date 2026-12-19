package com.conductor.service;

import com.conductor.entity.Connection;
import com.conductor.integration.DecryptedCredentials;

import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.Map;
import java.util.function.Function;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.lenient;

/**
 * In-memory stand-in for a connection's stored OAuth tokens, wired into a mocked {@link ConnectionService}:
 * the refresh lock simply runs the action, {@code decrypt} reads this store, and {@code updateTokens} writes
 * it (null refresh token keeps the stored one), so a test can refresh repeatedly and observe what a real
 * connection row would hold.
 */
final class FakeTokenStore {

    String accessToken;
    String refreshToken;
    Instant expiresAt;

    FakeTokenStore(String accessToken, String refreshToken, Instant expiresAt) {
        this.accessToken = accessToken;
        this.refreshToken = refreshToken;
        this.expiresAt = expiresAt;
    }

    /** An expired access token and the given refresh token: the state a refresh is triggered from. */
    static FakeTokenStore expired(String refreshToken) {
        return new FakeTokenStore("old-access", refreshToken, Instant.now().minusSeconds(60));
    }

    @SuppressWarnings("unchecked")
    void install(ConnectionService connectionService) {
        lenient().when(connectionService.withTokenRefreshLock(anyString(), any())).thenAnswer(inv -> {
            Connection locked = new Connection();
            locked.setId(inv.getArgument(0));
            return ((Function<Connection, Object>) inv.getArgument(1)).apply(locked);
        });
        lenient().when(connectionService.decrypt(any())).thenAnswer(inv ->
                new DecryptedCredentials(accessToken, refreshToken, expiresAt, Map.of()));
        lenient().doAnswer(inv -> {
            accessToken = inv.getArgument(1);
            String rotated = inv.getArgument(2);
            if (rotated != null && !rotated.isBlank()) {
                refreshToken = rotated;
            }
            OffsetDateTime exp = inv.getArgument(3);
            expiresAt = exp == null ? null : exp.toInstant();
            // Like the real updateTokens, write the new credentials onto the entity it was handed (the
            // instance re-read under the lock), so a test can see what reached which copy of the row.
            Connection target = inv.getArgument(0);
            target.setEncryptedAccessToken("enc:" + accessToken);
            target.setEncryptedRefreshToken("enc:" + refreshToken);
            target.setTokenExpiresAt(exp);
            return null;
        }).when(connectionService).updateTokens(any(), any(), any(), any());
    }
}
