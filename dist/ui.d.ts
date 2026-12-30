import type { Plugin } from "@opencode/plugin/tui";
import { Backups } from "./backup";
type Context = Plugin.Context;
export declare function setup(context: Context, backups?: Backups): () => void;
export {};
