import type { Plugin } from "@opencode/plugin/tui";
export declare function openImportedSession(context: Plugin.Context, sessionID: string, signal: AbortSignal, current: () => boolean, related?: string[]): Promise<void>;
export declare function followReplacement(context: Plugin.Context, sessionID: string): {
    settled(limit?: number, quiet?: number): Promise<void>;
    restoreTab(): void;
    stop(): void;
};
