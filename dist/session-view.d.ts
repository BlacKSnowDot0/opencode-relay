import type { Plugin } from "@opencode/plugin/tui";
export declare function openImportedSession(context: Plugin.Context, sessionID: string, signal: AbortSignal, current: () => boolean): Promise<void>;
