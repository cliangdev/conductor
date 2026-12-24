package com.conductor.service;

import jakarta.persistence.LockTimeoutException;
import jakarta.persistence.PersistenceException;
import org.hibernate.exception.ConstraintViolationException;
import org.junit.jupiter.api.Test;
import org.springframework.dao.CannotAcquireLockException;
import org.springframework.dao.DataIntegrityViolationException;

import java.sql.SQLException;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * COND-189: a rename reports "That name is taken" only for a clash on the live-filename index. Any other
 * failure (a lock timeout, another constraint, a transient error) is not a taken name.
 */
class DocumentRenameConflictTest {

    private static final String DUPLICATE_NAME =
            "ERROR: duplicate key value violates unique constraint \"idx_documents_live_filename\"";

    @Test
    void theLiveFilenameIndexViolationThroughSpringAndHibernateIsANameClash() {
        var hibernate = new ConstraintViolationException("could not execute statement",
                new SQLException(DUPLICATE_NAME, "23505"), "idx_documents_live_filename");

        assertThat(DocumentService.isLiveFilenameViolation(new DataIntegrityViolationException("x", hibernate))).isTrue();
    }

    @Test
    void theDriversUniqueViolationOfThatIndexIsANameClashEvenWithoutHibernatesConstraintName() {
        var wrapped = new PersistenceException(new RuntimeException(new SQLException(DUPLICATE_NAME, "23505")));

        assertThat(DocumentService.isLiveFilenameViolation(wrapped)).isTrue();
    }

    @Test
    void aUniqueViolationOfAnotherIndexIsNotANameClash() {
        var other = new SQLException("ERROR: duplicate key value violates unique constraint \"documents_pkey\"", "23505");
        var hibernate = new ConstraintViolationException("could not execute statement", other, "documents_pkey");

        assertThat(DocumentService.isLiveFilenameViolation(new DataIntegrityViolationException("x", hibernate))).isFalse();
    }

    @Test
    void aNotNullViolationIsNotANameClash() {
        var notNull = new SQLException("ERROR: null value in column \"filename\" violates not-null constraint", "23502");

        assertThat(DocumentService.isLiveFilenameViolation(new DataIntegrityViolationException("x", notNull))).isFalse();
    }

    @Test
    void aLockTimeoutIsNotANameClash() {
        assertThat(DocumentService.isLiveFilenameViolation(new LockTimeoutException("lock wait timeout"))).isFalse();
        assertThat(DocumentService.isLiveFilenameViolation(new CannotAcquireLockException("could not obtain lock",
                new SQLException("ERROR: canceling statement due to lock timeout", "55P03")))).isFalse();
    }

    @Test
    void aTransientDatabaseFailureIsNotANameClash() {
        var down = new PersistenceException(new SQLException("connection reset", "08006"));

        assertThat(DocumentService.isLiveFilenameViolation(down)).isFalse();
    }
}
