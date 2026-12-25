#!/usr/bin/env node
// A stand-in for the zinnector CLI in run.test.mjs: records its argv and whether it saw a token,
// then prints the JSON the test asked for.
import { appendFileSync } from "node:fs";

const args = process.argv.slice(2);
appendFileSync(
  process.env.FAKE_LOG,
  JSON.stringify({
    args,
    token: Boolean(process.env.ZINNECTOR_TOKEN),
    api: process.env.ZINNECTOR_API ?? "",
  }) + "\n",
);
const which = args[1] === "status" ? "FAKE_STATUS" : "FAKE_DEPLOY";
const out = process.env[which];
if (out === undefined || out === "") process.exit(1);
process.stdout.write(out + "\n");
process.exit(Number(process.env[`${which}_CODE`] ?? 0));
