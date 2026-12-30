import type { AgentInfo, LocationPublicRef, ModelInfo, ModelRef, OpenCodeClient, SessionInfo } from "@opencode/client";
import type { Destination, PendingImport, PreparedImport } from "./types";
export interface RegistryTiming {
    /** Pause between registry reads while a location is still activating. */
    readonly intervalMs: number;
    /** Unchanged reads that count as settled, for a cold location or a server that lists no plugins. */
    readonly quietMs: number;
    /** Upper bound on waiting; the last snapshot is then used as-is. */
    readonly limitMs: number;
}
export declare const REGISTRY_TIMING: RegistryTiming;
export interface Registry {
    directory: string;
    projectID: string;
    agents: AgentInfo[];
    models: ModelInfo[];
    fallback: ModelRef | undefined;
    plugins: number;
}
export declare class OpenCodeAdapter {
    readonly client: OpenCodeClient;
    readonly timing: RegistryTiming;
    serverLabel?: string;
    constructor(client: OpenCodeClient, timing?: RegistryTiming);
    checkVersion(signal?: AbortSignal): Promise<import("@opencode/client").ServerInfo>;
    private registry;
    destination(location: LocationPublicRef, selection: {
        agent?: string;
        model?: ModelRef;
        inferred?: boolean;
    }, signal?: AbortSignal): Promise<Destination>;
    static select(registry: Registry, selection: {
        agent?: string;
        model?: ModelRef;
        inferred?: boolean;
    }): Destination;
    export(sessionID: string, signal?: AbortSignal): Promise<import("@opencode/client").SessionTransferData>;
    find(pending: PendingImport, signal?: AbortSignal): Promise<SessionInfo | undefined>;
    reconcile(pending: PendingImport, signal?: AbortSignal): Promise<SessionInfo | undefined>;
    commit(prepared: PreparedImport, signal?: AbortSignal): Promise<SessionInfo>;
}
