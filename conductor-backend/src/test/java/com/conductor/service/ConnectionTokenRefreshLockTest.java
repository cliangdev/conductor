package com.conductor.service;

import com.conductor.entity.Connection;
import com.conductor.entity.Project;
import com.conductor.entity.User;
import com.conductor.repository.ConnectionRepository;
import com.conductor.repository.ProjectRepository;
import com.conductor.repository.UserRepository;
import com.conductor.support.AbstractNoneWebIntegrationTest;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

import java.util.List;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * Proves {@link ConnectionService#withTokenRefreshLock} against real Postgres: two refreshers of one
 * connection run strictly one after the other, a different connection is not blocked, and an exception
 * from the action reaches the caller (and releases the lock). Deliberately not {@code @Transactional}:
 * the lock is transaction-scoped, so each thread needs its own committed-or-closed transaction.
 */
class ConnectionTokenRefreshLockTest extends AbstractNoneWebIntegrationTest {

    @Autowired private ConnectionService connectionService;
    @Autowired private ConnectionRepository connectionRepository;
    @Autowired private ProjectRepository projectRepository;
    @Autowired private UserRepository userRepository;
    @Autowired private org.springframework.jdbc.core.JdbcTemplate jdbc;
    @Autowired private org.springframework.transaction.PlatformTransactionManager txManager;

    private User creator;
    private Project project;
    private Connection first;
    private Connection second;

    @BeforeEach
    void setUp() {
        creator = new User();
        creator.setFirebaseUid("test-uid-" + UUID.randomUUID());
        creator.setEmail(UUID.randomUUID() + "@example.com");
        creator.setName("Refresh Lock Creator");
        creator = userRepository.save(creator);

        project = new Project();
        project.setName("Refresh Lock Project");
        project.setKey("RL" + UUID.randomUUID().toString().substring(0, 6).toUpperCase());
        project.setCreatedBy(creator);
        project = projectRepository.save(project);

        first = newConnection();
        second = newConnection();
    }

    @AfterEach
    void tearDown() {
        connectionRepository.deleteAllById(List.of(first.getId(), second.getId()));
        projectRepository.deleteById(project.getId());
        userRepository.deleteById(creator.getId());
    }

    private Connection newConnection() {
        Connection c = new Connection();
        c.setProjectId(project.getId());
        c.setConnectorId("pinterest");
        c.setAuthType("OAUTH2");
        c.setStatus("ACTIVE");
        c.setConfigJson("{}");
        c.setVisibilityPolicy("{\"minRole\":\"REVIEWER\"}");
        return connectionRepository.saveAndFlush(c);
    }

    @Test
    void refreshersOfOneConnectionRunOneAtATime_andOtherConnectionsAreNotBlocked() throws Exception {
        List<String> events = new CopyOnWriteArrayList<>();
        CountDownLatch holderInside = new CountDownLatch(1);
        CountDownLatch releaseHolder = new CountDownLatch(1);
        ExecutorService pool = Executors.newFixedThreadPool(3);
        try {
            Future<?> holder = pool.submit(() -> connectionService.withTokenRefreshLock(first.getId(), c -> {
                events.add("holder-in");
                holderInside.countDown();
                await(releaseHolder);
                events.add("holder-out");
                return null;
            }));
            assertThat(holderInside.await(10, TimeUnit.SECONDS)).isTrue();

            Future<?> waiter = pool.submit(() -> connectionService.withTokenRefreshLock(first.getId(), c -> {
                events.add("waiter-in");
                return null;
            }));
            // A different connection takes its own lock while the first is held.
            pool.submit(() -> connectionService.withTokenRefreshLock(second.getId(), c -> {
                events.add("other-in");
                return null;
            })).get(10, TimeUnit.SECONDS);

            // Give the waiter ample time to (wrongly) enter; it must still be blocked on the lock.
            Thread.sleep(500);
            assertThat(events).containsExactly("holder-in", "other-in");
            assertThat(waiter.isDone()).isFalse();

            releaseHolder.countDown();
            holder.get(10, TimeUnit.SECONDS);
            waiter.get(10, TimeUnit.SECONDS);
            assertThat(events).containsExactly("holder-in", "other-in", "holder-out", "waiter-in");
        } finally {
            releaseHolder.countDown();
            pool.shutdownNow();
        }
    }

    @Test
    void anExceptionFromTheActionPropagatesAndReleasesTheLock() {
        assertThatThrownBy(() -> connectionService.<Void>withTokenRefreshLock(first.getId(), c -> {
            throw new IllegalStateException("provider said no");
        })).isInstanceOf(IllegalStateException.class).hasMessage("provider said no");

        // Would block forever (and fail the test by timeout) if the failed attempt kept the lock.
        String seen = connectionService.withTokenRefreshLock(first.getId(), Connection::getId);
        assertThat(seen).isEqualTo(first.getId());
    }

    @Test
    void theActionSeesTheDatabaseRowEvenWhenTheCallerAlreadyLoadedItInTheSameTransaction() {
        String seen = new org.springframework.transaction.support.TransactionTemplate(txManager).execute(status -> {
            // The caller's transaction holds a managed copy of the row...
            Connection managed = connectionRepository.findById(first.getId()).orElseThrow();
            assertThat(managed.getHealthMessage()).isNull();
            // ...then the row changes underneath it, as another instance's refresh would change it.
            jdbc.update("UPDATE connection SET health_message = 'changed-underneath' WHERE id = ?", first.getId());
            // The lock joins this transaction; its re-read must not be served the stale managed copy.
            return connectionService.withTokenRefreshLock(first.getId(), Connection::getHealthMessage);
        });
        assertThat(seen).isEqualTo("changed-underneath");
    }

    @Test
    void theWaitForTheLockIsBoundedByALocalLockTimeout() {
        String timeout = connectionService.withTokenRefreshLock(first.getId(),
                c -> jdbc.queryForObject("SELECT current_setting('lock_timeout')", String.class));
        assertThat(timeout).isEqualTo("15s");
    }

    @Test
    void aFailureThatIsNotAProviderRejectionRollsTheActionsWritesBackAndSurfacesAsItself() {
        assertThatThrownBy(() -> connectionService.<Void>withTokenRefreshLock(first.getId(), c -> {
            jdbc.update("UPDATE connection SET health_message = 'written-then-failed' WHERE id = ?", first.getId());
            throw new IllegalStateException("sql blew up");
        })).isInstanceOf(IllegalStateException.class).hasMessage("sql blew up");

        assertThat(jdbc.queryForObject("SELECT health_message FROM connection WHERE id = ?", String.class,
                first.getId())).isNull();
    }

    @Test
    void aProviderRejectionKeepsTheHealthWritesTheActionMadeBeforeThrowing() {
        assertThatThrownBy(() -> connectionService.<Void>withTokenRefreshLock(first.getId(), c -> {
            jdbc.update("UPDATE connection SET health_message = 'marked-unhealthy' WHERE id = ?", first.getId());
            throw new com.conductor.integration.OAuthReauthRequiredException("dead refresh token", null);
        })).isInstanceOf(com.conductor.integration.OAuthReauthRequiredException.class);

        assertThat(jdbc.queryForObject("SELECT health_message FROM connection WHERE id = ?", String.class,
                first.getId())).isEqualTo("marked-unhealthy");
    }

    private static void await(CountDownLatch latch) {
        try {
            latch.await(10, TimeUnit.SECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }
}
