#!/usr/bin/env bun
import { verifyDisposablePersistence } from "./lib/primitives.mjs";

console.log(JSON.stringify(verifyDisposablePersistence(process.cwd()), null, 2));
