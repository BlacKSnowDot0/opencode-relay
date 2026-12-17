import type { TokenUsageInfo } from "@opencode/client";
import type { Destination, Document, PreparedImport } from "./types";
export declare const META = "opencode-import";
export declare function ascendingID(prefix: string): string;
export declare const zeroUsage: () => TokenUsageInfo;
export declare function canonical(value: unknown): string;
export declare function fingerprint(value: unknown): string;
export declare function prepareImport(document: Document, destination: Destination, options?: {
    title?: string;
    fallbackTitle?: string;
    now?: number;
}): PreparedImport;
