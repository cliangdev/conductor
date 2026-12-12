package com.conductor.trash;

/** A restored item, as it is now named and placed (a taken name comes back with a suffix). */
public record TrashRestored(String kind, String id, String name, String location) { }
