/**
 * Java records mirroring the Pinterest REST API v5 responses the Pinterest connector reads.
 *
 * Canonical OpenAPI description:
 *   https://github.com/pinterest/api-description
 * API reference:
 *   https://developers.pinterest.com/docs/api/v5/
 *
 * These are anti-corruption-layer DTOs: Pinterest's snake_case vocabulary stops here, and external
 * API concepts do not cross the connector boundary. Unknown fields are ignored so a Pinterest
 * addition never breaks a read.
 */
package com.conductor.integration.connector.pinterest.model;
