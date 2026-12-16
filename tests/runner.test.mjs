import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { EventEmitter, getEventListeners } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";

const { buildPiChildArgsForTest, clampOutputForTest, runPiChild } = await import("../lib/runner.ts");

const execFileAsync = promisify(execFile);

const launchPlan = {
  command: "pi",
  argsPrefix: [],
  envPatch: {},
  source: "configured",
  confidence: "configured",
  shell: false,
  warnings: [],
};

async function makeRunRoot(t) {
  const runRoot = await mkdtemp(path.join(tmpdir(), "pi-bridge-runner-"));
  t.after(() => rm(runRoot, { recursive: true, force: true }));
  return runRoot;
}

// A throwaway repository with one committed file, so the context file can be checked against real
// `git` output instead of a fixture.
async function makeContextRepo(t, { commit = true, files = {} } = {}) {
  const repo = await mkdtemp(path.join(tmpdir(), "pi-bridge-context-repo-"));
  const runRoot = await makeRunRoot(t);
  t.after(() => rm(repo, { recursive: true, force: true }));
  const git = async (...args) => (await execFileAsync("git", args, { cwd: repo })).stdout.trim();
  await git("init", "--quiet");
  await git("config", "user.email", "bridge@example.test");
  await git("config", "user.name", "Bridge Test");
  await writeFile(path.join(repo, "app.ts"), "export const value = 1;\n", "utf8");
  for (const [name, content] of Object.entries(files)) {
    await writeFile(path.join(repo, name), content, "utf8");
  }
  await git("add", "--all");
  if (commit) await git("commit", "--quiet", "--message", "initial");
  return { repo, runRoot, git };
}

async function buildContextFile(repo, runRoot) {
  const child = new EventEmitter();
  const result = await runPiChild({ task: "Review." }, { cwd: repo }, undefined, undefined, {
    runRoot,
    launchPlan,
    spawn: () => {
      queueMicrotask(() => child.emit("close", 0, null));
      return child;
    },
  });
  assert.equal(result.details.exitCode, 0);
  return readFile(result.details.contextFile, "utf8");
}

function fencedSection(content, heading) {
  const block = content.split(`${heading}:\n\`\`\`text\n`)[1];
  assert.ok(block, `the context file has no ${heading} section`);
  return block.split("\n```")[0];
}

function signals(kill) {
  return kill.mock.calls.map((call) => call.arguments);
}

async function waitUntil(condition) {
  while (!condition()) await new Promise((resolve) => setImmediate(resolve));
}

// A real detached child keeps a ref'd process handle, so the unref'd SIGKILL grace timer still
// fires. The EventEmitter doubles below hold no handle, so hold the loop open for them.
function holdEventLoop(t) {
  const timer = setInterval(() => {}, 50);
  t.after(() => clearInterval(timer));
}

async function runWithOutput(t, streams) {
  const runRoot = await makeRunRoot(t);
  const child = new EventEmitter();
  child.kill = () => true;
  for (const [name] of streams) child[name] ??= new EventEmitter();
  const result = await runPiChild({ task: "Review." }, { cwd: runRoot }, undefined, undefined, {
    runRoot,
    launchPlan,
    spawn: () => {
      queueMicrotask(() => {
        for (const [name, chunk] of streams) child[name].emit("data", chunk);
        child.emit("close", 0, null);
      });
      return child;
    },
  });
  assert.equal(result.details.exitCode, 0);
  assert.equal(await readFile(result.details.outputFile, "utf8"), result.text);
  return result.text;
}

test("split UTF-8 is decoded independently on stdout and stderr", async (t) => {
  const out = Buffer.from("日本語");
  const err = Buffer.from("🧪確認");
  const text = await runWithOutput(t, [
    ["stdout", out.subarray(0, 1)],
    ["stderr", err.subarray(0, 2)],
    ["stdout", out.subarray(1)],
    ["stderr", err.subarray(2, 3)],
    ["stderr", err.subarray(3)],
  ]);
  assert.equal(text, "日本語\n🧪確認");
});

test("a child with only stderr flushes an unfinished UTF-8 sequence", async (t) => {
  const partial = Buffer.from("界").subarray(0, 2);
  const text = await runWithOutput(t, [["stderr", "incomplete: "], ["stderr", partial]]);
  assert.equal(text, "incomplete: \uFFFD");
});

test("a child with only stdout retains the bounded tail and truncation marker", async (t) => {
  const limit = 50 * 1024;
  const bytes = Buffer.from("界".repeat(2 * limit));
  const text = await runWithOutput(t, [
    ["stdout", "discarded prefix"],
    ["stdout", bytes.subarray(0, 1)],
    ["stdout", bytes.subarray(1)],
  ]);
  assert.equal(text, `${"界".repeat(limit)}\n\n[output truncated]`);
});

test("the output clamp cuts on a code-point boundary instead of splitting a surrogate pair", () => {
  const limit = 16_000;
  // The emoji starts at index 1, so index 15,999 is its high surrogate and a plain cut would leave
  // a lone surrogate before the marker.
  const value = `a${"😀".repeat(limit)}`;
  const text = clampOutputForTest(value, limit);
  const clamped = text.slice(0, -"\n\n[output truncated]".length);
  assert.ok(text.endsWith("\n\n[output truncated]"), "the truncation marker is kept");
  assert.equal(clamped, value.slice(0, limit - 1));
  assert.equal(clamped.length, limit - 1);
  const last = clamped.charCodeAt(clamped.length - 1);
  assert.ok(last < 0xd800 || last > 0xdbff, "the clamped text does not end with a lone surrogate");
  assert.ok(clamped.length <= limit, "the clamped text stays within the limit");
  assert.equal(Buffer.from(clamped, "utf8").toString("utf8"), clamped);
});

test("the output clamp leaves a value exactly at the limit untouched", () => {
  const limit = 4_000;
  const value = "界".repeat(limit);
  assert.equal(value.length, limit);
  assert.equal(clampOutputForTest(value, limit), value);
  assert.equal(clampOutputForTest(value, limit + 1), value);
});

test("the output clamp leaves a value below the limit untouched", () => {
  const value = "日本語 🧪 and text";
  assert.equal(clampOutputForTest(value, 4_000), value);
  assert.equal(clampOutputForTest(""), "");
});

test("child Pi arguments disable recursive gstack resources and carry model/tools", () => {
  const args = buildPiChildArgsForTest(
    {
      task: "Review the branch.",
      mode: "review",
      model: "openai-codex/gpt-5-codex",
      thinking: "high",
    },
    { contextFile: "context.md", taskFile: "task.md", systemFile: "system.md" },
    "openai-codex/gpt-5-codex",
    "read,bash,grep,find,ls",
  );

  assert.ok(args.includes("--no-session"));
  assert.ok(args.includes("--no-skills"));
  assert.ok(args.includes("--no-prompt-templates"));
  assert.deepEqual(args.slice(-4), ["-p", "@context.md", "@task.md", "Complete the attached gstack child task and return only the requested markdown report."]);
});

for (const staged of [true, false]) {
  test(`${staged ? "a staged" : "an unstaged"} tracked change is summarized in the child context diff stat`, async (t) => {
    const { repo, runRoot, git } = await makeContextRepo(t);
    await writeFile(path.join(repo, "app.ts"), "export const value = 2;\n", "utf8");
    if (staged) await git("add", "app.ts");
    const status = await git("status", "--short");
    const branch = await git("branch", "--show-current");

    const content = await buildContextFile(repo, runRoot);

    assert.match(fencedSection(content, "Diff stat"), /app\.ts/u);
    assert.equal(fencedSection(content, "Status"), status);
    assert.equal(content.match(/^Branch: (.*)$/mu)[1], branch);
    // The bridge only inspects the repository, so the parent's git state must survive the run.
    assert.equal(await git("status", "--short"), status);
  });
}

test("a repository without a commit keeps its usable diff stat instead of a git error", async (t) => {
  const { repo, runRoot, git } = await makeContextRepo(t, { commit: false });
  const staged = await git("status", "--short");
  await writeFile(path.join(repo, "app.ts"), "export const value = 2;\n", "utf8");

  const content = await buildContextFile(repo, runRoot);

  const block = fencedSection(content, "Diff stat");
  assert.match(block, /app\.ts/u);
  assert.doesNotMatch(block, /fatal:/u);
  assert.equal(fencedSection(content, "Status"), await git("status", "--short"));
  assert.notEqual(fencedSection(content, "Status"), staged);
});

test("a tracked file named HEAD does not make the diff revision ambiguous", async (t) => {
  const { repo, runRoot, git } = await makeContextRepo(t, { files: { HEAD: "not a revision\n" } });
  await writeFile(path.join(repo, "app.ts"), "export const value = 2;\n", "utf8");
  await git("add", "app.ts");

  const content = await buildContextFile(repo, runRoot);

  const block = fencedSection(content, "Diff stat");
  assert.match(block, /app\.ts/u);
  assert.doesNotMatch(block, /fatal:/u);
});

for (const when of ["before the run", "during artifact preparation", "in the startup update"]) {
  test(`abort ${when} prevents Pi child spawn`, async (t) => {
    const runRoot = await makeRunRoot(t);
    const controller = new AbortController();
    const spawn = t.mock.fn(() => { throw new Error("unexpected spawn"); });
    if (when === "before the run") controller.abort();
    const onUpdate = when === "in the startup update" ? () => controller.abort() : undefined;

    const pending = runPiChild({ task: "Review." }, { cwd: runRoot }, controller.signal, onUpdate, {
      runRoot,
      launchPlan,
      spawn,
    });
    // The run has reached its first await (mkdir) but cannot have spawned yet.
    if (when === "during artifact preparation") controller.abort();

    const result = await pending;
    assert.equal(spawn.mock.callCount(), 0);
    assert.match(result.text, /^Pi child aborted\./);
    assert.equal(await readFile(result.details.outputFile, "utf8"), result.text);
  });
}

test("abort after spawn terminates the Pi child and removes the abort listener", async (t) => {
  holdEventLoop(t);
  const runRoot = await makeRunRoot(t);
  const controller = new AbortController();
  const child = new EventEmitter();
  child.kill = t.mock.fn(() => true);

  const result = await runPiChild({ task: "Review." }, { cwd: runRoot }, controller.signal, undefined, {
    runRoot,
    launchPlan,
    terminateGraceMs: 5,
    spawn: () => {
      // Run after the spawner returns and the runner installs the listener.
      queueMicrotask(() => controller.abort());
      return child;
    },
  });

  // The child never closes, so the grace window escalates past the single SIGTERM.
  assert.deepEqual(signals(child.kill), [["SIGTERM"], ["SIGKILL"]]);
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);
  assert.match(result.text, /^Pi child aborted\./);
  assert.equal(result.details.exitCode, null);
  assert.equal(await readFile(result.details.outputFile, "utf8"), result.text);
});

test("abort does not escalate when the Pi child closes inside the grace window", async (t) => {
  const runRoot = await makeRunRoot(t);
  const controller = new AbortController();
  const child = new EventEmitter();
  child.kill = t.mock.fn(() => true);

  const result = await runPiChild({ task: "Review." }, { cwd: runRoot }, controller.signal, undefined, {
    runRoot,
    launchPlan,
    terminateGraceMs: 5,
    spawn: () => {
      queueMicrotask(() => {
        controller.abort();
        queueMicrotask(() => child.emit("close", null, "SIGTERM"));
      });
      return child;
    },
  });

  assert.deepEqual(signals(child.kill), [["SIGTERM"]]);
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);
  assert.match(result.text, /^Pi child aborted\./);
  assert.equal(result.details.exitCode, null);
  assert.equal(await readFile(result.details.outputFile, "utf8"), result.text);
  // A cleared grace timer cannot fire late and signal an already closed child.
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.deepEqual(signals(child.kill), [["SIGTERM"]]);
});

test("a timed-out Pi child that ignores SIGTERM is SIGKILLed after the grace window", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  holdEventLoop(t);
  const runRoot = await makeRunRoot(t);
  const child = new EventEmitter();
  child.kill = t.mock.fn(() => true);
  let spawned = 0;

  // No terminateGraceMs: the shipped default grace window must escalate on its own.
  const pending = runPiChild({ task: "Review.", timeoutMs: 1000 }, { cwd: runRoot }, undefined, undefined, {
    runRoot,
    launchPlan,
    spawn: () => {
      spawned += 1;
      return child;
    },
  });
  await waitUntil(() => spawned > 0);

  t.mock.timers.tick(999);
  assert.deepEqual(signals(child.kill), []);
  t.mock.timers.tick(1);
  assert.deepEqual(signals(child.kill), [["SIGTERM"]]);
  t.mock.timers.tick(2499);
  assert.deepEqual(signals(child.kill), [["SIGTERM"]]);
  t.mock.timers.tick(1);
  assert.deepEqual(signals(child.kill), [["SIGTERM"], ["SIGKILL"]]);

  const result = await pending;
  assert.equal(result.text, "Pi child timed out or was terminated after 1000ms.\n\n(no output)");
  assert.equal(result.details.exitCode, null);
  assert.equal(await readFile(result.details.outputFile, "utf8"), result.text);
});

test("a timed-out Pi child that closes inside the grace window is not SIGKILLed", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  holdEventLoop(t);
  const runRoot = await makeRunRoot(t);
  const child = new EventEmitter();
  child.kill = t.mock.fn(() => true);
  let spawned = 0;

  const pending = runPiChild({ task: "Review.", timeoutMs: 1000 }, { cwd: runRoot }, undefined, undefined, {
    runRoot,
    launchPlan,
    spawn: () => {
      spawned += 1;
      return child;
    },
  });
  await waitUntil(() => spawned > 0);

  t.mock.timers.tick(1000);
  assert.deepEqual(signals(child.kill), [["SIGTERM"]]);
  child.emit("close", null, "SIGTERM");
  t.mock.timers.tick(60_000);
  assert.deepEqual(signals(child.kill), [["SIGTERM"]]);

  const result = await pending;
  assert.equal(result.text, "Pi child timed out or was terminated after 1000ms.\n\n(no output)");
  assert.equal(result.details.exitCode, null);
  assert.equal(await readFile(result.details.outputFile, "utf8"), result.text);
});

test("stop timers are unref'd so a stopped run cannot hold the event loop open", async (t) => {
  holdEventLoop(t);
  const runRoot = await makeRunRoot(t);
  const controller = new AbortController();
  const child = new EventEmitter();
  child.kill = t.mock.fn(() => true);
  const realSetTimeout = globalThis.setTimeout;
  const armed = [];
  let recording = false;
  globalThis.setTimeout = (...args) => {
    const timer = realSetTimeout(...args);
    if (recording) armed.push(timer);
    return timer;
  };
  t.after(() => {
    globalThis.setTimeout = realSetTimeout;
  });

  await runPiChild({ task: "Review." }, { cwd: runRoot }, controller.signal, undefined, {
    runRoot,
    launchPlan,
    terminateGraceMs: 5,
    spawn: () => {
      recording = true;
      queueMicrotask(() => controller.abort());
      return child;
    },
  });

  // The timeout timer and the SIGKILL grace timer are the only timers armed after spawn.
  assert.equal(armed.length, 2);
  for (const timer of armed) assert.equal(timer.hasRef(), false);
});
