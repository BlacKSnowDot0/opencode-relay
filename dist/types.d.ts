import type { LocationPublicRef, ModelRef, SessionTransferData } from "@opencode/client";
export interface Transcript {
    $schema?: string;
    format: "opencode-transcript";
    version: 1;
    title?: string;
    messages: Array<{
        role: "user" | "assistant";
        content: string;
        timestamp?: string;
    }>;
}
export interface Issue {
    code: string;
    path: string;
    message: string;
}
export type Document = {
    format: "transcript" | "markdown" | "claude-code" | "codex" | "chatgpt" | "omp";
    data: Transcript;
    editedFrom?: string;
} | {
    format: "native";
    data: SessionTransferData;
};
export interface Destination {
    location: LocationPublicRef;
    projectID: string;
    agent: string;
    model: ModelRef;
}
export type ImportSource = {
    kind: "file";
    path: string;
} | {
    kind: "session";
    sessionID: string;
} | {
    kind: "paste";
};
export interface PendingImport {
    operationID: string;
    sessionID: string;
    fingerprint: string;
    historyFingerprint: string;
    destination: string;
    title: string;
    count: number;
    created: number;
    serverID?: string;
    serverLabel?: string;
    phase?: "prepared" | "sending";
    format?: Document["format"];
    source?: ImportSource;
}
export interface RecentImport {
    operationID: string;
    sessionID: string;
    title: string;
    format?: Document["format"];
    source?: ImportSource;
    count: number;
    destination: string;
    importedAt: number;
    serverID?: string;
    serverLabel?: string;
}
export interface PreparedImport {
    data: SessionTransferData;
    pending: PendingImport;
    notes: string[];
}
