package com.conductor.security;

import com.conductor.entity.User;
import org.springframework.security.authentication.AbstractAuthenticationToken;

import java.util.List;

public class UserApiKeyAuthenticationToken extends AbstractAuthenticationToken {

    private final User user;

    private final String keyName;

    public UserApiKeyAuthenticationToken(User user) {
        this(user, null);
    }

    public UserApiKeyAuthenticationToken(User user, String keyName) {
        super(List.of());
        this.user = user;
        this.keyName = keyName;
        setAuthenticated(true);
    }

    /** The label the key was given when it was made, or null. */
    public String getKeyName() {
        return keyName;
    }

    @Override
    public Object getCredentials() {
        return null;
    }

    @Override
    public Object getPrincipal() {
        return user;
    }
}
