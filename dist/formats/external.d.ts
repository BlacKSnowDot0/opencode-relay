import { ImportError } from "../errors";
import type { Document } from "../types";
export declare class ConversationChoice extends ImportError {
    readonly titles: string[];
    constructor(titles: string[]);
}
export declare function external(value: unknown, choice?: number): Document | undefined;
