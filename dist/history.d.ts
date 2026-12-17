import type { ImportSource, PendingImport, RecentImport } from "./types";
export declare const HISTORY_LIMIT = 50;
export interface RecentStore {
    list(): RecentImport[];
    put(value: RecentImport): Promise<void>;
    remove(operationID: string): Promise<void>;
}
export declare function toRecent(pending: PendingImport, now?: number): RecentImport;
export declare function recentImports(entries: Record<string, RecentImport>): RecentImport[];
export declare function prune(entries: Record<string, RecentImport>): Record<string, RecentImport>;
export declare function describeSource(source: ImportSource | undefined): string;
export declare function timeAgo(then: number, now?: number): string;
