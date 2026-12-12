package com.conductor.service;

import com.conductor.entity.MemberRole;
import com.conductor.entity.MemberRoles;
import com.conductor.entity.User;
import com.conductor.exception.ForbiddenException;
import jakarta.persistence.EntityNotFoundException;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import com.conductor.repository.ProjectMemberRepository;
import com.conductor.security.JwtAuthenticationDetails;
import com.conductor.security.ProjectScopedPrincipal;
import com.conductor.security.UserApiKeyAuthenticationToken;
import com.conductor.security.WorkflowRunAuthenticationToken;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.stereotype.Service;
import org.springframework.web.context.request.RequestAttributes;
import org.springframework.web.context.request.RequestContextHolder;

import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

@Service
public class ProjectSecurityService {

    private final ProjectMemberRepository projectMemberRepository;

    public ProjectSecurityService(ProjectMemberRepository projectMemberRepository) {
        this.projectMemberRepository = projectMemberRepository;
    }

    /**
     * Resolves the authenticated caller against a project, or refuses.
     *
     * <p>Two shapes of caller reach a project-scoped endpoint: a human {@link User} principal (JWT or
     * user API key) who must be a member, and a project-scoped machine credential
     * ({@link ProjectScopedPrincipal} — a project API key or a run-scoped MCP token) whose own project
     * must match the one in the path. Note the machine check is against the {@link Authentication},
     * not its principal: those tokens carry the project id as the principal itself.
     *
     * <p>This lives here rather than in each controller because it was copied into five of them, each
     * javadoc'd as mirroring one of the others.
     */
    public ProjectActor requireProjectAccess(String projectId) {
        Authentication auth = SecurityContextHolder.getContext().getAuthentication();
        Object principal = auth != null ? auth.getPrincipal() : null;

        if (principal instanceof User user) {
            if (!isProjectMember(projectId, user.getId())) {
                throw new ForbiddenException("Not a member of this project");
            }
            return ProjectActor.of(user);
        }
        if (auth instanceof ProjectScopedPrincipal scoped && projectId.equals(scoped.getProjectId())) {
            return ProjectActor.agent(agentLabel(auth));
        }
        throw new ForbiddenException("Not a member of this project");
    }

    /**
     * Who may act on one workflow run from a daemon-style endpoint, where the path carries a run id rather
     * than a project id. {@code projectId} is the run's own project, read from the run, never from the request.
     * Accepted: a project API key or run token of that project (a run token only for its own run), or a user
     * API key (a daemon signed in with {@code conductor login}) of an editor of that project. A browser
     * session, a non-member, a reviewer and another project's key are refused with 403.
     */
    public void requireRunScope(String projectId, String runId) {
        Authentication auth = SecurityContextHolder.getContext().getAuthentication();
        if (auth instanceof UserApiKeyAuthenticationToken && auth.getPrincipal() instanceof User) {
            requireProjectEditor(projectId);
            return;
        }
        if (!(auth instanceof ProjectScopedPrincipal scoped) || !projectId.equals(scoped.getProjectId())) {
            throw new ForbiddenException("API key does not belong to project " + projectId);
        }
        if (auth instanceof WorkflowRunAuthenticationToken runToken && !runId.equals(runToken.getRunId())) {
            throw new ForbiddenException("Run token does not belong to run " + runId);
        }
    }

    /**
     * Like {@link #requireProjectAccess}, but a human caller must additionally be an editor (CREATOR or ADMIN).
     * Machine credentials pass: they are issued per project and act on its behalf.
     */
    public ProjectActor requireProjectEditor(String projectId) {
        Authentication auth = SecurityContextHolder.getContext().getAuthentication();
        Object principal = auth != null ? auth.getPrincipal() : null;
        if (principal instanceof User user) {
            // One membership read answers both "is a member" and "may edit".
            Set<MemberRole> roles = effectiveRoles(projectId, user.getId())
                    .orElseThrow(() -> new ForbiddenException("Not a member of this project"));
            if (!roles.contains(MemberRole.CREATOR)) {
                throw new ForbiddenException("Requires the Editor role (or Admin)");
            }
            return ProjectActor.of(user);
        }
        // Machine credentials pass: they are issued per project and act on its behalf.
        return requireProjectAccess(projectId);
    }

    /**
     * Like {@link #requireProjectAccess}, but a human caller must additionally be able to review
     * (REVIEWER or ADMIN). Machine credentials pass, as for {@link #requireProjectEditor}.
     */
    public ProjectActor requireReviewer(String projectId) {
        Authentication auth = SecurityContextHolder.getContext().getAuthentication();
        Object principal = auth != null ? auth.getPrincipal() : null;
        if (principal instanceof User user) {
            Set<MemberRole> roles = effectiveRoles(projectId, user.getId())
                    .orElseThrow(() -> new ForbiddenException("Not a member of this project"));
            if (!roles.contains(MemberRole.REVIEWER)) {
                throw new ForbiddenException("Requires the Reviewer role (or Admin)");
            }
            return ProjectActor.of(user);
        }
        return requireProjectAccess(projectId);
    }

    /**
     * Whether the current request is a person acting in their own browser session: a user JWT sent in
     * the {@code Authorization} header, and nothing else. Excluded on purpose are user API keys (a
     * script, an agent's MCP session), project keys and run tokens (machines), and a JWT that arrived
     * only as the {@code access_token} cookie (the browser attaches it to cross-site requests too).
     */
    public boolean isInteractiveRequest() {
        Authentication auth = SecurityContextHolder.getContext().getAuthentication();
        return auth instanceof UsernamePasswordAuthenticationToken
                && auth.getPrincipal() instanceof User
                && auth.getDetails() instanceof JwtAuthenticationDetails details
                && details.isFromAuthorizationHeader();
    }

    /**
     * Like {@link #requireProjectAccess}, but only a person in their own session passes — for actions
     * whose whole point is that a human did them, such as a creator's posting consent. A machine
     * credential, a user API key or a cookie-only token gets a 403; a non-member gets the same 404 a
     * missing project gets.
     */
    public User requireInteractiveUser(String projectId) {
        Authentication auth = SecurityContextHolder.getContext().getAuthentication();
        if (!isInteractiveRequest()) {
            throw new ForbiddenException(
                    "This needs a person signed in to the Conductor web app; API keys and agents cannot do it");
        }
        User user = (User) auth.getPrincipal();
        if (!isProjectMember(projectId, user.getId())) {
            throw new EntityNotFoundException("Project not found");
        }
        return user;
    }

    /**
     * A member <em>user</em>, however they authenticated (JWT or user API key): for actions that must be
     * bound to a person but may be started by that person's own agent. A project key or run token has no
     * user and gets a 403; a non-member gets the 404 a missing project gets.
     */
    public User requireMemberUser(String projectId) {
        Authentication auth = SecurityContextHolder.getContext().getAuthentication();
        if (auth == null || !(auth.getPrincipal() instanceof User user)) {
            throw new ForbiddenException("This needs a signed-in user; project keys and run tokens cannot do it");
        }
        if (!isProjectMember(projectId, user.getId())) {
            throw new EntityNotFoundException("Project not found");
        }
        return user;
    }

    /**
     * ADMIN only, and only a person: for actions that spend the workspace's money or change its configuration.
     * A project key or run token has no user, so no machine credential passes; a user API key does, as the
     * Admin's own. Anyone else (a non-admin member, a non-member, no authentication) gets a 403.
     */
    public User requireAdminUser(String projectId) {
        User user = currentUserOrNull();
        if (user == null || !isProjectAdmin(projectId, user.getId())) {
            throw new ForbiddenException("Requires the Admin role");
        }
        return user;
    }

    /** The authenticated user, or null for a machine credential or no authentication. */
    public User currentUserOrNull() {
        Authentication auth = SecurityContextHolder.getContext().getAuthentication();
        return auth != null && auth.getPrincipal() instanceof User user ? user : null;
    }

    /**
     * Who the current caller is, as a stable string for scoping per-caller records such as idempotency keys: the
     * user's id, or for a project key or run token the credential's own name (its project id). Never null.
     */
    public String currentActorId() {
        Authentication auth = SecurityContextHolder.getContext().getAuthentication();
        if (auth != null && auth.getPrincipal() instanceof User user) {
            return user.getId();
        }
        String name = auth == null ? null : auth.getName();
        return "machine:" + (name == null ? "unknown" : name);
    }

    /** How the current request authenticated, for the consent audit. */
    public String credentialType() {
        Authentication auth = SecurityContextHolder.getContext().getAuthentication();
        if (auth == null) {
            return "UNKNOWN";
        }
        if (auth instanceof UserApiKeyAuthenticationToken) {
            return "USER_API_KEY";
        }
        if (auth instanceof WorkflowRunAuthenticationToken) {
            return "RUN_TOKEN";
        }
        if (auth instanceof ProjectScopedPrincipal) {
            return "PROJECT_API_KEY";
        }
        if (auth instanceof UsernamePasswordAuthenticationToken && auth.getPrincipal() instanceof User) {
            return auth.getDetails() instanceof JwtAuthenticationDetails details
                    && details.isFromAuthorizationHeader() ? "JWT_HEADER" : "JWT_COOKIE";
        }
        return "UNKNOWN";
    }

    /** The name of the API key the request authenticated with, or null for a session, a run token or no key. */
    public String credentialName() {
        Authentication auth = SecurityContextHolder.getContext().getAuthentication();
        String name = null;
        if (auth instanceof UserApiKeyAuthenticationToken key) {
            name = key.getKeyName();
        } else if (auth instanceof com.conductor.security.ApiKeyAuthenticationToken key) {
            name = key.getKeyName();
        }
        if (name == null) {
            return null;
        }
        // Shown in History as a label: no control characters, trimmed, at most 100 characters.
        String clean = name.replaceAll("\\p{Cntrl}", "").strip();
        if (clean.length() > 100) {
            clean = clean.substring(0, 100).strip();
        }
        return clean.isEmpty() ? null : clean;
    }

    /** Byline for a machine actor — the run id when there is one, so writes stay traceable to a run. */
    private String agentLabel(Authentication auth) {
        if (auth instanceof WorkflowRunAuthenticationToken run && run.getRunId() != null) {
            String runId = run.getRunId();
            return "Agent (run " + runId.substring(0, Math.min(8, runId.length())) + ")";
        }
        return "Agent";
    }

    /**
     * Membership answers are remembered for the rest of the current HTTP request: a publishing request asks
     * "is this user a member / an editor" from the controller's service, then again from every service it
     * calls, and each ask is a round trip to the database. Only a <em>positive</em> answer is remembered, and
     * only on a thread that has a request bound (outside one - a scheduler, a test - nothing is cached), so a
     * membership granted mid-request is seen at once and the cache never outlives the request that read it.
     */
    private static final String MEMBERSHIP_ATTRIBUTE = ProjectSecurityService.class.getName() + ".memberships";

    private static final class Memberships {
        final Set<String> members = ConcurrentHashMap.newKeySet();
        final Map<String, Set<MemberRole>> roles = new ConcurrentHashMap<>();
    }

    private static Memberships requestMemberships() {
        RequestAttributes attributes = RequestContextHolder.getRequestAttributes();
        if (attributes == null) {
            return null;
        }
        Object cached = attributes.getAttribute(MEMBERSHIP_ATTRIBUTE, RequestAttributes.SCOPE_REQUEST);
        if (cached instanceof Memberships memberships) {
            return memberships;
        }
        Memberships memberships = new Memberships();
        attributes.setAttribute(MEMBERSHIP_ATTRIBUTE, memberships, RequestAttributes.SCOPE_REQUEST);
        return memberships;
    }

    private static String membershipKey(String projectId, String userId) {
        return projectId + "|" + userId;
    }

    public boolean isProjectMember(String projectId, String userId) {
        Memberships cache = requestMemberships();
        String key = membershipKey(projectId, userId);
        if (cache != null && cache.members.contains(key)) {
            return true;
        }
        boolean member = projectMemberRepository.existsByProjectIdAndUserId(projectId, userId);
        if (member && cache != null) {
            cache.members.add(key);
        }
        return member;
    }

    /** Whether the user holds {@code role}; ADMIN implies every role. */
    public boolean hasRole(String projectId, String userId, MemberRole role) {
        return effectiveRoles(projectId, userId).map(roles -> roles.contains(role)).orElse(false);
    }

    public boolean isProjectAdmin(String projectId, String userId) {
        return hasRole(projectId, userId, MemberRole.ADMIN);
    }

    /** Whether the user may edit content: holds CREATOR (or ADMIN, which implies it). */
    public boolean isEditor(String projectId, String userId) {
        return hasRole(projectId, userId, MemberRole.CREATOR);
    }

    /**
     * Refuses a member who cannot edit (a Reviewer-only member or a read-only Viewer) with a 403. Callers
     * that must hide a project from non-members check membership first; this throws for a non-member too.
     */
    public void requireEditor(String projectId, String userId) {
        if (!isEditor(projectId, userId)) {
            throw new ForbiddenException(
                    "Requires the Editor role (or Admin); members without it can read and comment only");
        }
    }

    /** Whether the user may review work: holds REVIEWER (or ADMIN, which implies it). */
    public boolean canReview(String projectId, String userId) {
        return hasRole(projectId, userId, MemberRole.REVIEWER);
    }

    /**
     * The roles a member effectively holds (ADMIN expands to all three; an empty set is a read-only
     * viewer), or empty when the user is not a member. The single place roles are resolved.
     */
    public Optional<Set<MemberRole>> effectiveRoles(String projectId, String userId) {
        Memberships cache = requestMemberships();
        String key = membershipKey(projectId, userId);
        Set<MemberRole> known = cache == null ? null : cache.roles.get(key);
        if (known != null) {
            return Optional.of(known);
        }
        Optional<Set<MemberRole>> roles = projectMemberRepository.findByProjectIdAndUserId(projectId, userId)
                .map(member -> MemberRoles.effective(member.getRoles()));
        if (roles.isPresent() && cache != null) {
            cache.roles.put(key, roles.get());
            cache.members.add(key);
        }
        return roles;
    }
}
