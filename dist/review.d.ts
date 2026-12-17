import type { Document } from "./types";
export type Addition = {
    at: number;
    role: "user" | "assistant" | "system";
    content: string;
};
type Row = {
    role: Addition["role"] | "synthetic" | "tool";
    content: string;
    tool?: string;
    timestamp?: string;
    continues?: boolean;
};
type Change = Record<string, string | null>;
export declare function review(document: Document): {
    format: Document["format"];
    title?: string;
    messages: Row[];
    notice: string;
};
export declare function editedCopy(document: Document, changes: Change, additions?: Addition[]): Document;
export {};
