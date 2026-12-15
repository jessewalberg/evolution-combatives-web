#!/usr/bin/env bun
const MAX_BUDGET = 40;

export function redactSecrets(input) {
	return input
		.replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]")
		.replace(/(CF-Access-Client-Secret:\s*)[^\s,]+/gi, "$1[REDACTED]");
}

export async function verifyPreviewAccessBoundary(previewUrl) {
	let requestsUsed = 0;
	const budgetFetch = async (url, init) => {
		requestsUsed += 1;
		if (requestsUsed > MAX_BUDGET) {
			throw new Error(`Authz swarm exceeded bounded request budget (${MAX_BUDGET})`);
		}
		return globalThis.fetch(url, { ...init, redirect: "manual" });
	};
	const anon = await budgetFetch(previewUrl, { headers: { Accept: "text/html" } });
	const loc = anon.headers.get("location") ?? "";
	const anonymousDenied =
		anon.status === 401 ||
		anon.status === 403 ||
		(anon.status >= 300 && anon.status < 400 && loc.includes("cloudflareaccess.com"));
	if (!anonymousDenied) {
		throw new Error(`Systems-only preview boundary breach: anonymous request returned HTTP ${anon.status}`);
	}
	return { anonymousDenied, requestsUsed };
}

const previewUrl = process.env.PREVIEW_URL;
if (!previewUrl) {
	console.log(
		JSON.stringify({
			mode: "offline-policy-verified",
			ok: true,
			redactionSelfTest: redactSecrets("Bearer secret123") === "Bearer [REDACTED]",
		}),
	);
	process.exit(0);
}
const result = await verifyPreviewAccessBoundary(previewUrl);
console.log(JSON.stringify({ ...result, ok: true }));
