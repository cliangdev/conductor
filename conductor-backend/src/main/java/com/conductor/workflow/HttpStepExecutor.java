package com.conductor.workflow;

import com.conductor.integration.GuardedHttp;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.*;
import org.springframework.stereotype.Component;

import java.io.IOException;
import java.net.URI;
import java.time.Duration;
import java.util.*;

@Component
public class HttpStepExecutor implements WorkflowExecutionBackend {

    private static final Logger log = LoggerFactory.getLogger(HttpStepExecutor.class);
    private static final int DEFAULT_TIMEOUT_SECONDS = 30;
    private static final int MAX_TIMEOUT_SECONDS = 120;
    private static final int MAX_LOG_BYTES = 50_000;
    private static final int MAX_RESPONSE_BYTES = 1_000_000;

    private final WorkflowInterpolator interpolator;
    private final ObjectMapper objectMapper;
    private final GuardedHttp guardedHttp;

    public HttpStepExecutor(WorkflowInterpolator interpolator, ObjectMapper objectMapper, GuardedHttp guardedHttp) {
        this.interpolator = interpolator;
        this.objectMapper = objectMapper;
        this.guardedHttp = guardedHttp;
    }

    @Override
    public String getStepType() { return "http"; }

    @Override
    public StepResult execute(StepExecutionContext context) {
        Map<String, Object> stepDef = context.getStepDefinition();
        RuntimeContext ctx = context.getRuntimeContext();

        String method = interpolate((String) stepDef.getOrDefault("method", "GET"), ctx);
        String url = interpolate((String) stepDef.get("url"), ctx);
        String body = interpolate((String) stepDef.get("body"), ctx);
        int timeoutSeconds = getTimeout(stepDef);

        if (url == null || url.isBlank()) {
            return StepResult.failed("", "Step 'url' is required");
        }

        HttpHeaders headers = new HttpHeaders();
        Object headersObj = stepDef.get("headers");
        if (headersObj instanceof Map) {
            @SuppressWarnings("unchecked")
            Map<String, Object> headerMap = (Map<String, Object>) headersObj;
            for (Map.Entry<String, Object> entry : headerMap.entrySet()) {
                headers.set(entry.getKey(), interpolate(entry.getValue().toString(), ctx));
            }
        }

        // The url comes from workflow YAML, i.e. from a workspace member: it must be https, public, and is
        // connected to without redirects (see GuardedHttp). Without this the step could read the cloud
        // metadata server or any internal service and print the answer into the step log.
        try {
            guardedHttp.validate(url);
        } catch (IllegalArgumentException e) {
            String msg = "Step 'url' is not allowed: " + e.getMessage();
            return StepResult.failed("→ " + method + " " + url + "\n✗ " + msg, msg);
        }

        StringBuilder logBuilder = new StringBuilder();
        logBuilder.append("→ ").append(method).append(" ").append(url).append("\n");

        Map<String, String> headerMap = new LinkedHashMap<>();
        headers.forEach((name, values) -> headerMap.put(name, String.join(", ", values)));

        try (GuardedHttp.Client client = guardedHttp.client(Duration.ofSeconds(timeoutSeconds))) {
            GuardedHttp.Client.BoundedResponse response = client.send(
                    method.toUpperCase(), URI.create(url.trim()), headerMap, body, MAX_RESPONSE_BYTES);

            int statusCode = response.status();
            String responseBody = response.body();
            logBuilder.append("← ").append(statusCode).append("\n");
            if (responseBody != null) {
                String truncated = responseBody.length() > MAX_LOG_BYTES
                        ? responseBody.substring(0, MAX_LOG_BYTES) + "\n[truncated]"
                        : responseBody;
                logBuilder.append(truncated);
            }
            if (response.truncated()) {
                logBuilder.append("\n[truncated: the response was longer than ").append(MAX_RESPONSE_BYTES)
                        .append(" bytes and was not read past that]");
            }

            if (statusCode >= 300 && statusCode < 400) {
                return StepResult.failed(logBuilder.toString(),
                        "The server answered with a redirect (HTTP " + statusCode
                                + "), which http steps do not follow. Use the final URL.");
            }
            if (statusCode >= 400) {
                return StepResult.failed(logBuilder.toString(),
                        "HTTP request failed with status " + statusCode);
            }

            Map<String, String> outputs = extractOutputs(stepDef, responseBody);
            return StepResult.success(logBuilder.toString(), outputs);

        } catch (IOException e) {
            String msg = e.getMessage() != null && e.getMessage().contains("timed out")
                    ? "Step timed out after " + timeoutSeconds + "s"
                    : "Network error: " + e.getMessage();
            logBuilder.append("✗ ").append(msg);
            return StepResult.failed(logBuilder.toString(), msg);
        } catch (Exception e) {
            String msg = "Request failed: " + e.getMessage();
            logBuilder.append("✗ ").append(msg);
            return StepResult.failed(logBuilder.toString(), msg);
        }
    }

    private String interpolate(String template, RuntimeContext ctx) {
        if (template == null) return null;
        return interpolator.interpolate(template, ctx);
    }

    private int getTimeout(Map<String, Object> stepDef) {
        Object timeoutVal = stepDef.get("timeout");
        if (timeoutVal instanceof Integer) {
            return Math.min((Integer) timeoutVal, MAX_TIMEOUT_SECONDS);
        }
        return DEFAULT_TIMEOUT_SECONDS;
    }

    private Map<String, String> extractOutputs(Map<String, Object> stepDef, String responseBody) {
        Map<String, String> outputs = new HashMap<>();
        Object outputsObj = stepDef.get("outputs");
        if (!(outputsObj instanceof Map) || responseBody == null) return outputs;

        JsonNode bodyNode;
        try {
            bodyNode = objectMapper.readTree(responseBody);
        } catch (Exception e) {
            return outputs;
        }

        @SuppressWarnings("unchecked")
        Map<String, String> outputDefs = (Map<String, String>) outputsObj;
        for (Map.Entry<String, String> entry : outputDefs.entrySet()) {
            String outputName = entry.getKey();
            String path = entry.getValue();
            String value = extractJsonPath(bodyNode, path);
            if (value != null) outputs.put(outputName, value);
        }
        return outputs;
    }

    /** Simple dot-notation JSONPath extraction (body.field.subfield) */
    private String extractJsonPath(JsonNode root, String path) {
        if (path == null) return null;
        String cleanPath = path.startsWith("body.") ? path.substring(5) : path;
        String[] parts = cleanPath.split("\\.");
        JsonNode current = root;
        for (String part : parts) {
            if (current == null || current.isNull()) return null;
            current = current.get(part);
        }
        if (current == null || current.isNull()) return null;
        return current.isTextual() ? current.asText() : current.toString();
    }
}
