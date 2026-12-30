import type { SessionTransferData } from "@opencode/client";
import { type Addition, type Change } from "./review";
export interface Replacement {
    data: SessionTransferData;
    notes: string[];
}
export declare function replaceHistory(original: SessionTransferData, changes?: Change, additions?: Addition[], title?: string): Replacement;
