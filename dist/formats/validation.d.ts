import Ajv2020 from "ajv/dist/2020.js";
import type { ErrorObject } from "ajv";
import type { Issue } from "../types";
export declare function validator(): Ajv2020;
export declare function issues(errors: ErrorObject[] | null | undefined, root?: string): Issue[];
