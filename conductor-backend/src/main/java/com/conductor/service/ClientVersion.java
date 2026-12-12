package com.conductor.service;

import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Reads the {@code X-Conductor-Client} header: {@code cli/<major.minor.patch>} for the CLI, {@code web} for the web app. */
public final class ClientVersion {

    private static final Pattern CLI = Pattern.compile("^cli/(\\d+)\\.(\\d+)\\.(\\d+)");

    private ClientVersion() {
    }

    /** True for a {@code cli/} client whose version is at least {@code major.minor.patch}; false for anything else. */
    public static boolean isCliAtLeast(String header, int major, int minor, int patch) {
        if (header == null) {
            return false;
        }
        Matcher m = CLI.matcher(header.trim());
        if (!m.find()) {
            return false;
        }
        long have = Long.parseLong(m.group(1)) * 1_000_000L * 1_000_000L
                + Long.parseLong(m.group(2)) * 1_000_000L + Long.parseLong(m.group(3));
        long want = major * 1_000_000L * 1_000_000L + minor * 1_000_000L + patch;
        return have >= want;
    }

    /** True for the web app ({@code X-Conductor-Client: web}). */
    public static boolean isWeb(String header) {
        return header != null && header.trim().equals("web");
    }
}
