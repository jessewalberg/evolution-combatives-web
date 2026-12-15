import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";

const DOCS_ONLY = /^(?:docs\/|README\.md$|CHANGELOG\.md$)/;
const MARKERS = ["oxlint-disable", "eslint-disable", "biome-ignore", "@ts-ignore", "@ts-expect-error"];
const IGNORED_DIRS = new Set([".git", "node_modules", "dist", "build", ".astro", ".wrangler", ".alchemy", ".turbo", "coverage", ".output", ".next", ".smoke", ".migration"]);
const SOURCE_EXT = /\.[cm]?[jt]sx?$/;
const MAX_AGENT_DOC_LINES = 100;
const SCRIPT_REF = /`bun run(?: --cwd [a-zA-Z0-9._/-]+)? ([a-zA-Z0-9:_-]+)`/g;
const WORKFLOW_DIR_RE = /^([A-Z]+-[0-9]{2,4})-[a-z0-9-]+$/;
const SCANNER_SELF_REL_PATHS = new Set([
	"scripts/lib/primitives.mjs",
	"scripts/primitives.spec.mjs",
	"scripts/check-lint-suppressions.mjs",
	"stack/scripts/lib/primitives.mjs",
	"stack/scripts/primitives.spec.mjs",
	"stack/scripts/check-lint-suppressions.mjs",
]);

export function classifyVerifyMode(changedPaths) {
	if (changedPaths.length === 0) return "full";
	for (const p of changedPaths) {
		if (!DOCS_ONLY.test(p)) return "full";
	}
	return "docs";
}

export function changedFilesSinceBase(cwd, baseRef = "origin/main", headRef = "HEAD") {
	const gitEnv = { ...process.env };
	delete gitEnv.GIT_DIR;
	delete gitEnv.GIT_WORK_TREE;
	delete gitEnv.GIT_INDEX_FILE;
	const mb = spawnSync("git", ["-C", cwd, "merge-base", baseRef, headRef], { encoding: "utf8", env: gitEnv });
	if (mb.status !== 0) return [];
	const base = mb.stdout.trim();
	const diff = spawnSync("git", ["-C", cwd, "diff", "--no-renames", "--name-only", `${base}..${headRef}`], {
		encoding: "utf8",
		env: gitEnv,
	});
	return diff.stdout.split("\n").map((s) => s.trim()).filter(Boolean);
}

export function scanSourceForSuppressions(relFile, content) {
	const norm = relFile.replace(/\\/g, "/");
	if (SCANNER_SELF_REL_PATHS.has(norm) || norm.endsWith(".gen.ts") || norm.startsWith("convex/_generated/")) {
		return [];
	}
	const hits = [];
	const lines = content.split("\n");
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i] ?? "";
		for (const marker of MARKERS) {
			if (line.includes(marker)) {
				hits.push({ file: relFile, line: i + 1, marker });
			}
		}
	}
	return hits;
}

export function walkSourceFiles(rootDir, currentDir = rootDir) {
	const found = [];
	for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
		if (IGNORED_DIRS.has(entry.name)) continue;
		const full = join(currentDir, entry.name);
		if (entry.isDirectory()) {
			found.push(...walkSourceFiles(rootDir, full));
		} else if (entry.isFile() && SOURCE_EXT.test(entry.name)) {
			found.push(full);
		}
	}
	return found.sort();
}

export function checkRepoSuppressions(rootDir, ratchetCounts = {}) {
	const counts = {};
	const unratcheted = [];
	for (const full of walkSourceFiles(rootDir)) {
		const rel = relative(rootDir, full);
		const hits = scanSourceForSuppressions(rel, readFileSync(full, "utf8"));
		if (hits.length > 0) {
			counts[rel] = hits.length;
			const allowed = ratchetCounts[rel] ?? 0;
			if (hits.length > allowed) {
				unratcheted.push(...hits.slice(allowed));
			}
		}
	}
	return { counts, ok: unratcheted.length === 0, unratcheted };
}

export function validateAgentDocs(rootDir) {
	const agentsPath = join(rootDir, "AGENTS.md");
	if (!existsSync(agentsPath)) return ["AGENTS.md is missing at repository root"];
	const errors = [];
	const text = readFileSync(agentsPath, "utf8");
	const lineCount = text.split("\n").length;
	if (lineCount > MAX_AGENT_DOC_LINES) {
		errors.push(`AGENTS.md is ${lineCount} lines (maximum ${MAX_AGENT_DOC_LINES})`);
	}
	const claudePath = join(rootDir, "CLAUDE.md");
	if (!existsSync(claudePath) || !readFileSync(claudePath, "utf8").includes("AGENTS.md")) {
		errors.push("CLAUDE.md must exist and reference AGENTS.md");
	}
	const pkgPath = existsSync(join(rootDir, "stack", "package.json"))
		? join(rootDir, "stack", "package.json")
		: join(rootDir, "package.json");
	if (existsSync(pkgPath)) {
		const scripts = JSON.parse(readFileSync(pkgPath, "utf8")).scripts ?? {};
		for (const match of text.matchAll(SCRIPT_REF)) {
			const name = match[1] ?? "";
			if (!(name in scripts)) {
				errors.push(`AGENTS.md references missing package.json script '${name}'`);
			}
		}
	}
	return errors;
}

export function verifyDisposableSqliteMigrations(sqlTexts) {
	const db = new DatabaseSync(":memory:");
	try {
		db.exec("PRAGMA foreign_keys = ON;");
		for (const sql of sqlTexts) db.exec(sql);
		const fkViolations = db.prepare("PRAGMA foreign_key_check;").all();
		if (fkViolations.length > 0) throw new Error("Foreign key violations after migration replay");
		const rows = db
			.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name;")
			.all();
		const tables = rows.map((r) => String(r.name));
		if (tables.length === 0) throw new Error("Migrations created zero user tables");
		return {
			assertions: sqlTexts.length + tables.length + 1,
			migrationFiles: sqlTexts.length,
			mode: "sqlite-d1",
			ok: true,
			tablesCreated: tables,
		};
	} finally {
		db.close();
	}
}

export function verifyPostgresSqlTexts(sqlTexts) {
	const combined = sqlTexts.join("\n");
	const createMatches = [...combined.matchAll(/CREATE\s+TABLE(?:\s+IF\s+NOT\s+EXISTS)?\s+(?:public\.)?([a-zA-Z0-9_"]+)/gi)];
	const tables = [...new Set(createMatches.map((m) => (m[1] ?? "").replace(/"/g, "")))].filter(Boolean).sort();
	const hasRls = /ENABLE\s+ROW\s+LEVEL\s+SECURITY/i.test(combined) || /CREATE\s+POLICY/i.test(combined);
	if (tables.length > 0 && !hasRls) {
		throw new Error("Supabase/Postgres schema defines tables without RLS policy");
	}
	return {
		assertions: sqlTexts.length + tables.length + 1,
		migrationFiles: sqlTexts.length,
		mode: "postgres-rls-static",
		ok: true,
		tablesCreated: tables,
	};
}

export function verifyDisposablePersistence(rootDir) {
	for (const rel of ["migrations", "stack/migrations"]) {
		const dir = join(rootDir, rel);
		if (existsSync(dir)) {
			const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
			if (files.length > 0) return verifyDisposableSqliteMigrations(files.map((f) => readFileSync(join(dir, f), "utf8")));
		}
	}
	const supa = join(rootDir, "supabase", "migrations");
	if (existsSync(supa)) {
		const files = readdirSync(supa).filter((f) => f.endsWith(".sql")).sort();
		if (files.length > 0) return verifyPostgresSqlTexts(files.map((f) => readFileSync(join(supa, f), "utf8")));
	}
	const devSchema = join(rootDir, "dev_schema.sql");
	if (existsSync(devSchema)) return verifyPostgresSqlTexts([readFileSync(devSchema, "utf8")]);
	return { assertions: 1, migrationFiles: 0, mode: "stateless", ok: true, tablesCreated: [] };
}

export function validateE2EWorkflows(rootDir) {
	const wfRoot = join(rootDir, "e2e", "workflows");
	if (!existsSync(wfRoot)) return { errors: ["Missing e2e/workflows directory"], workflowCount: 0 };
	const entries = readdirSync(wfRoot, { withFileTypes: true }).filter((d) => d.isDirectory());
	if (entries.length === 0) return { errors: ["e2e/workflows has no workflow directories"], workflowCount: 0 };
	const errors = [];
	for (const dir of entries) {
		const m = WORKFLOW_DIR_RE.exec(dir.name);
		if (!m) {
			errors.push(`Invalid workflow folder '${dir.name}'`);
			continue;
		}
		const id = m[1] ?? "";
		const folder = join(wfRoot, dir.name);
		if (!existsSync(join(folder, `${id}.scenario.mjs`))) errors.push(`Missing ${id}.scenario.mjs`);
		const specFile = join(folder, `${id}.spec.mjs`);
		if (!existsSync(specFile)) {
			errors.push(`Missing ${id}.spec.mjs`);
		} else if (!readFileSync(specFile, "utf8").includes(`@workflow:${id}`)) {
			errors.push(`${id}.spec.mjs missing @workflow:${id}`);
		}
	}
	return { errors, workflowCount: entries.length };
}
