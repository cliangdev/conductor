package com.conductor.exception;

/**
 * 422 for a document edit that cannot be applied. {@code editIndex} is the 1-based position of the failing edit
 * (the "2" of "edit 2 of 3"); {@code matchCount} is set when the failure is "matches more than once". Neither
 * the message nor the properties ever contain document text or the caller's old or new text.
 */
public class DocumentEditRefusedException extends UnprocessableEntityException {

    private final Integer editIndex;
    private final Integer matchCount;

    public DocumentEditRefusedException(String message, Integer editIndex, Integer matchCount) {
        super(message);
        this.editIndex = editIndex;
        this.matchCount = matchCount;
    }

    public Integer editIndex() {
        return editIndex;
    }

    public Integer matchCount() {
        return matchCount;
    }
}
