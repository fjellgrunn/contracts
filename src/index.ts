/** Audit application answers independently of storage layout. */
import {
  identity,
  parent,
  snapshot,
  type Domain,
  type Snapshot,
  type Scalar,
} from "@fjell/schema";
type Row = Scalar[];
export type Answers = Record<string, Row[]>;
type Path = { steps: string[]; terminal: string };
type Check = {
  name: string;
  from: string;
  op: "rows" | "sum" | "count";
  columns: Path[];
  value?: Path;
  expected: Row[];
};
export class ContractError extends Error {
  constructor(readonly code: "CONTRACT" | "ANSWER" | "OVERFLOW") {
    super(code);
    this.name = "ContractError";
  }
}
function requireRule(
  ok: unknown,
  code: ContractError["code"] = "CONTRACT",
): asserts ok {
  if (!ok) throw new ContractError(code);
}
type Obj = Record<string, unknown>;
function object(x: unknown): x is Obj {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}
function exact(x: unknown, names: string[]): x is Obj {
  return (
    object(x) &&
    Object.keys(x).length === names.length &&
    names.every((k) => Object.hasOwn(x, k))
  );
}
function validRowList(x: unknown, width: number): x is Row[] {
  return (
    Array.isArray(x) &&
    Array.from(x).every(
      (r) =>
        Array.isArray(r) &&
        r.length === width &&
        Array.from(r).every(
          (v) =>
            v === null ||
            typeof v === "boolean" ||
            Number.isSafeInteger(v) ||
            (typeof v === "string" && !/[\u0000\ud800-\udfff]/u.test(v)),
        ),
    )
  );
}
function path(d: Domain, from: string, raw: unknown, amount = false): Path {
  requireRule(typeof raw === "string");
  const steps = raw.split("."),
    terminal = steps.pop()!;
  requireRule(steps.length <= 8);
  let k = from;
  for (const step of steps) {
    const s = d.items[k]!;
    const dst: string | undefined =
      step === "^"
        ? s.parents[0]
        : step.startsWith("@") && Object.hasOwn(s.refs, step.slice(1))
          ? s.refs[step.slice(1)]
          : undefined;
    requireRule(dst);
    k = dst;
  }
  const fields = d.items[k]!.fields;
  const f = Object.hasOwn(fields, terminal) ? fields[terminal] : undefined;
  requireRule(
    amount
      ? f && f.type === "integer" && !f.nullable
      : f ||
          terminal === "$pk" ||
          terminal === "$id" ||
          terminal === "$deleted",
  );
  return { steps, terminal };
}
function compile(d: Domain, input: unknown): Check[] {
  requireRule(
    exact(input, ["format", "domain", "version", "checks"]) &&
      input.format === "fjell.contract/1" &&
      input.domain === d.name &&
      input.version === d.version &&
      Array.isArray(input.checks) &&
      input.checks.length > 0 &&
      input.checks.length <= 128,
  );
  const used = new Set<string>();
  return Array.from(input.checks, (v) => {
    requireRule(
      object(v) &&
        exact(v, [
          "name",
          "op",
          "from",
          "columns",
          "expected",
          ...(v.op === "sum" ? ["value"] : []),
        ]),
    );
    const { name, from, op, columns, expected } = v;
    requireRule(
      typeof name === "string" &&
        /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(name) &&
        !used.has(name) &&
        typeof from === "string" &&
        Object.hasOwn(d.items, from),
    );
    used.add(name);
    requireRule(
      (op === "rows" || op === "sum" || op === "count") &&
        Array.isArray(columns) &&
        columns.length <= 32 &&
        (op !== "rows" || columns.length > 0) &&
        new Set(columns).size === columns.length,
    );
    requireRule(validRowList(expected, columns.length + Number(op !== "rows")));
    if (op !== "rows")
      requireRule(
        expected.every(
          (r) =>
            Number.isSafeInteger(r.at(-1)) &&
            (op !== "count" || Number(r.at(-1)) >= 0),
        ),
      );
    return {
      name,
      from,
      op,
      columns: Array.from(columns, (p) => path(d, from, p)),
      expected,
      ...(op === "sum" ? { value: path(d, from, v.value, true) } : {}),
    };
  });
}
function lookup(
  record: Snapshot,
  path: Path,
  index: Map<string, Snapshot>,
): Scalar {
  let row = record;
  for (const s of path.steps) {
    const k = s === "^" ? parent(row.key)! : row.refs![s.slice(1)]!.key;
    row = index.get(identity(k))!;
  }
  switch (path.terminal) {
    case "$id":
      return identity(row.key);
    case "$pk":
      return row.key.pk;
    case "$deleted":
      return row.events.deleted.at !== null;
    default:
      return row[path.terminal] as Scalar;
  }
}
function compareBytes(x: Uint8Array, y: Uint8Array) {
  for (let i = 0; i < Math.min(x.length, y.length); i++)
    if (x[i] !== y[i]) return x[i]! - y[i]!;
  return x.length - y.length;
}
/** Includes tombstones. Select the intended historical universe before auditing. */
export function facts(d: Domain, raw: unknown, input: unknown): Answers {
  const checks = compile(d, input),
    rows = snapshot(d, raw),
    index = new Map(rows.map((r) => [identity(r.key), r]));
  return Object.fromEntries(
    checks.map((c) => {
      const out: Row[] = [];
      const groups = new Map<string, { row: Row; n: bigint }>();
      if (!c.columns.length) groups.set("[]", { row: [], n: 0n });
      for (const r of rows) {
        if (r.key.kt !== c.from) continue;
        const tuple = c.columns.map((p) => lookup(r, p, index));
        if (c.op === "rows") out.push(tuple);
        else {
          const token = JSON.stringify(tuple),
            group = groups.get(token) ?? { row: tuple, n: 0n };
          group.n += c.value ? BigInt(lookup(r, c.value, index) as number) : 1n;
          groups.set(token, group);
        }
      }
      for (const { row, n } of groups.values()) {
        requireRule(Number.isSafeInteger(Number(n)), "OVERFLOW");
        out.push([...row, Number(n)]);
      }
      // Match the Python and Rust compact UTF-8 order. Encode each tuple
      // once, including when many records share a long identity prefix.
      const enc = new TextEncoder();
      const ordered = out
        .map((row) => ({ row, bytes: enc.encode(JSON.stringify(row)) }))
        .sort((a, b) => compareBytes(a.bytes, b.bytes))
        .map(({ row }) => row);
      return [c.name, ordered];
    }),
  );
}
/** Compare independent API or SQL results as multisets. No record contents in reports. */
export function verify(d: Domain, input: unknown, answers: unknown) {
  const rules = compile(d, input);
  requireRule(
    exact(
      answers,
      rules.map((c) => c.name),
    ),
    "ANSWER",
  );
  const checks = rules.map((c) => {
    const actual = answers[c.name];
    requireRule(
      validRowList(actual, c.columns.length + Number(c.op !== "rows")),
      "ANSWER",
    );
    const counts = new Map<string, number>();
    for (const row of c.expected) {
      const key = JSON.stringify(row);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    let unexpected = 0;
    for (const row of actual) {
      const key = JSON.stringify(row),
        n = counts.get(key) ?? 0;
      if (n) counts.set(key, n - 1);
      else unexpected++;
    }
    const missing = c.expected.length + unexpected - actual.length;
    return {
      name: c.name,
      ok: missing === 0 && unexpected === 0,
      missing,
      unexpected,
    };
  });
  return { ok: checks.every((c) => c.ok), checks };
}
export function audit(d: Domain, raw: unknown, input: unknown) {
  return verify(d, input, facts(d, raw, input));
}
function canonical(x: unknown): unknown {
  if (Array.isArray(x)) return x.map(canonical);
  return object(x)
    ? Object.fromEntries(
        Object.keys(x)
          .sort()
          .map((k) => [k, canonical(x[k])]),
      )
    : x;
}
/** Separate, lossless snapshot comparison. Any full record change counts. */
export function compare(d: Domain, before: unknown, after: unknown) {
  const map = (v: unknown) =>
    new Map(
      snapshot(d, v).map((r) => [
        identity(r.key),
        JSON.stringify(canonical(r)),
      ]),
    );
  const a = map(before),
    b = map(after);
  let changed = 0,
    removed = 0,
    unchanged = 0;
  for (const [token, value] of a) {
    if (!b.has(token)) removed++;
    else if (b.get(token) === value) unchanged++;
    else changed++;
  }
  const added = b.size - unchanged - changed;
  return {
    ok: !(changed || removed || added),
    added,
    removed,
    changed,
    unchanged,
  };
}
