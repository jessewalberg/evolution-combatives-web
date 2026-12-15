#!/usr/bin/env bun
import { changedFilesSinceBase, classifyVerifyMode } from "./lib/primitives.mjs";

const files = changedFilesSinceBase(process.cwd(), process.argv[2] ?? "origin/main", process.argv[3] ?? "HEAD");
console.log(JSON.stringify({ changedCount: files.length, mode: classifyVerifyMode(files) }));
