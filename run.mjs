// Zinn Digital Deploy GitHub Action: the step that runs the zinnector CLI (docs/1481 P2-06).
//
// The action is a thin wrapper over the published `zinnector apps deploy` command, so a deploy
// from a workflow behaves exactly like one from a terminal. This file adds what a workflow needs
// on top: it reads the inputs, refuses a half-specified deploy before any network call, checks
// that a NEW release actually went live (the CLI's own wait returns `running` when the timeout
// lapses on the OLD release), writes the step outputs and a job summary, and fails the step
// when the deploy did not land.
//
// No dependencies: it runs on the Node 24 the action installs. The token reaches the CLI only
// through the ZINNECTOR_TOKEN environment variable, never argv, and is never printed.

import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const LIVE = new Set(["running", "sleeping"]);

/** The inputs, read from the INPUT_* variables action.yml sets. */
export function readInputs(env = process.env) {
  const v = (k, d = "") => (env[k] ?? d).trim();
  return {
    token: v("ZINNECTOR_TOKEN"),
    app: v("INPUT_APP"),
    path: v("INPUT_PATH", ".") || ".",
    image: v("INPUT_IMAGE"),
    gitUrl: v("INPUT_GIT_URL"),
    gitRef: v("INPUT_GIT_REF"),
    dockerfile: v("INPUT_DOCKERFILE", "zinn:auto") || "zinn:auto",
    org: v("INPUT_ORG"),
    wait: v("INPUT_WAIT", "true").toLowerCase() !== "false",
    timeout: v("INPUT_TIMEOUT_MINUTES", "20") || "20",
  };
}

/** What is wrong with the inputs, or "" when they describe one deploy. */
export function inputProblem(i) {
  if (!i.token) {
    return "the token input is empty: add a Zinn Digital API key with hosting.deploy.manage as a repository secret and pass it as token: ${{ secrets.ZINN_DEPLOY_TOKEN }}";
  }
  if (i.image && i.gitUrl) return "give image or git-url, not both";
  if ((i.image || i.gitUrl) && !i.app) return "image and git-url deploys need the app input";
  if (!/^\d+$/.test(i.timeout) || Number(i.timeout) < 1) {
    return `timeout-minutes must be a whole number of minutes, got "${i.timeout}"`;
  }
  return "";
}

/** The `zinnector apps deploy` arguments for these inputs. Never carries the token. */
export function deployArgs(i) {
  const args = ["apps", "deploy"];
  if (i.image) args.push(i.app, "--image", i.image);
  else if (i.gitUrl) {
    args.push(i.app, "--git", i.gitUrl, "--dockerfile", i.dockerfile);
    if (i.gitRef) args.push("--ref", i.gitRef);
  } else {
    args.push(i.path, "--dockerfile", i.dockerfile);
    if (i.app) args.push("--app", i.app);
  }
  if (i.org) args.push("--org", i.org);
  if (!i.wait) args.push("--no-wait");
  args.push("--timeout", i.timeout, "--json");
  return args;
}

/** The live address of an app: its first custom domain, else its zinndeploy host. */
export function liveUrl(app) {
  const host = app?.custom_domains?.[0] ?? app?.host;
  return host ? `https://${host}` : "";
}

/**
 * Did the deploy land? `out` is the CLI's JSON: the app after the rollout, or the build when the
 * build did not succeed. `before` is the release live before the deploy (null for a new app).
 * `code` is the CLI's exit code: when a new release fails, the older one keeps serving and the app
 * reads `running`, so only the exit code and `status_detail` say that this deploy failed.
 * -> { ok, reason }
 */
export function verdict(out, before, wait, code = 0) {
  if (!out || typeof out !== "object") return { ok: false, reason: "the CLI printed no result" };
  if (!wait) return { ok: true, reason: "queued (wait is false)" };
  // A build object (no app name) means the build did not succeed.
  if (!("name" in out)) {
    const detail = out.detail ? `: ${out.detail}` : "";
    return { ok: false, reason: `the build ${out.status ?? "did not finish"}${detail}` };
  }
  if (!LIVE.has(out.status)) {
    const detail = out.status_detail ? `: ${out.status_detail}` : "";
    return { ok: false, reason: `the app is ${out.status ?? "in an unknown state"}${detail}` };
  }
  const now = out.current_release ?? 0;
  if (code !== 0 && out.status_detail) return { ok: false, reason: out.status_detail };
  if (before !== null && before !== undefined && now <= before) {
    return {
      ok: false,
      reason: `release ${now} is still the one that was live before (no new release went live in time)`,
    };
  }
  if (code !== 0) return { ok: false, reason: `zinnector exited ${code}` };
  return { ok: true, reason: `release ${now} is ${out.status}` };
}

/** Run the CLI. -> { code, stdout }. stderr (the CLI's human output) streams to the job log. */
export function runCli(bin, args, env = process.env) {
  return new Promise((resolve) => {
    const child = spawn(bin, args, { env, stdio: ["ignore", "pipe", "inherit"] });
    let stdout = "";
    child.stdout.on("data", (c) => (stdout += c));
    child.on("error", (e) => resolve({ code: 127, stdout: "", error: e.message }));
    child.on("close", (code) => resolve({ code: code ?? 1, stdout }));
  });
}

function parse(stdout) {
  try {
    return JSON.parse(stdout);
  } catch {
    return null;
  }
}

function setOutput(name, value) {
  const file = process.env.GITHUB_OUTPUT;
  if (file) appendFileSync(file, `${name}=${String(value ?? "").replace(/[\r\n]/g, " ")}\n`);
}

function summary(lines) {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (file) appendFileSync(file, lines.join("\n") + "\n");
}

export async function main(env = process.env) {
  const i = readInputs(env);
  const bad = inputProblem(i);
  if (bad) {
    console.error(`::error title=Zinn Deploy::${bad}`);
    return 1;
  }
  const bin = env.ZINN_DEPLOY_CLI || "zinnector";
  const childEnv = { ...env };
  if (env.INPUT_API_URL?.trim()) childEnv.ZINNECTOR_API = env.INPUT_API_URL.trim();

  // The release live before, so a rollout that timed out on the old one is not called a success.
  let before = null;
  let knownId = "";
  if (i.app) {
    const s = await runCli(
      bin,
      ["apps", "status", i.app, "--json", ...(i.org ? ["--org", i.org] : [])],
      childEnv,
    );
    const app = s.code === 0 ? parse(s.stdout) : null;
    if (app) {
      before = app.current_release ?? null;
      knownId = app.id ?? "";
    } else if (i.image || i.gitUrl) {
      console.error(`::error title=Zinn Deploy::the app "${i.app}" was not found for this token`);
      return 1;
    }
  }

  const r = await runCli(bin, deployArgs(i), childEnv);
  if (r.error) {
    console.error(`::error title=Zinn Deploy::could not run the zinnector CLI: ${r.error}`);
    return 1;
  }
  const out = parse(r.stdout);
  const v =
    r.code !== 0 && !out
      ? { ok: false, reason: `zinnector exited ${r.code}` }
      : verdict(out, before, i.wait, r.code);
  const appId = out?.name ? out.id : knownId;
  const url = out?.name ? liveUrl(out) : "";
  setOutput("app-id", appId);
  setOutput("url", url);
  setOutput("status", out?.status ?? "");
  setOutput("release", out?.current_release ?? "");
  summary([
    `### Zinn Deploy: ${v.ok ? "deployed" : "failed"}`,
    "",
    `- app: ${out?.name ?? i.app ?? ""}`,
    `- result: ${v.reason}`,
    ...(url ? [`- live: ${url}`] : []),
  ]);
  if (!v.ok) {
    console.error(`::error title=Zinn Deploy::${v.reason}`);
    return 1;
  }
  console.error(`Zinn Deploy: ${v.reason}${url ? ` at ${url}` : ""}`);
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().then((code) => process.exit(code));
}
