package com.conductor.v2.controller;

import com.conductor.exception.GlobalExceptionHandler;
import com.conductor.service.DocumentContentCorruptException;
import com.conductor.service.DocumentContentMissingException;
import com.conductor.service.DocumentEditService;
import com.conductor.service.DocumentService;
import com.conductor.service.DocumentWriteResult;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

import java.time.OffsetDateTime;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * COND-60 deploy compatibility: a client that sends no {@code X-Conductor-Client} header (CLI 0.69 and older) may
 * still overwrite without a base hash, with a deprecation warning; the switch turns that off; and an unreadable
 * document is a plain 503.
 */
class WorkItemDocumentsLegacyClientTest {

    private static final String URL = "/projects/p/work-items/w/documents/spec.md";
    private static final String BODY = "{\"content\":\"x\",\"contentType\":\"text/markdown\"}";

    private final DocumentService documentService = Mockito.mock(DocumentService.class);

    private MockMvc mvc(boolean requireForLegacy) {
        return MockMvcBuilders.standaloneSetup(new WorkItemDocumentsController(documentService,
                        Mockito.mock(DocumentEditService.class), requireForLegacy))
                .setControllerAdvice(new GlobalExceptionHandler()).build();
    }

    private void serviceAnswers(boolean legacyOverwrite) {
        DocumentWriteResult plain = new DocumentWriteResult("d1", "h", OffsetDateTime.now(), false,
                "text/markdown", OffsetDateTime.now());
        when(documentService.upsertDocumentByFilename(anyString(), anyString(), anyString(), any(), any(), any(),
                any(), Mockito.anyBoolean(), any(), any())).thenReturn(legacyOverwrite ? plain.asLegacyOverwrite() : plain);
    }

    @Test
    void aRequestWithoutTheClientHeaderIsAllowedToOverwriteAndGetsADeprecationWarning() throws Exception {
        serviceAnswers(true);

        mvc(false).perform(put(URL).contentType(MediaType.APPLICATION_JSON).content(BODY)
                        .header("User-Agent", "conductor-daemon/0.69.0"))
                .andExpect(status().isOk())
                .andExpect(header().string("Deprecation", "true"))
                .andExpect(header().string("Warning",
                        "299 - \"Update the Conductor CLI: overwrites without baseContentHash will be refused\""));

        verify(documentService).upsertDocumentByFilename(eq("p"), eq("w"), eq("spec.md"), eq("x"),
                eq("text/markdown"), eq(null), eq(null), eq(true), eq(null), eq(null));
    }

    @Test
    void aRequestWithTheClientHeaderIsHeldToTheBaseHash() throws Exception {
        serviceAnswers(false);

        mvc(false).perform(put(URL).contentType(MediaType.APPLICATION_JSON).content(BODY)
                        .header("X-Conductor-Client", "cli/0.71.0"))
                .andExpect(status().isOk())
                .andExpect(header().doesNotExist("Deprecation"))
                .andExpect(header().doesNotExist("Warning"));

        verify(documentService).upsertDocumentByFilename(eq("p"), eq("w"), eq("spec.md"), eq("x"),
                eq("text/markdown"), eq(null), eq(null), eq(false), eq(null), eq(null));
    }

    @Test
    void theWebAppsClientHeaderIsHeldToTheBaseHashToo() throws Exception {
        serviceAnswers(false);

        mvc(false).perform(put(URL).contentType(MediaType.APPLICATION_JSON).content(BODY)
                .header("X-Conductor-Client", "web")).andExpect(status().isOk());

        verify(documentService).upsertDocumentByFilename(eq("p"), eq("w"), eq("spec.md"), eq("x"),
                eq("text/markdown"), eq(null), eq(null), eq(false), eq(null), eq(null));
    }

    @Test
    void withTheEnforcementSwitchOnARequestWithoutTheHeaderIsStrictToo() throws Exception {
        serviceAnswers(false);

        mvc(true).perform(put(URL).contentType(MediaType.APPLICATION_JSON).content(BODY))
                .andExpect(status().isOk());

        verify(documentService).upsertDocumentByFilename(eq("p"), eq("w"), eq("spec.md"), eq("x"),
                eq("text/markdown"), eq(null), eq(null), eq(false), eq(null), eq(null));
    }

    @Test
    void aMissingStoredObjectIsAPlain503() throws Exception {
        when(documentService.getDocument("p", "w", "d1"))
                .thenThrow(new DocumentContentMissingException("d1", "p/issues/w/d1/abc", null));

        mvc(false).perform(get("/projects/p/work-items/w/documents/d1"))
                .andExpect(status().isServiceUnavailable())
                .andExpect(jsonPath("$.detail").value("This document's content is temporarily unavailable"));
    }

    @Test
    void aCorruptStoredObjectIsAPlain503WithoutPathOrHash() throws Exception {
        when(documentService.getDocument("p", "w", "d1"))
                .thenThrow(new DocumentContentCorruptException("d1", "p/issues/w/d1/abc"));

        mvc(false).perform(get("/projects/p/work-items/w/documents/d1"))
                .andExpect(status().isServiceUnavailable())
                .andExpect(jsonPath("$.detail").value("This document's content is temporarily unavailable"))
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.content()
                        .string(org.hamcrest.Matchers.not(org.hamcrest.Matchers.containsString("abc"))));
    }
}
