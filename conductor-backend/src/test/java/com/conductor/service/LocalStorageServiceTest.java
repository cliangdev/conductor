package com.conductor.service;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class LocalStorageServiceTest {

    @TempDir
    Path tempDir;

    private LocalStorageService localStorageService;

    @BeforeEach
    void setUp() {
        localStorageService = new LocalStorageService(tempDir.toString(), "http://localhost:8080");
    }

    @Test
    void uploadWritesFileToCorrectPath() throws IOException {
        byte[] content = "hello world".getBytes();
        localStorageService.upload("proj/issues/issue-1/doc-1/spec.md", content, "text/markdown");

        Path written = tempDir.resolve("proj/issues/issue-1/doc-1/spec.md");
        assertThat(written).exists();
        assertThat(Files.readAllBytes(written)).isEqualTo(content);
    }

    @Test
    void uploadIfAbsentWritesANewObject() throws IOException {
        localStorageService.uploadIfAbsent("proj/issues/i/d/abc", "v1".getBytes(), "text/markdown");

        assertThat(Files.readString(tempDir.resolve("proj/issues/i/d/abc"))).isEqualTo("v1");
    }

    @Test
    void uploadIfAbsentOfTheSameContentSucceedsWithoutRewriting() throws IOException {
        Path object = tempDir.resolve("proj/issues/i/d/abc");
        localStorageService.uploadIfAbsent("proj/issues/i/d/abc", "v1".getBytes(), "text/markdown");
        Files.setLastModifiedTime(object, java.nio.file.attribute.FileTime.fromMillis(1_000_000L));

        localStorageService.uploadIfAbsent("proj/issues/i/d/abc", "v1".getBytes(), "text/markdown");

        assertThat(Files.getLastModifiedTime(object).toMillis()).isEqualTo(1_000_000L);
        assertThat(Files.readString(object)).isEqualTo("v1");
    }

    @Test
    void uploadIfAbsentRefusesToOverwriteAnExistingObject() throws IOException {
        localStorageService.uploadIfAbsent("proj/issues/i/d/abc", "v1".getBytes(), "text/markdown");

        localStorageService.uploadIfAbsent("proj/issues/i/d/abc", "different".getBytes(), "text/markdown");

        assertThat(Files.readString(tempDir.resolve("proj/issues/i/d/abc"))).isEqualTo("v1");
    }

    @Test
    void deleteRejectsPathEscapingStorageRoot() throws IOException {
        Path outside = tempDir.getParent().resolve("outside-" + System.nanoTime() + ".txt");
        Files.writeString(outside, "keep me");
        try {
            assertThatThrownBy(() -> localStorageService.delete("../" + outside.getFileName()))
                    .isInstanceOf(SecurityException.class);
            assertThat(outside).exists();
        } finally {
            Files.deleteIfExists(outside);
        }
    }

    @Test
    void deleteByPrefixRemovesEveryObjectUnderItAndNothingElse() throws IOException {
        for (String key : new String[] {"p/issues/w/doc-1/a", "p/issues/w/doc-1/b", "p/issues/w/doc-1/nested/c",
                "p/issues/w/doc-10/a", "p/issues/w/doc-2/a", "p/issues/other/doc-1/a"}) {
            localStorageService.upload(key, key.getBytes(), "text/plain");
        }

        localStorageService.deleteByPrefix("p/issues/w/doc-1/");

        assertThat(tempDir.resolve("p/issues/w/doc-1/a")).doesNotExist();
        assertThat(tempDir.resolve("p/issues/w/doc-1/b")).doesNotExist();
        assertThat(tempDir.resolve("p/issues/w/doc-1/nested/c")).doesNotExist();
        assertThat(tempDir.resolve("p/issues/w/doc-10/a")).as("doc-1/ never matches doc-10/").exists();
        assertThat(tempDir.resolve("p/issues/w/doc-2/a")).exists();
        assertThat(tempDir.resolve("p/issues/other/doc-1/a")).exists();
    }

    @Test
    void deleteByPrefixOfNothingIsSuccess() {
        localStorageService.deleteByPrefix("p/issues/none/");
    }

    @Test
    void deleteByPrefixRefusesAPrefixThatCouldMatchMoreThanAFolder() {
        assertThatThrownBy(() -> localStorageService.deleteByPrefix("p/issues/w/doc-1"))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> localStorageService.deleteByPrefix("/"))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> localStorageService.deleteByPrefix(""))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> localStorageService.deleteByPrefix("../"))
                .isInstanceOf(SecurityException.class);
    }

    @Test
    void uploadRejectsPathEscapingStorageRoot() {
        assertThatThrownBy(() -> localStorageService.upload("../evil.txt", "pwned".getBytes(), "text/plain"))
                .isInstanceOf(SecurityException.class);

        assertThat(tempDir.getParent().resolve("evil.txt")).doesNotExist();
    }

    @Test
    void downloadRejectsPathEscapingStorageRoot() throws IOException {
        // A file that genuinely exists just outside the storage root — proves the guard blocks
        // reading it via a crafted gcsPath, not merely that the target happens to be missing.
        Path outsideFile = tempDir.getParent().resolve("outside-" + System.nanoTime() + ".txt");
        Files.write(outsideFile, "secret".getBytes());
        try {
            String traversal = "../" + outsideFile.getFileName();

            assertThatThrownBy(() -> localStorageService.download(traversal))
                    .isInstanceOf(SecurityException.class);
        } finally {
            Files.deleteIfExists(outsideFile);
        }
    }

    @Test
    void deleteSucceedsSilentlyWhenFileDoesNotExist() {
        localStorageService.delete("nonexistent/file.md");
    }

    @Test
    void isHealthyReturnsFalseWhenStoragePathNotWritable() {
        LocalStorageService service = new LocalStorageService(
                "/nonexistent-root/impossible-path/uploads",
                "http://localhost:8080");
        assertThat(service.isHealthy()).isFalse();
    }

    @Test
    void generateFreshSignedUrlPointsAtTheSameLocalFile() {
        assertThat(localStorageService.generateFreshSignedUrl("proj/issues/doc.md", java.time.Duration.ofHours(48)))
                .isEqualTo(localStorageService.generateSignedUrl("proj/issues/doc.md", 15));
    }

    @Test
    void generateSignedUrlContainsLocalFilesPrefix() {
        String url = localStorageService.generateSignedUrl("proj/issues/doc.md", 15);
        assertThat(url).contains("/api/v1/local-files/");
        assertThat(url).startsWith("http://localhost:8080");
    }
    /**
     * Regression: the default {@code local.storage.path} is the RELATIVE {@code ./local-uploads}, whose
     * absolute form keeps a literal "." segment. {@code resolveWithinStorageRoot} compares a *normalized*
     * target against the root, so an un-normalized root made every legitimate path fail the
     * {@code startsWith} check — the default configuration could not store a single file, and every caller
     * (assets, documents, workflow artifacts) got a 500 from a path-traversal guard firing on a path that
     * traverses nothing.
     */
    @Test
    void storesAFileWhenTheConfiguredRootIsRelative(@TempDir Path tmp) throws Exception {
        Path base = tmp.resolve("uploads");
        Files.createDirectories(base);
        // The shape that broke it: a root reached through a "." segment, exactly like "./local-uploads".
        String rootWithDotSegment = tmp + java.io.File.separator + "." + java.io.File.separator + "uploads";
        LocalStorageService service = new LocalStorageService(rootWithDotSegment, "http://localhost:8080");

        service.upload("marketing-assets/proj/item/asset-teaser.png", new byte[] {1, 2, 3}, "image/png");

        assertThat(base.resolve("marketing-assets/proj/item/asset-teaser.png")).exists();
        assertThat(service.download("marketing-assets/proj/item/asset-teaser.png")).containsExactly(1, 2, 3);
    }

    /** The guard still has to bite on a path that genuinely escapes. */
    @Test
    void stillRefusesAPathThatEscapesTheRoot(@TempDir Path tmp) {
        LocalStorageService service =
                new LocalStorageService(tmp.resolve("uploads").toString(), "http://localhost:8080");

        assertThatThrownBy(() -> service.upload("../escaped.txt", new byte[] {1}, "text/plain"))
                .isInstanceOf(SecurityException.class);
        assertThatThrownBy(() -> service.upload("a/../../escaped.txt", new byte[] {1}, "text/plain"))
                .isInstanceOf(SecurityException.class);
    }

}
