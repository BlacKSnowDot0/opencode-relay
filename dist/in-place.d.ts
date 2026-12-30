import type { SessionInfo, SessionTransferData } from "@opencode/client";
import type { Backups } from "./backup";
import type { OpenCodeAdapter } from "./opencode-adapter";
/** Pauses between attempts at a request that may have failed in transit. */
export declare const RETRY_DELAYS: readonly number[];
export interface SaveResult {
    session: SessionInfo;
    /** Every session that was written again: the edited one, then its subagent sessions. Empty when only the title changed. */
    sessionIDs: string[];
    notes: string[];
}
export declare class InPlaceEditor {
    private readonly adapter;
    private readonly backups;
    private readonly delays;
    private readonly client;
    constructor(adapter: OpenCodeAdapter, backups: Backups, delays?: readonly number[]);
    /** Refuse a session that cannot be saved in place, before anyone spends time editing it. */
    check(original: SessionTransferData, signal?: AbortSignal): Promise<void>;
    private ready;
    /** Save `edited` over the session that `original` was exported from. `onReplace` runs once it can no longer be cancelled. */
    save(input: {
        original: SessionTransferData;
        edited: SessionTransferData;
        signal?: AbortSignal;
        onReplace?: (sessionIDs: string[]) => void;
    }): Promise<SaveResult>;
    /** Bring back what an interrupted save removed. Sessions that exist are left as they are. */
    recover(id: string, signal?: AbortSignal): Promise<SaveResult & {
        restored: number;
    }>;
    private children;
    /** IDs of every session below this one, parents first. */
    private family;
    private descendants;
    private projects;
    /** Refuse when removal would lose something, and collect what must be put back by hand. */
    private inspect;
    /** Whether the session has content that its export leaves out. */
    private unsettled;
    private rehearse;
    /** Last look before removal, with the edited session checked last. */
    private unchanged;
    /** Repeat a request that may not have reached the server until its effect can be seen. */
    private until;
    private read;
    private exists;
    private remove;
    /** Import a session under its own ID and confirm what the server stored. */
    private place;
    /** Put back what an import leaves out. Safe to repeat. */
    private settle;
    /** Undo a failed save. Returns true when the edit turned out to be in use and was kept. */
    private rollBack;
}
