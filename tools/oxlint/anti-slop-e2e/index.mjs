function isE2EFile(filename) {
	return /(?:^|\/)(?:e2e|playwright|tests\/e2e)\//.test(filename) || /\.(?:e2e|pw)\.spec\.[cm]?[jt]sx?$/.test(filename);
}

const noE2ESleeps = {
	meta: { type: "problem", docs: { description: "Ban fixed sleeps in E2E specs." } },
	create(context) {
		const filename = context.filename ?? context.getFilename?.() ?? "";
		if (!isE2EFile(filename)) return {};
		return {
			CallExpression(node) {
				const prop = node.callee?.property;
				if (prop?.type === "Identifier" && prop.name === "waitForTimeout") {
					context.report({ node, message: "page.waitForTimeout() is banned in E2E specs; use web-first assertions." });
				}
				if (node.callee?.type === "Identifier" && node.callee.name === "setTimeout") {
					context.report({ node, message: "Fixed setTimeout sleeps are banned in E2E specs." });
				}
			},
		};
	},
};

const noE2ECustomTimeoutsOrSlow = {
	meta: { type: "problem", docs: { description: "Ban custom timeouts, test.slow(), and spec-level retries in E2E." } },
	create(context) {
		const filename = context.filename ?? context.getFilename?.() ?? "";
		if (!isE2EFile(filename)) return {};
		return {
			CallExpression(node) {
				const callee = node.callee;
				if (
					callee?.type === "MemberExpression" &&
					callee.object?.type === "Identifier" &&
					callee.object.name === "test" &&
					callee.property?.type === "Identifier" &&
					(callee.property.name === "slow" || callee.property.name === "setTimeout")
				) {
					context.report({ node, message: `test.${callee.property.name}() is banned in E2E specs.` });
				}
			},
			Property(node) {
				const keyName = node.key?.name ?? node.key?.value;
				if (keyName === "retries") {
					context.report({ node, message: "Spec-level retries configuration is banned in E2E specs." });
				}
			},
		};
	},
};

const noIsVisibleBranching = {
	meta: { type: "problem", docs: { description: "Ban conditional branching on locator.isVisible() state probes." } },
	create(context) {
		const filename = context.filename ?? context.getFilename?.() ?? "";
		if (!isE2EFile(filename)) return {};
		return {
			IfStatement(node) {
				const src = (context.sourceCode ?? context.getSourceCode()).getText(node.test);
				if (src.includes(".isVisible(")) {
					context.report({
						node: node.test,
						message: "Conditional branching on isVisible() is banned; assert deterministic UI state directly.",
					});
				}
			},
		};
	},
};

const noSwallowedErrors = {
	meta: { type: "problem", docs: { description: "Ban empty catch blocks in E2E specs." } },
	create(context) {
		const filename = context.filename ?? context.getFilename?.() ?? "";
		if (!isE2EFile(filename)) return {};
		return {
			CatchClause(node) {
				if (!node.body?.body || node.body.body.length === 0) {
					context.report({ node, message: "Empty catch {} blocks that swallow E2E errors are banned." });
				}
			},
		};
	},
};

const noTautologicalAssertions = {
	meta: { type: "problem", docs: { description: "Ban tautological expect(true).toBe(true) assertions." } },
	create(context) {
		const filename = context.filename ?? context.getFilename?.() ?? "";
		if (!isE2EFile(filename)) return {};
		return {
			CallExpression(node) {
				const callee = node.callee;
				if (
					callee?.type === "MemberExpression" &&
					callee.property?.type === "Identifier" &&
					(callee.property.name === "toBe" || callee.property.name === "toEqual") &&
					callee.object?.type === "CallExpression" &&
					callee.object.callee?.type === "Identifier" &&
					callee.object.callee.name === "expect"
				) {
					const arg0 = callee.object.arguments?.[0];
					const arg1 = node.arguments?.[0];
					if (arg0?.type === "Literal" && arg1?.type === "Literal" && arg0.value === arg1.value) {
						context.report({ node, message: "Tautological literal assertion in E2E spec is banned." });
					}
				}
			},
		};
	},
};

export default {
	meta: { name: "anti-slop-e2e" },
	rules: {
		"no-e2e-custom-timeouts": noE2ECustomTimeoutsOrSlow,
		"no-e2e-sleeps": noE2ESleeps,
		"no-is-visible-branching": noIsVisibleBranching,
		"no-swallowed-e2e-errors": noSwallowedErrors,
		"no-tautological-assertions": noTautologicalAssertions,
	},
};
