import type { SessionTransferData } from "@opencode/client";
export interface SessionExtras {
    instructions?: Array<{
        key: string;
        value: unknown;
    }>;
    bell?: unknown;
    deviceBells?: Array<{
        deviceID: string;
        bell: unknown;
    }>;
}
export interface BackupInput {
    /** The original root session first, then its descendants, parents first. */
    sessions: SessionTransferData[];
    serverID: string;
    serverLabel?: string;
    extras?: Record<string, SessionExtras>;
}
export interface BackupInfo {
    id: string;
    path: string;
    sessionID: string;
    title: string;
    serverID: string;
    serverLabel?: string;
    created: number;
    done: boolean;
}
export declare function backupDirectory(env?: Record<string, string | undefined>, home?: string): string;
export declare class Backups {
    readonly directory: string;
    constructor(directory?: string);
    private path;
    write(input: BackupInput): Promise<{
        id: string;
        path: string;
    }>;
    read(id: string): Promise<BackupInfo & {
        sessions: SessionTransferData[];
        extras: Record<string, SessionExtras>;
    }>;
    private syncDirectory;
    private names;
    /** Newest first. Unreadable files are left out, and left in place. */
    list(): Promise<BackupInfo[]>;
    unfinished(): Promise<BackupInfo[]>;
    private load;
    done(id: string): Promise<void>;
    /** Drop a backup whose operation stopped before it changed anything. */
    discard(id: string): Promise<void>;
    private prune;
}
