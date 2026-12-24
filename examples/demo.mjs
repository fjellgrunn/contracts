import { readFileSync } from "node:fs";
import { domain } from "@fjell/schema";
import { facts, audit, compare } from "../dist/index.js";
const load = (n) =>
  JSON.parse(
    readFileSync(new URL("../fixtures/" + n + ".json", import.meta.url)),
  );
const d = domain(load("cup")),
  rows = load("cup-transfer"),
  rules = load("cup-contract");
console.log(
  JSON.stringify(
    {
      storage: compare(d, load("cup-items"), rows),
      score: facts(d, rows, rules).score,
      history: audit(d, rows, rules),
    },
    null,
    2,
  ),
);
