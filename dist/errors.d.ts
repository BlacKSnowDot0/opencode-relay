import type { Issue } from "./types";
export declare class ImportError extends Error {
    readonly issues: Issue[];
    readonly exitCode: number;
    constructor(issues: Issue[], exitCode?: number);
}
export declare function fail(code: string, message: string, path?: string, exitCode?: number): never;
export declare function errorMessage(error: unknown): string;
export declare function isRecord(value: unknown): value is Record<string, unknown>;
export declare function errorTag(error: unknown): string | undefined;
