import type { SessionMessageInfo, TokenUsageInfo } from "@opencode/client";
import type { Destination, Document, PreparedImport } from "./types";
export declare const META = "opencode-import";
export declare const ID_CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
export declare function ascendingID(prefix: string): string;
export declare const zeroUsage: () => TokenUsageInfo;
export declare function canonical(value: unknown): string;
export declare function fingerprint(value: unknown): string;
type ToolPart = Extract<Extract<SessionMessageInfo, {
    type: "assistant";
}>["content"][number], {
    type: "tool";
}>;
export declare function hostedText(part: ToolPart, label?: string): {
    type: "text";
    text: string;
};
export declare function prepareImport(document: Document, destination: Destination, options?: {
    title?: string;
    fallbackTitle?: string;
    now?: number;
}): PreparedImport;
export {};
