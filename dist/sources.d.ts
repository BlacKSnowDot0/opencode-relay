export declare const DEFAULT_MAX_BYTES: number;
export declare function resolveSourcePath(input: string, cwd?: string, home?: string): string;
export declare function checkSize(text: string, maxBytes?: number): void;
export declare function readSource(input: string, options?: {
    maxBytes?: number;
    signal?: AbortSignal;
    cwd?: string;
}): Promise<{
    text: string;
    path: string;
}>;
