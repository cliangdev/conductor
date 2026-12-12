package com.conductor.trash;

/** A permanent delete that stopped part-way (storage down, say); the row is kept and the delete can be retried. */
public class TrashPurgeFailedException extends RuntimeException {

    public TrashPurgeFailedException(String kind, String id, Throwable cause) {
        super("Could not permanently delete " + kind + " " + id, cause);
    }
}
