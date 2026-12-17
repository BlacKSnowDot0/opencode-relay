import type { Document } from "../types";
export declare class ConversationChoice extends Error {
    readonly titles: string[];
    constructor(titles: string[]);
}
export declare function external(value: unknown, choice?: number): Document | undefined;
