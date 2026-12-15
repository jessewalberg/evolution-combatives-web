import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import {
	changedFilesSinceBase,
	checkRepoSuppressions,
	classifyVerifyMode,
	scanSourceForSuppressions,
	validateAgentDocs,
	validateE2EWorkflows,
	verifyDisposablePersistence,
	verifyDisposableSqliteMigrations,
	verifyPostgresSqlTexts,
} from "./lib/primitives.mjs";

describe("portfolio verification primitives (100% covered)", () => {
	let sandbox = "";

	beforeEach(() => {
		sandbox = mkdtempSync("/var/tmp/primitives-spec-");
	});

	afterEach(() => {
		rmSync(sandbox, { force: true, recursive: true });
	});

	test("classifyVerifyMode and changedFilesSinceBase cover git and non-git paths", () => {
		assert.equal(classifyVerifyMode([]), "full");
		assert.equal(classifyVerifyMode(["docs/guide.md", "README.md"]), "docs");
		assert.equal(classifyVerifyMode(["docs/guide.md", "src/index.ts"]), "full");
		assert.deepEqual(changedFilesSinceBase(sandbox), []);

		spawnSync("git", ["init", "-b", "main", sandbox]);
		spawnSync("git", ["-C", sandbox, "config", "user.email", "t@local"]);
		spawnSync("git", ["-C", sandbox, "config", "user.name", "T"]);
		writeFileSync(join(sandbox, "a.ts"), "export const a = 1;\n");
		spawnSync("git", ["-C", sandbox, "add", "-A"]);
		spawnSync("git", ["-C", sandbox, "commit", "-m", "c1"]);
		spawnSync("git", ["-C", sandbox, "checkout", "-b", "feat"]);
		writeFileSync(join(sandbox, "b.ts"), "export const b = 2;\n");
		spawnSync("git", ["-C", sandbox, "add", "-A"]);
		spawnSync("git", ["-C", sandbox, "commit", "-m", "c2"]);
		assert.deepEqual(changedFilesSinceBase(sandbox, "main", "HEAD"), ["b.ts"]);
	});

	test("checkRepoSuppressions and scanSourceForSuppressions cover self-skip, nested dirs, and ratchet", () => {
		assert.deepEqual(scanSourceForSuppressions("scripts/lib/primitives.mjs", "// @ts-ignore"), []);
		mkdirSync(join(sandbox, "node_modules", "pkg"), { recursive: true });
		writeFileSync(join(sandbox, "node_modules", "pkg", "ignored.ts"), "// @ts-ignore\n");
		mkdirSync(join(sandbox, "src", "nested"), { recursive: true });
		writeFileSync(join(sandbox, "src", "nested", "clean.ts"), "export const a = 1;\n");
		writeFileSync(join(sandbox, "src", "nested", "legacy.ts"), "// @ts-expect-error\nexport const b = 2;\n");
		assert.equal(checkRepoSuppressions(sandbox, {}).ok, false);
		assert.equal(checkRepoSuppressions(sandbox, { "src/nested/legacy.ts": 1 }).ok, true);
	});

	test("validateAgentDocs covers missing files, line budget, CLAUDE.md, and scripts", () => {
		assert.deepEqual(validateAgentDocs(sandbox), ["AGENTS.md is missing at repository root"]);
		writeFileSync(join(sandbox, "package.json"), JSON.stringify({ scripts: { "verify:gates": "true" } }));
		writeFileSync(join(sandbox, "AGENTS.md"), "# Demo\n- Gate: `bun run verify:gates`\n");
		assert.deepEqual(validateAgentDocs(sandbox), ["CLAUDE.md must exist and reference AGENTS.md"]);
		writeFileSync(join(sandbox, "CLAUDE.md"), "@AGENTS.md\n");
		assert.deepEqual(validateAgentDocs(sandbox), []);
		writeFileSync(join(sandbox, "AGENTS.md"), "# Demo\n- Bad: `bun run missing:cmd`\n");
		assert.equal(validateAgentDocs(sandbox).length, 1);
		const bloated = Array.from({ length: 102 }, (_, i) => `L${i}`).join("\n");
		writeFileSync(join(sandbox, "AGENTS.md"), bloated);
		assert.equal(
			validateAgentDocs(sandbox).some((e) => e.includes("maximum 100")),
			true,
		);
	});

	test("verifyDisposablePersistence covers stateless, SQLite D1 dir, Supabase dir, dev_schema, and failures", () => {
		assert.equal(verifyDisposablePersistence(sandbox).mode, "stateless");
		writeFileSync(join(sandbox, "dev_schema.sql"), "CREATE TABLE t1 (id uuid);\nCREATE POLICY p1 ON t1 USING (true);\n");
		assert.equal(verifyDisposablePersistence(sandbox).mode, "postgres-rls-static");

		mkdirSync(join(sandbox, "supabase", "migrations"), { recursive: true });
		writeFileSync(
			join(sandbox, "supabase", "migrations", "01.sql"),
			"CREATE TABLE public.t2 (id uuid);\nALTER TABLE public.t2 ENABLE ROW LEVEL SECURITY;\n",
		);
		assert.deepEqual(verifyDisposablePersistence(sandbox).tablesCreated, ["t2"]);

		mkdirSync(join(sandbox, "migrations"), { recursive: true });
		writeFileSync(join(sandbox, "migrations", "01.sql"), "CREATE TABLE orgs (id TEXT PRIMARY KEY);\n");
		assert.equal(verifyDisposablePersistence(sandbox).mode, "sqlite-d1");

		assert.throws(() => verifyDisposableSqliteMigrations(["SELECT 1;"]));
		assert.throws(() =>
			verifyDisposableSqliteMigrations([
				"PRAGMA foreign_keys = OFF; CREATE TABLE p(id INT PRIMARY KEY); CREATE TABLE c(pid INT REFERENCES p(id)); INSERT INTO c VALUES (99); PRAGMA foreign_keys = ON;",
			]),
		);
		assert.throws(() => verifyPostgresSqlTexts(["CREATE TABLE public.open_tbl (id int);"]));
	});

	test("validateE2EWorkflows covers missing folder, empty dir, bad naming, missing files, and valid tag", () => {
		assert.deepEqual(validateE2EWorkflows(sandbox).errors, ["Missing e2e/workflows directory"]);
		const wfRoot = join(sandbox, "e2e", "workflows");
		mkdirSync(wfRoot, { recursive: true });
		assert.deepEqual(validateE2EWorkflows(sandbox).errors, ["e2e/workflows has no workflow directories"]);

		mkdirSync(join(wfRoot, "invalid-name"));
		mkdirSync(join(wfRoot, "WF-02-missing-files"));
		const wf3 = join(wfRoot, "WF-03-untagged");
		mkdirSync(wf3);
		writeFileSync(join(wf3, "WF-03.scenario.mjs"), "export const s = 1;\n");
		writeFileSync(join(wf3, "WF-03.spec.mjs"), "export const s = 1;\n");
		assert.equal(validateE2EWorkflows(sandbox).errors.length, 4);

		rmSync(join(wfRoot, "invalid-name"), { recursive: true });
		rmSync(join(wfRoot, "WF-02-missing-files"), { recursive: true });
		writeFileSync(join(wf3, "WF-03.spec.mjs"), "// SAFETY: @workflow:WF-03\nexport const s = 1;\n");
		assert.deepEqual(validateE2EWorkflows(sandbox).errors, []);
	});
});
