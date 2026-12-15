#!/usr/bin/env bun
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkRepoSuppressions } from "./lib/primitives.mjs";

const root = process.cwd();
const ratchetPath = join(root, ".suppression-ratchet.json");
const ratchet = existsSync(ratchetPath) ? JSON.parse(readFileSync(ratchetPath, "utf8")) : {};
const res = checkRepoSuppressions(root, ratchet);
if (process.argv.includes("--write-ratchet")) {
	writeFileSync(ratchetPath, `${JSON.stringify(res.counts, null, 2)}\n`, "utf8");
	console.log(JSON.stringify({ ok: true, trackedFiles: Object.keys(res.counts).length }));
	process.exit(0);
}
if (!res.ok) {
	console.error(JSON.stringify({ ok: false, unratcheted: res.unratcheted }, null, 2));
	process.exit(1);
}
console.log(JSON.stringify({ ok: true, ratchetedFiles: Object.keys(res.counts).length }));
