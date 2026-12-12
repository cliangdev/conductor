package com.conductor.controller;

import com.conductor.entity.User;
import com.conductor.exception.ForbiddenException;
import com.conductor.generated.api.TrashApi;
import com.conductor.generated.model.TrashActor;
import com.conductor.generated.model.TrashList;
import com.conductor.generated.model.TrashRestoreResponse;
import com.conductor.service.ProjectSecurityService;
import com.conductor.trash.TrashItem;
import com.conductor.trash.TrashRestored;
import com.conductor.trash.TrashService;
import jakarta.persistence.EntityNotFoundException;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.RestController;

@RestController
public class TrashController implements TrashApi {

    private final TrashService trashService;
    private final ProjectSecurityService projectSecurityService;

    public TrashController(TrashService trashService, ProjectSecurityService projectSecurityService) {
        this.trashService = trashService;
        this.projectSecurityService = projectSecurityService;
    }

    @Override
    public ResponseEntity<TrashList> listTrash(String projectId) {
        requireMember(projectId);
        TrashList body = new TrashList().retentionDays(TrashService.RETENTION_DAYS);
        trashService.list(projectId).forEach(item -> body.addItemsItem(toResponse(item)));
        return ResponseEntity.ok(body);
    }

    @Override
    public ResponseEntity<TrashRestoreResponse> restoreFromTrash(String projectId, String kind, String id) {
        requireEditor(projectId);
        TrashRestored restored = trashService.restore(projectId, kind, id);
        return ResponseEntity.ok(new TrashRestoreResponse()
                .kind(restored.kind()).id(restored.id()).name(restored.name()).location(restored.location()));
    }

    /**
     * Admin only, and only a person in their own session: a permanent delete cannot be undone, so no API key, project key
     * or run token may do it, even an Admin's own (requireAdminUser alone would let a user API key through). A
     * non-member gets the 404, any other refusal the 403.
     */
    @Override
    public ResponseEntity<Void> deleteFromTrash(String projectId, String kind, String id) {
        User person = projectSecurityService.requireInteractiveUser(projectId);
        if (!projectSecurityService.isProjectAdmin(projectId, person.getId())) {
            throw new ForbiddenException("Requires the Admin role");
        }
        trashService.purgeNow(projectId, kind, id);
        return ResponseEntity.noContent().build();
    }

    /** The trash hides the Workspace from a non-member: the same 404 a missing item gets. */
    private void requireMember(String projectId) {
        try {
            projectSecurityService.requireProjectAccess(projectId);
        } catch (ForbiddenException notAMember) {
            throw new EntityNotFoundException("Not found");
        }
    }

    /**
     * A non-member gets the 404, a member who may not edit the 403. One check for every kind: Project Docs, Work Item
     * documents and wiki pages are all deleted (and restored) by an Editor, which is {@code requireProjectEditor}. A kind
     * with a different rule would move this check into its {@code TrashSource}.
     */
    private void requireEditor(String projectId) {
        try {
            projectSecurityService.requireProjectEditor(projectId);
        } catch (ForbiddenException refused) {
            requireMember(projectId);
            throw refused;
        }
    }

    private static com.conductor.generated.model.TrashItem toResponse(TrashItem item) {
        return new com.conductor.generated.model.TrashItem()
                .kind(item.kind()).id(item.id()).name(item.name()).location(item.location()).link(item.link())
                .deletedBy(new TrashActor().id(item.deletedById()).name(item.deletedByName()))
                .deletedAt(item.deletedAt()).daysLeft(item.daysLeft());
    }
}
