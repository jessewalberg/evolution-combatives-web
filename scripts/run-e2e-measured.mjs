#!/usr/bin/env bun
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { performance } from "node:perf_hooks";

export async function allocateIsolatedPort(seedPath = process.cwd()) {
	const digest = createHash("sha256").update(seedPath).digest();
	const preferred = 20000 + (digest.readUInt16BE(0) % 35000);
	const tryBind = (port) =>
		new Promise((resolve, reject) => {
			const srv = createServer();
			srv.unref();
			srv.on("error", reject);
			srv.listen(port, "127.0.0.1", () => {
				const addr = srv.address();
				const assigned = typeof addr === "object" && addr ? addr.port : port;
				srv.close(() => resolve(assigned));
			});
		});
	try {
		return await tryBind(preferred);
	} catch {
		return await tryBind(0);
	}
}

export async function runMeasuredSmokeProbe(options) {
	mkdirSync(options.outDir, { recursive: true });
	const startedAt = new Date().toISOString();
	const spans = [];
	let status = 0;
	let observedCommit = "";
	let noTransform = false;
	let failureReason = "";
	if (options.targetUrl) {
		const headers = { Accept: "text/html" };
		if (process.env.CF_ACCESS_CLIENT_ID && process.env.CF_ACCESS_CLIENT_SECRET) {
			headers["CF-Access-Client-Id"] = process.env.CF_ACCESS_CLIENT_ID;
			headers["CF-Access-Client-Secret"] = process.env.CF_ACCESS_CLIENT_SECRET;
		}
		const t0 = performance.now();
		const res = await globalThis.fetch(options.targetUrl, { headers, redirect: "manual" });
		status = res.status;
		observedCommit = res.headers.get("x-commit-sha") ?? res.headers.get("x-app-release") ?? "";
		noTransform = (res.headers.get("cache-control") ?? "").includes("no-transform");
		spans.push({
			durationMs: Math.round(performance.now() - t0),
			event: "http.preview_probe",
			noTransform,
			status,
			ts: new Date().toISOString(),
		});
		if (status < 200 || status >= 400) {
			failureReason = `preview probe returned non-success HTTP status ${status}`;
		} else if (options.expectedCommit && observedCommit !== options.expectedCommit) {
			failureReason = `provenance header mismatch: got '${observedCommit || "missing"}', expected '${options.expectedCommit}'`;
		}
	} else {
		const port = await allocateIsolatedPort();
		spans.push({ allocatedPort: port, event: "local.port_lease_verified", ok: true, ts: startedAt });
	}
	const ok = failureReason === "";
	const finishedAt = new Date().toISOString();
	const report = {
		error: failureReason || null,
		finishedAt,
		noTransform,
		observedCommit,
		ok,
		startedAt,
		status,
		targetUrl: options.targetUrl ?? "local-ephemeral",
	};
	const provenance = {
		chain: options.targetUrl
			? ["browser_or_fetch", "cf_access_gate", "worker_response", "x_commit_sha"]
			: ["local_port_lease", "worktree_isolation"],
		expectedCommit: options.expectedCommit ?? "",
		observedCommit,
		ok,
		recordedAt: finishedAt,
	};
	writeFileSync(join(options.outDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
	writeFileSync(join(options.outDir, "provenance.json"), `${JSON.stringify(provenance, null, 2)}\n`);
	writeFileSync(join(options.outDir, "spans.jsonl"), `${spans.map((s) => JSON.stringify(s)).join("\n")}\n`);
	if (!ok) {
		throw new Error(failureReason);
	}
	return { ok: true, outDir: options.outDir };
}

if (import.meta.main) {
	const outDir = process.env.E2E_ARTIFACT_DIR ?? `/var/tmp/e2e-measured-${Date.now()}`;
	const res = await runMeasuredSmokeProbe({
		expectedCommit: process.env.EXPECTED_COMMIT_SHA,
		outDir,
		targetUrl: process.env.PREVIEW_URL,
	});
	console.log(JSON.stringify(res, null, 2));
}
