#!/usr/bin/env bun
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { walkSourceFiles } from "./lib/primitives.mjs";

const MAX_COMPLEXITY = 20;
const SQL_VERB = /^\s*(?:SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|WITH|PRAGMA)\b/i;
const DB_OWNER = /(?:^|\/)(?:db|database|migrations|repositories|repository|data|seeds|scripts|supabase|persistence|d1|store|server)(?:\/|\.|-)/i;
const UI_PATH = /(?:^|\/)(?:components|routes|pages|views|hooks|ui|client)\//i;
const FORBIDDEN_UI_IMPORT = /(?:\balchemy\.run\b|\/migrations\/|node:sqlite|bun:sqlite)/;
const TEST_FILE = /\.(?:spec|test|e2e|pw)\.[cm]?[jt]sx?$|(?:\b__tests__|\btests|\be2e|\bspecs)\//;
const E2E_FILE = /(?:^|\/)(?:e2e|playwright|tests\/e2e)\/|\.(?:e2e|pw)\.spec\.[cm]?[jt]sx?$/;

function lineOf(sf, pos) {
	return sf.getLineAndCharacterOfPosition(pos).line + 1;
}

function computeComplexity(root) {
	let score = 1;
	const visit = (node) => {
		if (node !== root && (ts.isFunctionLike(node) || ts.isClassLike(node))) return;
		if (
			ts.isIfStatement(node) ||
			ts.isConditionalExpression(node) ||
			ts.isForStatement(node) ||
			ts.isForInStatement(node) ||
			ts.isForOfStatement(node) ||
			ts.isWhileStatement(node) ||
			ts.isDoStatement(node) ||
			ts.isCaseClause(node) ||
			ts.isCatchClause(node)
		) {
			score += 1;
		} else if (
			ts.isBinaryExpression(node) &&
			(node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
				node.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
				node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
		) {
			score += 1;
		}
		ts.forEachChild(node, visit);
	};
	visit(root);
	return score;
}

export function analyzeSourceFile(relFile, content) {
	if (relFile.startsWith("tools/oxlint/") || relFile.endsWith(".gen.ts") || relFile.startsWith("convex/")) {
		return [];
	}
	const sf = ts.createSourceFile(relFile, content, ts.ScriptTarget.Latest, true);
	const violations = [];
	const isTest = TEST_FILE.test(relFile);
	const isE2E = E2E_FILE.test(relFile);
	const isUi = UI_PATH.test(relFile) && !isTest;
	const isDbOwner = DB_OWNER.test(relFile) || isTest;

	const visit = (node) => {
		if (
			ts.isFunctionDeclaration(node) ||
			ts.isMethodDeclaration(node) ||
			ts.isArrowFunction(node) ||
			ts.isFunctionExpression(node)
		) {
			const c = computeComplexity(node);
			if (c > MAX_COMPLEXITY) {
				violations.push({
					file: relFile,
					line: lineOf(sf, node.getStart(sf)),
					message: `Cyclomatic complexity ${c} exceeds ${MAX_COMPLEXITY}`,
					rule: "anti-slop/max-complexity",
				});
			}
		}
		if (ts.isAsExpression(node) && ts.isAsExpression(node.expression)) {
			violations.push({
				file: relFile,
				line: lineOf(sf, node.getStart(sf)),
				message: "Chained type assertions ('as ... as ...') are banned",
				rule: "anti-slop/no-chained-type-assertions",
			});
		}
		if (isUi && ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
			if (FORBIDDEN_UI_IMPORT.test(node.moduleSpecifier.text)) {
				violations.push({
					file: relFile,
					line: lineOf(sf, node.getStart(sf)),
					message: `UI module imports forbidden persistence/infra seam '${node.moduleSpecifier.text}'`,
					rule: "anti-slop/layer-boundaries",
				});
			}
		}
		if (!isDbOwner && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))) {
			if (SQL_VERB.test(node.text) && node.text.includes(" ")) {
				violations.push({
					file: relFile,
					line: lineOf(sf, node.getStart(sf)),
					message: "Raw SQL outside approved db/persistence modules is banned",
					rule: "anti-slop/no-raw-sql-outside-db",
				});
			}
		}
		if (isTest && ts.isCallExpression(node)) {
			const exprText = node.expression.getText(sf);
			if (/^(?:vi|jest|mock|sinon)\.(?:mock|doMock|spyOn|stub)$/.test(exprText)) {
				violations.push({
					file: relFile,
					line: lineOf(sf, node.getStart(sf)),
					message: `Module mocking (${exprText}) is banned; use real seams`,
					rule: "anti-slop/no-module-mocking",
				});
			}
			if (
				/^(?:test|it|describe)\.(?:only|skip|todo|fixme)$/.test(exprText) ||
				/^(?:xit|xdescribe|fit|fdescribe)$/.test(exprText)
			) {
				violations.push({
					file: relFile,
					line: lineOf(sf, node.getStart(sf)),
					message: `Skipped/focused test directive (${exprText}) is banned`,
					rule: "anti-slop/no-skipped-or-focused-tests",
				});
			}
			if (exprText.endsWith(".waitForTimeout") || exprText === "setTimeout") {
				violations.push({
					file: relFile,
					line: lineOf(sf, node.getStart(sf)),
					message: `Fixed sleep (${exprText}) in test/E2E is banned`,
					rule: isE2E ? "anti-slop-e2e/no-e2e-sleeps" : "anti-slop/no-fixed-sleeps",
				});
			}
			if (isE2E && (exprText === "test.slow" || exprText === "test.setTimeout")) {
				violations.push({
					file: relFile,
					line: lineOf(sf, node.getStart(sf)),
					message: `${exprText}() is banned in E2E specs`,
					rule: "anti-slop-e2e/no-e2e-custom-timeouts",
				});
			}
		}
		if (isE2E && ts.isIfStatement(node) && node.expression.getText(sf).includes(".isVisible(")) {
			violations.push({
				file: relFile,
				line: lineOf(sf, node.expression.getStart(sf)),
				message: "Conditional branching on isVisible() is banned in E2E specs",
				rule: "anti-slop-e2e/no-is-visible-branching",
			});
		}
		if (isE2E && ts.isCatchClause(node) && node.block.statements.length === 0) {
			violations.push({
				file: relFile,
				line: lineOf(sf, node.getStart(sf)),
				message: "Empty catch {} block in E2E spec is banned",
				rule: "anti-slop-e2e/no-swallowed-e2e-errors",
			});
		}
		ts.forEachChild(node, visit);
	};
	visit(sf);
	return violations;
}

const root = process.cwd();
const ratchetPath = join(root, ".anti-slop-ratchet.json");
const writeMode = process.argv.includes("--write-ratchet");
const ratchet = existsSync(ratchetPath) ? JSON.parse(readFileSync(ratchetPath, "utf8")) : {};
const counts = {};
const unratcheted = [];
for (const full of walkSourceFiles(root)) {
	const rel = relative(root, full);
	const hits = analyzeSourceFile(rel, readFileSync(full, "utf8"));
	for (const hit of hits) {
		const key = `${rel}::${hit.rule}`;
		counts[key] = (counts[key] ?? 0) + 1;
		if ((counts[key] ?? 0) > (ratchet[key] ?? 0)) {
			unratcheted.push(hit);
		}
	}
}
if (writeMode) {
	writeFileSync(ratchetPath, `${JSON.stringify(counts, null, 2)}\n`, "utf8");
	console.log(JSON.stringify({ ok: true, ratchetedRuleEntries: Object.keys(counts).length }));
	process.exit(0);
}
if (unratcheted.length > 0) {
	console.error(
		JSON.stringify({ ok: false, violationCount: unratcheted.length, violations: unratcheted.slice(0, 25) }, null, 2),
	);
	process.exit(1);
}
console.log(JSON.stringify({ ok: true, ratchetedRuleEntries: Object.keys(counts).length, violationCount: 0 }));
