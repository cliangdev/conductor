package com.conductor.trash;

import com.conductor.config.SecurityConfig;
import com.conductor.exception.GlobalExceptionHandler;
import com.conductor.internal.SchedulerInternalController;
import com.conductor.repository.ProjectApiKeyRepository;
import com.conductor.repository.UserApiKeyRepository;
import com.conductor.repository.UserRepository;
import com.conductor.scheduling.ScheduledJobRunner;
import com.conductor.scheduling.ScheduledJobRunner.RunResult;
import com.conductor.scheduling.SchedulerTokenVerifier;
import com.conductor.scheduling.TickOutcome;
import com.conductor.service.JwtService;
import com.conductor.workflow.RunTokenService;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.context.annotation.Import;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

import java.util.Optional;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/** COND-163 / AC-P0-8.6: the purge endpoint answers only the scheduler's identity token. */
@WebMvcTest(SchedulerInternalController.class)
@Import({SecurityConfig.class, GlobalExceptionHandler.class})
class TrashPurgeEndpointTest {

    private static final String URL = "/internal/v1/scheduler/jobs/trash-purge";

    @Autowired private MockMvc mockMvc;

    @MockitoBean private SchedulerTokenVerifier verifier;
    @MockitoBean private ScheduledJobRunner runner;
    @MockitoBean private JwtService jwtService;
    @MockitoBean private UserRepository userRepository;
    @MockitoBean private ProjectApiKeyRepository projectApiKeyRepository;
    @MockitoBean private UserApiKeyRepository userApiKeyRepository;
    @MockitoBean private RunTokenService runTokenService;

    /** TP-82 */
    @Test
    void withoutTheSchedulerTokenIs401AndNothingIsPurged() throws Exception {
        when(verifier.verify(null)).thenReturn(Optional.empty());
        mockMvc.perform(post(URL)).andExpect(status().isUnauthorized());
        verify(runner, never()).run(any());
    }

    @Test
    void withAWrongTokenIs401AndNothingIsPurged() throws Exception {
        when(verifier.verify("user-jwt")).thenReturn(Optional.empty());
        mockMvc.perform(post(URL).header("Authorization", "Bearer user-jwt")).andExpect(status().isUnauthorized());
        verify(runner, never()).run(any());
    }

    @Test
    void withTheSchedulerTokenRunsTheTrashPurgeJob() throws Exception {
        when(verifier.verify("good")).thenReturn(Optional.of("s@x.com"));
        when(runner.run("trash-purge")).thenReturn(new RunResult(TickOutcome.RAN, 5));
        mockMvc.perform(post(URL).header("Authorization", "Bearer good"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.job").value("trash-purge"))
                .andExpect(jsonPath("$.outcome").value("RAN"));
    }
}
