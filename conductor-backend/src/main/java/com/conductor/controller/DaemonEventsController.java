package com.conductor.controller;

import com.conductor.entity.WorkflowJobStatus;
import com.conductor.entity.WorkflowRun;
import com.conductor.generated.api.DaemonApi;
import com.conductor.generated.model.AckDaemonEventsRequest;
import com.conductor.generated.model.CompleteWorkflowJobRequest;
import com.conductor.generated.model.DaemonEventDto;
import com.conductor.generated.model.DaemonEventsResponse;
import com.conductor.generated.model.JobDispatchPayloadDto;
import com.conductor.repository.WorkflowRunRepository;
import com.conductor.service.DaemonEventService;
import com.conductor.service.ProjectSecurityService;
import com.conductor.workflow.JobDispatchPayloadService;
import com.conductor.workflow.WorkflowJobOrchestrator;
import jakarta.persistence.EntityNotFoundException;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;

@RestController
public class DaemonEventsController implements DaemonApi {

    private final DaemonEventService daemonEventService;
    private final JobDispatchPayloadService jobDispatchPayloadService;
    private final WorkflowJobOrchestrator workflowJobOrchestrator;
    private final WorkflowRunRepository runRepository;
    private final ProjectSecurityService projectSecurityService;

    public DaemonEventsController(DaemonEventService daemonEventService,
                                   JobDispatchPayloadService jobDispatchPayloadService,
                                   WorkflowJobOrchestrator workflowJobOrchestrator,
                                   WorkflowRunRepository runRepository,
                                   ProjectSecurityService projectSecurityService) {
        this.daemonEventService = daemonEventService;
        this.jobDispatchPayloadService = jobDispatchPayloadService;
        this.workflowJobOrchestrator = workflowJobOrchestrator;
        this.runRepository = runRepository;
        this.projectSecurityService = projectSecurityService;
    }

    @Override
    public ResponseEntity<DaemonEventsResponse> getDaemonEvents(String projectId) {
        projectSecurityService.requireProjectAccess(projectId);
        List<DaemonEventDto> events = daemonEventService.getDaemonEvents(projectId);
        DaemonEventsResponse response = new DaemonEventsResponse();
        response.setEvents(events);
        return ResponseEntity.ok(response);
    }

    @Override
    public ResponseEntity<Void> ackDaemonEvents(String projectId, AckDaemonEventsRequest ackDaemonEventsRequest) {
        projectSecurityService.requireProjectAccess(projectId);
        daemonEventService.acknowledgeEvents(projectId, ackDaemonEventsRequest.getEventIds());
        return ResponseEntity.noContent().build();
    }

    @Override
    public ResponseEntity<JobDispatchPayloadDto> getJobDispatchPayload(String runId, String jobId) {
        requireProjectApiKeyScopeForRun(runId);
        return ResponseEntity.ok(jobDispatchPayloadService.buildPayload(runId, jobId));
    }

    @Override
    public ResponseEntity<Void> completeWorkflowJob(String runId, String jobId, CompleteWorkflowJobRequest request) {
        requireProjectApiKeyScopeForRun(runId);
        WorkflowJobStatus terminalStatus = WorkflowJobStatus.valueOf(request.getStatus());
        workflowJobOrchestrator.completeRemoteJob(runId, jobId, terminalStatus, request.getErrorReason());
        return ResponseEntity.ok().build();
    }

    /**
     * runId/jobId don't carry the project in the path, so these load the run and check the authenticated
     * principal against the run's own project (see {@link ProjectSecurityService#requireRunScope}).
     * getDaemonEvents/ackDaemonEvents take the project from the path, so they check membership of that
     * project instead.
     */
    private void requireProjectApiKeyScopeForRun(String runId) {
        WorkflowRun run = runRepository.findByIdWithWorkflow(runId)
                .orElseThrow(() -> new EntityNotFoundException("Run not found: " + runId));
        projectSecurityService.requireRunScope(run.getWorkflow().getProject().getId(), runId);
    }
}
