package com.conductor.trash;

import java.time.OffsetDateTime;

/**
 * What the trash list shows for one item, whatever its kind. {@code deletedById} is null when an agent or key deleted it;
 * {@code link} is an app path to where the item belonged, or null when there is none.
 */
public record TrashItem(String kind, String id, String name, String location, String link, String deletedById,
                        String deletedByName, OffsetDateTime deletedAt, int daysLeft) { }
