/** Audit application answers independently of storage layout. */
import { type Domain, type Scalar } from "@fjell/schema";
type Row = Scalar[];
export type Answers = Record<string, Row[]>;
export declare class ContractError extends Error {
    readonly code: "CONTRACT" | "ANSWER" | "OVERFLOW";
    constructor(code: "CONTRACT" | "ANSWER" | "OVERFLOW");
}
/** Includes tombstones. Select the intended historical universe before auditing. */
export declare function facts(d: Domain, raw: unknown, input: unknown): Answers;
/** Compare independent API or SQL results as multisets. No record contents in reports. */
export declare function verify(d: Domain, input: unknown, answers: unknown): {
    ok: boolean;
    checks: {
        name: string;
        ok: boolean;
        missing: number;
        unexpected: number;
    }[];
};
export declare function audit(d: Domain, raw: unknown, input: unknown): {
    ok: boolean;
    checks: {
        name: string;
        ok: boolean;
        missing: number;
        unexpected: number;
    }[];
};
/** Separate, lossless snapshot comparison. Any full record change counts. */
export declare function compare(d: Domain, before: unknown, after: unknown): {
    ok: boolean;
    added: number;
    removed: number;
    changed: number;
    unchanged: number;
};
export {};
