#!/usr/bin/env bun
import { validateE2EWorkflows } from "./lib/primitives.mjs";

const res = validateE2EWorkflows(process.cwd());
if (res.errors.length > 0) {
	console.error(JSON.stringify({ errors: res.errors, ok: false }, null, 2));
	process.exit(1);
}
console.log(JSON.stringify({ ok: true, workflowCount: res.workflowCount }));
