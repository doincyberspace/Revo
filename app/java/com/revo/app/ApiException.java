package com.revo.app;

/** Request failure: HTTP status (0 = network error) plus a human-readable message. */
class ApiException extends Exception {
    final int status;

    ApiException(int status, String message) {
        super(message);
        this.status = status;
    }
}
