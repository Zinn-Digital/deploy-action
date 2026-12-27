// Tests for the Deploy to Zinn Digital action step (node --test integrations/github-action/test).
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { deployArgs, inputProblem, liveUrl, main, readInputs, verdict } from "../run.mjs";

const FAKE = fileURLToPath(new URL("./fake-zinnector.mjs", import.meta.url));
chmodSync(FAKE, 0o755);

const base = (over = {}) => ({ ...readInputs({ ZINNECTOR_TOKEN: "zdk_x" }), ...over });

test("readInputs applies the defaults", () => {
  const i = readInputs({ ZINNECTOR_TOKEN: " t " });
  assert.equal(i.token, "t");
  assert.equal(i.path, ".");
  assert.equal(i.dockerfile, "zinn:auto");
  assert.equal(i.wait, true);
  assert.equal(i.timeout, "20");
  assert.equal(readInputs({ INPUT_WAIT: "FALSE" }).wait, false);
});

test("inputProblem refuses a half-specified deploy", () => {
  assert.match(inputProblem(base({ token: "" })), /token input is empty/);
  assert.match(inputProblem(base({ image: "a", gitUrl: "b", app: "x" })), /not both/);
  assert.match(inputProblem(base({ image: "nginx:1" })), /need the app input/);
  assert.match(inputProblem(base({ gitUrl: "https://g" })), /need the app input/);
  assert.match(inputProblem(base({ timeout: "ten" })), /whole number/);
  assert.match(inputProblem(base({ timeout: "0" })), /whole number/);
  assert.equal(inputProblem(base()), "");
  assert.equal(inputProblem(base({ image: "nginx:1", app: "web" })), "");
});

test("deployArgs builds one command per mode and never carries the token", () => {
  assert.deepEqual(deployArgs(base({ app: "web" })), [
    "apps",
    "deploy",
    ".",
    "--dockerfile",
    "zinn:auto",
    "--app",
    "web",
    "--timeout",
    "20",
    "--json",
  ]);
  assert.deepEqual(deployArgs(base({ app: "web", image: "nginx:1", org: "o1" })), [
    "apps",
    "deploy",
    "web",
    "--image",
    "nginx:1",
    "--org",
    "o1",
    "--timeout",
    "20",
    "--json",
  ]);
  assert.deepEqual(
    deployArgs(base({ app: "web", gitUrl: "https://g", gitRef: "main", wait: false })),
    [
      "apps",
      "deploy",
      "web",
      "--git",
      "https://g",
      "--dockerfile",
      "zinn:auto",
      "--ref",
      "main",
      "--no-wait",
      "--timeout",
      "20",
      "--json",
    ],
  );
  assert.ok(!deployArgs(base({ app: "web" })).includes("zdk_x"));
});

test("liveUrl prefers the first custom domain", () => {
  assert.equal(liveUrl({ host: "a.zinndeploy.app" }), "https://a.zinndeploy.app");
  assert.equal(liveUrl({ host: "a.zinndeploy.app", custom_domains: ["x.com"] }), "https://x.com");
  assert.equal(liveUrl({}), "");
});

test("verdict: only a NEW release that is running or sleeping is a success", () => {
  const app = (status, current_release) => ({ name: "web", status, current_release });
  assert.equal(verdict(app("running", 5), 4, true).ok, true);
  assert.equal(verdict(app("sleeping", 1), null, true).ok, true);
  assert.equal(verdict(app("running", 4), 4, true).ok, false, "old release still live = timed out");
  assert.equal(verdict(app("failed", 5), 4, true).ok, false);
  assert.match(
    verdict({ id: "b", number: 3, status: "failed", detail: "npm ci" }, 4, true).reason,
    /build failed: npm ci/,
  );
  assert.equal(verdict({ id: "b", status: "queued" }, 4, false).ok, true);
  assert.equal(verdict(null, 4, true).ok, false);
  // Release 5 did not start; release 4 still serves, so the app itself reads running.
  const kept = { ...app("running", 4), status_detail: "Release 5 did not start (exit 1)." };
  assert.deepEqual(verdict(kept, 4, true, 1), { ok: false, reason: kept.status_detail });
  assert.equal(verdict(kept, null, true, 1).ok, false, "also when the old release is unknown");
  assert.equal(verdict(app("running", 4), null, true, 1).ok, false);
});

function harness(env) {
  const dir = mkdtempSync(join(tmpdir(), "zinn-action-"));
  const files = {
    FAKE_LOG: join(dir, "log"),
    GITHUB_OUTPUT: join(dir, "out"),
    GITHUB_STEP_SUMMARY: join(dir, "sum"),
  };
  for (const f of Object.values(files)) writeFileSync(f, "");
  const full = {
    PATH: process.env.PATH,
    ZINN_DEPLOY_CLI: FAKE,
    ZINNECTOR_TOKEN: "zdk_secret",
    ...files,
    ...env,
  };
  const saved = {
    GITHUB_OUTPUT: process.env.GITHUB_OUTPUT,
    GITHUB_STEP_SUMMARY: process.env.GITHUB_STEP_SUMMARY,
  };
  process.env.GITHUB_OUTPUT = files.GITHUB_OUTPUT;
  process.env.GITHUB_STEP_SUMMARY = files.GITHUB_STEP_SUMMARY;
  return {
    run: async () => {
      try {
        return await main(full);
      } finally {
        for (const [k, v] of Object.entries(saved)) {
          if (v === undefined) delete process.env[k];
          else process.env[k] = v;
        }
      }
    },
    calls: () =>
      readFileSync(files.FAKE_LOG, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l)),
    output: () => readFileSync(files.GITHUB_OUTPUT, "utf8"),
    summary: () => readFileSync(files.GITHUB_STEP_SUMMARY, "utf8"),
  };
}

test("main: a folder deploy that rolls out a new release passes and sets the outputs", async () => {
  const h = harness({
    INPUT_APP: "web",
    INPUT_API_URL: "https://api.example.test",
    FAKE_STATUS: JSON.stringify({ id: "A1", name: "web", status: "running", current_release: 7 }),
    FAKE_DEPLOY: JSON.stringify({
      id: "A1",
      name: "web",
      status: "running",
      current_release: 8,
      host: "web-1.zinndeploy.app",
    }),
  });
  assert.equal(await h.run(), 0);
  const calls = h.calls();
  assert.deepEqual(calls[0].args.slice(0, 3), ["apps", "status", "web"]);
  assert.deepEqual(calls[1].args.slice(0, 3), ["apps", "deploy", "."]);
  assert.ok(
    calls.every((c) => c.token),
    "the token reaches the CLI by environment",
  );
  assert.ok(
    calls.every((c) => !c.args.includes("zdk_secret")),
    "never by argv",
  );
  assert.equal(calls[1].api, "https://api.example.test");
  assert.match(
    h.output(),
    /app-id=A1\nurl=https:\/\/web-1\.zinndeploy\.app\nstatus=running\nrelease=8/,
  );
  assert.match(h.summary(), /deployed/);
  assert.ok(!h.summary().includes("zdk_secret"));
});

test("main: a rollout still on the old release fails the step", async () => {
  const same = JSON.stringify({ id: "A1", name: "web", status: "running", current_release: 7 });
  const h = harness({ INPUT_APP: "web", FAKE_STATUS: same, FAKE_DEPLOY: same });
  assert.equal(await h.run(), 1);
  assert.match(h.summary(), /failed/);
});

test("main: a failed build fails the step even when the CLI exits 0", async () => {
  const h = harness({
    INPUT_APP: "web",
    FAKE_STATUS: JSON.stringify({ id: "A1", name: "web", status: "running", current_release: 7 }),
    FAKE_DEPLOY: JSON.stringify({
      id: "B1",
      number: 9,
      status: "failed",
      detail: "no start command",
    }),
  });
  assert.equal(await h.run(), 1);
  assert.match(h.output(), /app-id=A1/);
  assert.match(h.summary(), /no start command/);
});

test("main: an image deploy to an app the token cannot see stops before deploying", async () => {
  const h = harness({ INPUT_APP: "nope", INPUT_IMAGE: "nginx:1", FAKE_STATUS: "" });
  assert.equal(await h.run(), 1);
  assert.equal(h.calls().length, 1, "no deploy call was made");
});

test("main: a first folder deploy (no app yet) creates and passes", async () => {
  const h = harness({
    FAKE_DEPLOY: JSON.stringify({
      id: "N1",
      name: "site",
      status: "running",
      current_release: 1,
      host: "site.zinndeploy.app",
    }),
  });
  assert.equal(await h.run(), 0);
  assert.equal(h.calls().length, 1, "no status call without an app");
});

test("main: an empty token fails with a clear message and runs nothing", async () => {
  const h = harness({ ZINNECTOR_TOKEN: "" });
  assert.equal(await h.run(), 1);
  assert.equal(h.calls().length, 0);
});
