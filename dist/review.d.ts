import type { SessionMessageInfo, SessionTransferData } from "@opencode/client";
import type { Document } from "./types";
export type Addition = {
    at: number;
    role: "user" | "assistant" | "system";
    content: string;
};
export type Row = {
    role: Addition["role"] | "synthetic" | "tool";
    content: string;
    tool?: string;
    timestamp?: string;
    continues?: boolean;
};
export type Change = Record<string, string | null>;
type Part = Extract<SessionMessageInfo, {
    type: "assistant";
}>["content"][number];
export type Target = {
    index: number;
    part?: Part;
    item?: object;
};
export declare const marked: (text: string) => string;
export declare function nativeRows(data: SessionTransferData): {
    rows: Row[];
    targets: Target[];
    setters: ((text: string) => void)[];
    firstEdit: () => number;
};
export declare function checkEdits(rows: Row[], changes: Change, additions: Addition[], native: boolean): Map<number, Addition[]>;
export declare function insertionIndexes(data: SessionTransferData, targets: Target[], pending: Map<number, Addition[]>): Map<number, Addition[]>;
export declare function disableSummaries(data: SessionTransferData, first: number): boolean;
export declare function review(document: Document): {
    format: Document["format"];
    title?: string;
    messages: Row[];
    notice: string;
};
export declare function inserted(data: SessionTransferData, index: number, entry: Addition, id?: string): SessionMessageInfo;
export declare function editedCopy(document: Document, changes: Change, additions?: Addition[]): Document;
export {};
