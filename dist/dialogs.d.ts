import type { Dialog } from "@opencode/plugin/tui/context";
export declare class OwnedDialogs {
    private readonly dialog;
    private readonly current;
    private active?;
    constructor(dialog: Dialog, current: () => boolean);
    run<T>(show: () => Promise<T>, signal: AbortSignal): Promise<T | undefined>;
    close(): void;
}
