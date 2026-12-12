package com.conductor.support;

import com.conductor.service.StorageService;
import jakarta.persistence.EntityNotFoundException;

import java.time.Duration;
import java.util.Map;
import java.util.OptionalLong;
import java.util.concurrent.ConcurrentHashMap;

/** A bucket in a map, for tests that must never reach real storage. A missing object reads as "not found", as GCS does. */
public class InMemoryStorageService implements StorageService {

    public final Map<String, byte[]> objects = new ConcurrentHashMap<>();

    @Override public void upload(String path, byte[] content, String contentType) { objects.put(path, content); }

    @Override public byte[] download(String path) {
        byte[] bytes = objects.get(path);
        if (bytes == null) {
            throw new EntityNotFoundException("No object at " + path);
        }
        return bytes;
    }

    @Override public void uploadIfAbsent(String path, byte[] content, String contentType) { objects.putIfAbsent(path, content); }
    @Override public void copy(String source, String destination) { objects.put(destination, download(source)); }
    @Override public String generateSignedUrl(String path, int expiryMinutes) { return "memory://" + path; }
    @Override public String generateFreshSignedUrl(String path, Duration lifetime) { return "memory://" + path; }
    @Override public void delete(String path) { objects.remove(path); }
    @Override public void deleteByPrefix(String prefix) {
        StorageService.requireFolderPrefix(prefix);
        objects.keySet().removeIf(k -> k.startsWith(prefix));
    }
    @Override public boolean isHealthy() { return true; }
    @Override public OptionalLong objectSize(String path) {
        byte[] b = objects.get(path);
        return b == null ? OptionalLong.empty() : OptionalLong.of(b.length);
    }
    @Override public String generateSignedUploadUrl(String path, String contentType, int expiryMinutes) { return null; }
}
