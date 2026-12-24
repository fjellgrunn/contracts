import { test } from "node:test";
import { strict as a } from "node:assert";
import { readFileSync } from "node:fs";
import { domain } from "@fjell/schema";
import { facts, audit, verify, compare, ContractError } from "../dist/index.js";
const load = (n) =>
  JSON.parse(
    readFileSync(new URL("../fixtures/" + n + ".json", import.meta.url)),
  );
const d = domain(load("cup")),
  before = load("cup-items"),
  rows = load("cup-transfer"),
  rule = load("cup-contract");
const l = domain(load("ledger")),
  entries = load("ledger-items"),
  lr = load("ledger-contract");
test("same match after transfer, different full snapshot", () => {
  a.deepEqual(facts(d, before, rule), facts(d, rows, rule));
  a.ok(audit(d, rows, rule).ok);
  a.deepEqual(compare(d, before, rows), {
    ok: false,
    changed: 1,
    added: 1,
    removed: 0,
    unchanged: 26,
  });
  a.ok(compare(d, rows, rows.toReversed()).ok);
});
test("current club is the wrong join even on identical storage", () => {
  const answers = facts(d, rows, rule);
  answers.score = [
    ["m42", "harbor", 1],
    ["m42", "summit", 2],
  ];
  const r = verify(d, rule, answers);
  a.deepEqual(r.checks[0], {
    name: "score",
    ok: false,
    missing: 2,
    unexpected: 2,
  });
  a.equal(r.ok, false);
  a.ok(compare(d, rows, rows).ok);
  a.doesNotMatch(JSON.stringify(r), /Mina|harbor/);
});
test("goals swapped without changing totals", () => {
  const copy = structuredClone(rows),
    apps = copy.filter((r) => r.key.kt === "appearance");
  apps[0].goals = 0;
  apps[1].goals = 1;
  a.deepEqual(
    audit(d, copy, rule).checks.map((c) => c.ok),
    [true, false, true],
  );
  a.equal(compare(d, rows, copy).changed, 2);
});
test("duplicate answers are counted, order and object property order ignored", () => {
  const a1 = facts(l, entries, lr);
  a.deepEqual(a1.balances, [["acct-7", "USD", -3550]]);
  a1.postings.reverse();
  a.ok(verify(l, lr, a1).ok);
  a1.postings[1] = a1.postings[0];
  a.equal(verify(l, lr, a1).checks[1].unexpected, 1);
  a1.postings[1] = ["0", "2026-11", "North Pier Books", -1250];
  a.equal(verify(l, lr, a1).ok, false);
  a.ok(
    compare(
      l,
      entries,
      entries.map((r) => Object.fromEntries(Object.entries(r).reverse())),
    ).ok,
  );
  a.equal(compare(d, rows, before).removed, 1);
});
test("reject invalid rules before scanning an empty store", () => {
  for (const changes of [
    { op: "avg" },
    { from: "lost" },
    { columns: ["^.^.bogus", "currency"] },
    { columns: ["^.^.^.$id", "currency"] },
    { value: "currency" },
    { value: "@lost.amountMinor" },
    { expected: [[1]] },
    { columns: ["$pk", "$pk"] },
  ]) {
    const x = structuredClone(lr);
    Object.assign(x.checks[0], changes);
    a.throws(() => facts(l, [], x), ContractError);
  }
  a.throws(() => verify(l, lr, {}), ContractError);
  a.throws(() => audit(l, entries, rule), ContractError);
  a.throws(() => audit(l, entries.slice(0, -1), lr));
});
test("zero groups, deleted marker and safe total overflow", () => {
  a.deepEqual(facts(l, [], lr).entries, [[0]]);
  const x = structuredClone(entries);
  x[2].amountMinor = Number.MAX_SAFE_INTEGER;
  x[3].amountMinor = 1;
  a.throws(() => facts(l, x, lr), { code: "OVERFLOW" });
  const c = structuredClone(lr);
  c.checks[1].columns = ["$id", "$deleted", "$pk", "currency"];
  const row = facts(l, entries, c).postings[0];
  a.equal(row[1], false);
  a.match(row[0], /entry/);
});

test("portable ordering and grouping preserve non-BMP and private-use text", () => {
  const changed = structuredClone(entries);
  const expenses = changed.filter((r) => r.key.kt === "entry");
  expenses[0].category = "🚲";
  expenses[1].category = "\ue000";
  const contract = {
    ...lr,
    checks: [
      {
        name: "groups",
        op: "sum",
        from: "entry",
        columns: ["category"],
        value: "amountMinor",
        expected: [
          ["\ue000", -2300],
          ["🚲", -1250],
        ],
      },
    ],
  };
  const report = facts(l, changed, contract);
  a.deepEqual(report.groups, contract.checks[0].expected);
  a.ok(verify(l, contract, report).ok);
  a.deepEqual(facts(l, changed.toReversed(), contract), report);
});
test("integral zero is one posting and numeric spelling is immaterial", () => {
  const copy = structuredClone(entries);
  copy[2].key.pk = -0;
  const got = facts(l, copy, lr);
  a.equal(got.postings[0][0], 0);
  a.ok(verify(l, lr, got).ok);
  a.ok(compare(l, entries, copy).ok);
});
