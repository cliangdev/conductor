package com.conductor.integration.connector.pinterest;

import com.conductor.integration.connector.pinterest.PinterestClient.PinterestApiException;

/** The one place a permanent Pinterest failure becomes the sentence a human reads. */
final class PinterestErrors {

    private PinterestErrors() {}

    /**
     * What to tell the account owner about a permanent failure: a 401 is always an expired or revoked token;
     * a 403 names {@code forbiddenCause} (what a refusal means for the call that was made), because a
     * Pin create can be refused for a board the account cannot write to where a read cannot.
     */
    static String permanentMessage(PinterestApiException e, String forbiddenCause) {
        if (e.status() == 401) {
            return "Pinterest rejected the access token (expired or revoked); reconnect the account. "
                    + e.getMessage();
        }
        if (e.status() == 403) {
            return "Pinterest denied access (" + forbiddenCause + "); reconnect the account and grant every "
                    + "requested permission. " + e.getMessage();
        }
        return e.getMessage();
    }
}
