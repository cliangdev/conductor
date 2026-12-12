package com.conductor.service;

import com.conductor.entity.DocVersion;
import com.conductor.entity.ProjectDoc;
import org.springframework.stereotype.Component;

/**
 * The one place that knows where a Project Doc's text lives (COND-149). A row that still holds text (the row copy is
 * on, or the doc predates cloud storage) answers from the row with no download. Otherwise the row names a hash-named
 * object, which is downloaded and must hash to the row's hash: a missing object or a mismatch throws, and other
 * content is never returned in its place. A row with neither text nor an object has no text (null).
 *
 * <p>Never call this inside a row lock or a transaction that is open for long: the download holds a connection.
 */
@Component
public class ProjectDocContentReader {

    private final DocumentContentReader objects;

    public ProjectDocContentReader(DocumentContentReader objects) {
        this.objects = objects;
    }

    public String read(ProjectDoc doc) {
        return read(doc.getId(), doc.getContent(), doc.getStoragePath(), doc.getContentHash());
    }

    public String read(DocVersion version) {
        return read(version.getId(), version.getContent(), version.getStoragePath(), version.getContentHash());
    }

    /**
     * The same rule for a row that is not a {@link ProjectDoc} or {@link DocVersion} (a wiki page's rendered object,
     * for the search reconciler): row text if given, else the verified hash-named object, else null.
     */
    public String read(String ownerId, String rowText, String path, String hash) {
        if (rowText != null) {
            return rowText;
        }
        if (path == null) {
            return null;
        }
        if (hash == null || !path.endsWith("/" + hash)) {
            throw new DocumentContentMissingException(ownerId, path, null);
        }
        return objects.readObject(ownerId, path, hash);
    }
}
