#!/usr/bin/env bun
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { validateAgentDocs } from "./lib/primitives.mjs";

const cwd = process.cwd();
const repoRoot = existsSync(join(cwd, "AGENTS.md")) ? cwd : resolve(cwd, "..");
const errors = validateAgentDocs(repoRoot);
if (errors.length > 0) {
	console.error(JSON.stringify({ errors, ok: false }, null, 2));
	process.exit(1);
}
console.log(JSON.stringify({ ok: true }));
