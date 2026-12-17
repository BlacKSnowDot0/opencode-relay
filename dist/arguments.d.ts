export declare function tokenize(input: string): string[];
export type CommandInput = {
    kind: "pick" | "paste" | "recover" | "history";
    title?: string;
} | {
    kind: "file" | "session";
    value: string;
    title?: string;
};
export declare function parseArguments(input?: string): CommandInput;
