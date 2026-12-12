package com.conductor.security;

import org.springframework.security.authentication.AbstractAuthenticationToken;

import java.util.List;

public class ApiKeyAuthenticationToken extends AbstractAuthenticationToken implements ProjectScopedPrincipal {

    private final String projectId;

    private final String keyName;

    public ApiKeyAuthenticationToken(String projectId) {
        this(projectId, null);
    }

    public ApiKeyAuthenticationToken(String projectId, String keyName) {
        super(List.of());
        this.projectId = projectId;
        this.keyName = keyName;
        setAuthenticated(true);
    }

    /** The name the key was given when it was made, or null. */
    public String getKeyName() {
        return keyName;
    }

    @Override
    public Object getCredentials() {
        return null;
    }

    @Override
    public Object getPrincipal() {
        return projectId;
    }

    @Override
    public String getProjectId() {
        return projectId;
    }
}
