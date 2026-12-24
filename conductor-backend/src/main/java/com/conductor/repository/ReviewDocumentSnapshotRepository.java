package com.conductor.repository;

import com.conductor.entity.ReviewDocumentSnapshot;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import java.util.Collection;
import java.util.List;

public interface ReviewDocumentSnapshotRepository extends JpaRepository<ReviewDocumentSnapshot, String> {

    List<ReviewDocumentSnapshot> findByReviewIdIn(Collection<String> reviewIds);

    /** Runs at once (not at flush), so the replacement rows inserted after it cannot meet the unique key first. */
    @Modifying(flushAutomatically = true)
    @Query("delete from ReviewDocumentSnapshot s where s.reviewId = :reviewId")
    void deleteByReviewId(@Param("reviewId") String reviewId);
}
