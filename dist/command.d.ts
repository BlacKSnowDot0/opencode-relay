import type { SessionInfo } from "@opencode/client";
import type { Destination, Document, ImportSource, PendingImport, PreparedImport } from "./types";
import { OpenCodeAdapter } from "./opencode-adapter";
export interface PendingStore {
    list(): PendingImport[];
    put(value: PendingImport): Promise<void>;
    remove(operationID: string): Promise<void>;
}
export declare function clearPending(store: PendingStore, operationID: string): Promise<string | undefined>;
export declare function importDocument(input: {
    document: Document;
    destination: Destination;
    adapter: OpenCodeAdapter;
    store: PendingStore;
    title?: string;
    fallbackTitle?: string;
    source?: ImportSource;
    signal?: AbortSignal;
    maxBytes?: number;
}): Promise<{
    session: SessionInfo;
    prepared: PreparedImport;
}>;
