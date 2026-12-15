const ALLOWED_COMMENT = /^(?:\s*!|\s*SAFETY:|\s*node:coverage|\s*v8 ignore|\s*c8 ignore|\s*@ts-check|\s*\/ <reference)/;
const SQL_VERB = /^\s*(?:SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|WITH|PRAGMA)\b/i;
const DB_OWNER_PATH = /(?:^|\/)(?:db|database|migrations|repositories|repository|data|seeds|scripts|supabase|persistence|d1|store)(?:\/|\.|-)/i;
const UI_CLIENT_PATH = /(?:^|\/)(?:components|routes|pages|views|hooks|ui|client)\//i;
const FORBIDDEN_SERVER_IMPORT = /(?:\balchemy\.run\b|\/migrations\/|\/server\/db\b|node:sqlite|bun:sqlite)/;
const SKIP_FOCUS_METHODS = new Set(["only", "skip", "todo", "fixme"]);
const BANNED_TEST_GLOBALS = new Set(["xit", "xdescribe", "xtest", "fit", "fdescribe"]);
const MOCK_OBJ_METHODS = new Set(["mock", "doMock", "spyOn", "stub"]);

function isTestFile(filename) {
	return /\.(?:spec|test|e2e|pw)\.[cm]?[jt]sx?$/.test(filename) || /(?:^|\/)(?:__tests__|tests|e2e|specs)\//.test(filename);
}

const noCommentsRule = {
	meta: { type: "problem", docs: { description: "Ban prose comments; use types, checks, or SAFETY: justifications." } },
	create(context) {
		return {
			Program(node) {
				const sourceCode = context.sourceCode ?? context.getSourceCode();
				const comments = sourceCode.getAllComments ? sourceCode.getAllComments() : (node.comments ?? []);
				for (const comment of comments) {
					if (comment.type === "Shebang") continue;
					if (!ALLOWED_COMMENT.test(comment.value || "")) {
						context.report({
							loc: comment.loc,
							message: "Prose comments are banned; encode lessons in types/linters/specs or prefix invariant notes with 'SAFETY:'.",
						});
					}
				}
			},
		};
	},
};

const noModuleMockingRule = {
	meta: { type: "problem", docs: { description: "Ban module and repository mocking in tests." } },
	create(context) {
		const filename = context.filename ?? context.getFilename?.() ?? "";
		if (!isTestFile(filename)) return {};
		return {
			CallExpression(node) {
				const callee = node.callee;
				if (
					callee?.type === "MemberExpression" &&
					callee.object?.type === "Identifier" &&
					["vi", "jest", "mock", "sinon"].includes(callee.object.name) &&
					callee.property?.type === "Identifier" &&
					MOCK_OBJ_METHODS.has(callee.property.name)
				) {
					context.report({
						node,
						message: `Module mocking (${callee.object.name}.${callee.property.name}) is banned; test against real seams or Effect layers.`,
					});
				}
			},
			Identifier(node) {
				if (/(?:MockRepository|RepositoryMock|mockRepo|repoMock)/i.test(node.name)) {
					context.report({
						node,
						message: "Repository mocks are banned; run specs against disposable D1/SQLite/Postgres or typed Effect layers.",
					});
				}
			},
		};
	},
};

const noSkippedOrFocusedTestsRule = {
	meta: { type: "problem", docs: { description: "Ban .only, .skip, .fixme, and xit/fit in tests." } },
	create(context) {
		const filename = context.filename ?? context.getFilename?.() ?? "";
		if (!isTestFile(filename)) return {};
		return {
			CallExpression(node) {
				const callee = node.callee;
				if (callee?.type === "Identifier" && BANNED_TEST_GLOBALS.has(callee.name)) {
					context.report({ node, message: `Focused/skipped test helper '${callee.name}' is banned.` });
				}
				if (
					callee?.type === "MemberExpression" &&
					callee.object?.type === "Identifier" &&
					["test", "it", "describe"].includes(callee.object.name) &&
					callee.property?.type === "Identifier" &&
					SKIP_FOCUS_METHODS.has(callee.property.name)
				) {
					context.report({
						node,
						message: `'${callee.object.name}.${callee.property.name}' is banned; every committed test must run.`,
					});
				}
			},
		};
	},
};

const noFixedSleepsRule = {
	meta: { type: "problem", docs: { description: "Ban fixed sleeps in specs and tests." } },
	create(context) {
		const filename = context.filename ?? context.getFilename?.() ?? "";
		if (!isTestFile(filename)) return {};
		return {
			CallExpression(node) {
				const callee = node.callee;
				if (callee?.type === "Identifier" && callee.name === "setTimeout") {
					context.report({ node, message: "Fixed setTimeout sleeps in tests are banned; await deterministic conditions." });
				}
				if (
					callee?.type === "MemberExpression" &&
					callee.property?.type === "Identifier" &&
					(callee.property.name === "waitForTimeout" || callee.property.name === "sleep")
				) {
					context.report({ node, message: `Fixed sleep '${callee.property.name}' in tests is banned.` });
				}
			},
		};
	},
};

const noChainedTypeAssertionsRule = {
	meta: { type: "problem", docs: { description: "Ban chained type assertions such as 'x as unknown as T'." } },
	create(context) {
		return {
			TSAsExpression(node) {
				if (node.expression?.type === "TSAsExpression") {
					context.report({ node, message: "Chained type assertions ('as ... as ...') are banned; decode with Schema/Zod." });
				}
			},
		};
	},
};

const noRawSqlOutsideDbRule = {
	meta: { type: "problem", docs: { description: "Restrict raw SQL queries to approved DB/persistence modules." } },
	create(context) {
		const filename = context.filename ?? context.getFilename?.() ?? "";
		if (DB_OWNER_PATH.test(filename) || isTestFile(filename)) return {};
		return {
			Literal(node) {
				if (typeof node.value === "string" && SQL_VERB.test(node.value) && node.value.includes(" ")) {
					context.report({ node, message: "Raw SQL outside approved db/repository/migration modules is banned." });
				}
			},
			TemplateElement(node) {
				if (SQL_VERB.test(node.value?.raw ?? "") && (node.value?.raw ?? "").includes(" ")) {
					context.report({ node, message: "Raw SQL template outside approved db/repository/migration modules is banned." });
				}
			},
		};
	},
};

const layerBoundariesRule = {
	meta: { type: "problem", docs: { description: "Enforce client/UI vs server/DB architectural boundaries." } },
	create(context) {
		const filename = context.filename ?? context.getFilename?.() ?? "";
		if (!UI_CLIENT_PATH.test(filename) || isTestFile(filename)) return {};
		return {
			ImportDeclaration(node) {
				const src = String(node.source?.value ?? "");
				if (FORBIDDEN_SERVER_IMPORT.test(src)) {
					context.report({
						node,
						message: `UI/client module cannot import server/persistence seam '${src}' directly.`,
					});
				}
			},
		};
	},
};

export default {
	meta: { name: "anti-slop" },
	rules: {
		"layer-boundaries": layerBoundariesRule,
		"no-chained-type-assertions": noChainedTypeAssertionsRule,
		"no-comments": noCommentsRule,
		"no-fixed-sleeps": noFixedSleepsRule,
		"no-module-mocking": noModuleMockingRule,
		"no-raw-sql-outside-db": noRawSqlOutsideDbRule,
		"no-skipped-or-focused-tests": noSkippedOrFocusedTestsRule,
	},
};
