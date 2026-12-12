package com.conductor.trash;

import com.conductor.entity.User;

/** How the trash names whoever deleted an item: a person by their best name, an agent or key by its label. */
final class TrashActors {

    private TrashActors() { }

    static String name(User by, String label) {
        if (by == null) {
            return label != null ? label : "Unknown";
        }
        if (by.getDisplayName() != null && !by.getDisplayName().isBlank()) {
            return by.getDisplayName();
        }
        return by.getName() != null && !by.getName().isBlank() ? by.getName() : by.getEmail();
    }
}
