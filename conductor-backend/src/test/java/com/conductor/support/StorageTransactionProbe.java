package com.conductor.support;

import com.conductor.service.CommentService;
import com.conductor.service.DocumentContentReader;
import com.conductor.service.DocumentService;
import com.conductor.service.StorageService;
import org.springframework.aop.framework.AopProxyUtils;
import org.springframework.context.ApplicationContext;
import org.springframework.test.util.AopTestUtils;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Proxy;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Set;

/**
 * Wraps the storage the document and comment services use, for the length of a test, so every upload and
 * download records whether a database transaction was active on its thread. COND-135: a save, edit, create or
 * suggestion accept may not do storage I/O while a pooled connection (and a row lock) is held. The wrapper is put
 * in by field, not by a new bean, so the Spring context is shared with the other E2E tests; {@link #close()}
 * puts the real storage back.
 */
public final class StorageTransactionProbe implements AutoCloseable {

    private static final Set<String> CHECKED = Set.of("upload", "uploadIfAbsent", "download");

    private final List<String> inTransaction = Collections.synchronizedList(new ArrayList<>());
    private final List<String> calls = Collections.synchronizedList(new ArrayList<>());
    private final DocumentService documentService;
    private final CommentService commentService;
    private final DocumentContentReader beanReader;
    private final DocumentContentReader commentReader;
    private final StorageService real;

    private StorageTransactionProbe(ApplicationContext context) {
        documentService = AopTestUtils.getUltimateTargetObject(context.getBean(DocumentService.class));
        commentService = AopTestUtils.getUltimateTargetObject(context.getBean(CommentService.class));
        beanReader = context.getBean(DocumentContentReader.class);
        commentReader = (DocumentContentReader) ReflectionTestUtils.getField(commentService, "documentContentReader");
        real = (StorageService) ReflectionTestUtils.getField(documentService, "gcpStorageService");
        StorageService wrapped = (StorageService) Proxy.newProxyInstance(StorageService.class.getClassLoader(),
                new Class<?>[] {StorageService.class}, (proxy, method, args) -> {
                    if (CHECKED.contains(method.getName())) {
                        String call = method.getName() + " " + (args == null ? "" : args[0]);
                        calls.add(call);
                        if (TransactionSynchronizationManager.isActualTransactionActive()) {
                            inTransaction.add(call);
                        }
                    }
                    try {
                        return method.invoke(real, args);
                    } catch (InvocationTargetException e) {
                        throw e.getCause();
                    }
                });
        ReflectionTestUtils.setField(documentService, "gcpStorageService", wrapped);
        ReflectionTestUtils.setField(beanReader, "storageService", wrapped);
        ReflectionTestUtils.setField(commentReader, "storageService", wrapped);
    }

    public static StorageTransactionProbe install(ApplicationContext context) {
        return new StorageTransactionProbe(context);
    }

    /** Storage calls made while a transaction was open. */
    public List<String> callsInsideATransaction() {
        return List.copyOf(inTransaction);
    }

    /** Every upload and download seen. */
    public List<String> calls() {
        return List.copyOf(calls);
    }

    @Override
    public void close() {
        ReflectionTestUtils.setField(documentService, "gcpStorageService", real);
        ReflectionTestUtils.setField(beanReader, "storageService", real);
        ReflectionTestUtils.setField(commentReader, "storageService", real);
    }
}
