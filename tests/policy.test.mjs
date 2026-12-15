import assert from "node:assert/strict";
import test from "node:test";

const { directModelCli, directModelCliReason, mutatingShellCommand } = await import("../lib/policy.ts");

test("detects direct Codex invocations and availability probes", () => {
  assert.equal(directModelCli("codex review --all"), "codex");
  assert.equal(directModelCli("codex >/dev/null"), "codex");
  assert.equal(directModelCli("command -v codex >/dev/null"), "codex");
  assert.equal(directModelCli("_gstack_timeout 300 codex exec \"review\""), "codex");
  assert.equal(directModelCli("claude -p \"review\""), "claude");
  assert.match(directModelCliReason("codex exec prompt") ?? "", /gstack_pi_agent/u);
});

test("does not block ordinary repository inspection", () => {
  assert.equal(directModelCli("git diff --stat"), undefined);
  assert.equal(directModelCli("grep -R codex docs"), undefined);
});

test("detects direct model CLI invocations inside shell wrappers", () => {
  assert.equal(directModelCli("bash -lc \"codex exec hello\""), "codex");
  assert.equal(directModelCli("bash -lc 'codex review'"), "codex");
  assert.equal(directModelCli("env A=1 bash -lc 'codex exec hello'"), "codex");
  assert.equal(directModelCli("command bash -c 'codex review'"), "codex");
  assert.equal(directModelCli("sh -c \"codex exec hi\""), "codex");
  assert.equal(directModelCli("powershell -Command \"codex exec hi\""), "codex");
  assert.equal(directModelCli("pwsh -c \"gemini --print hi\""), "gemini");
  assert.equal(directModelCli("cmd /c \"claude --print hi\""), "claude");
});

test("detects nested, multi-line, and chained wrapped model CLI invocations", () => {
  assert.equal(directModelCli("bash -lc \"pwsh -c 'codex exec hi'\""), "codex");
  const slash = String.fromCharCode(92);
  for (const innerEscapeCount of [1, 3]) {
    assert.equal(
      directModelCli(`bash -c 'bash -c ${slash}\"echo ${slash.repeat(innerEscapeCount)}\"ok${slash.repeat(innerEscapeCount)}\"; codex${slash}\"'`),
      "codex",
    );
  }
  assert.equal(directModelCli("bash -lc \"echo hi && codex exec hi\""), "codex");
  assert.equal(directModelCli("bash -lc \"echo hi\ncodex exec hi\""), "codex");
  assert.equal(directModelCli("bash -lc \"echo hi\r\ncodex exec hi\""), "codex");
  assert.equal(directModelCli("cmd /c \"echo hi & codex exec hi\""), "codex");
  assert.equal(directModelCli("bash -c 'co'dex"), "codex");
});

test("wrapped shell inspection commands stay allowed", () => {
  assert.equal(directModelCli("bash -lc \"grep -R codex docs\""), undefined);
  assert.equal(directModelCli("bash -lc \"git diff --stat\""), undefined);
  assert.equal(directModelCli("grep -F 'bash -c \\\"codex\\\"' README.md"), undefined);
  assert.equal(directModelCli('This documentation example runs bash -c "codex exec hi"'), undefined);
});

test("detects model CLI launches through package runners", () => {
  assert.equal(directModelCli("npx codex exec \"review this\""), "codex");
  assert.equal(directModelCli("bunx claude -p \"hi\""), "claude");
  assert.equal(directModelCli("pnpm dlx gemini --version"), "gemini");
  assert.equal(directModelCli("yarn dlx codex review"), "codex");
  assert.equal(directModelCli("pnpm exec codex exec \"review\""), "codex");
  assert.equal(directModelCli("yarn exec claude --print hi"), "claude");
  assert.equal(directModelCli("npx --yes codex exec \"review\""), "codex");
  assert.equal(directModelCli("bash -lc \"npx codex exec hi\""), "codex");
  assert.match(directModelCliReason("npx codex exec \"review this\"") ?? "", /gstack_pi_agent/u);
  assert.match(directModelCliReason("bunx claude -p hi") ?? "", /gstack_pi_review/u);
});

test("detects bare package-runner launches with no further flags", () => {
  assert.equal(directModelCli("npx codex"), "codex");
  assert.equal(directModelCli("bunx claude"), "claude");
  assert.equal(directModelCli("pnpm dlx gemini"), "gemini");
  assert.equal(directModelCli("yarn dlx codex"), "codex");
  assert.equal(directModelCli("dlx codex"), "codex");
  assert.equal(directModelCli("pnpm exec codex"), "codex");
  assert.equal(directModelCli("npx --yes codex"), "codex");
  assert.equal(directModelCli("npx codex >/dev/null"), "codex");
  assert.equal(directModelCli("echo hi && npx codex"), "codex");
  assert.equal(directModelCli("bash -lc \"npx codex\""), "codex");
});

test("package-runner commands that do not launch a model CLI stay allowed", () => {
  assert.equal(directModelCli("npx prettier --check ."), undefined);
  assert.equal(directModelCli("pnpm exec tsc --noEmit"), undefined);
  assert.equal(directModelCli("bunx eslint ."), undefined);
  assert.equal(directModelCli("yarn dlx prettier --write ."), undefined);
  assert.equal(directModelCli("npx --yes prettier --check codex"), undefined);
  assert.equal(directModelCli("bash -lc \"npx prettier --check .\""), undefined);
});

test("a long package-runner option run does not stall the matcher", () => {
  // The option token in front of the package name must stay unambiguous
  // (`-\S+`, not `--?\S+`), or every extra option doubles the backtracking.
  assert.equal(directModelCli(`npx ${"--flag ".repeat(200)}tail`), undefined);
  assert.equal(directModelCli(`npx ${"--flag ".repeat(200)}codex`), "codex");
});

test("classifies common read-only child mutations", () => {
  assert.equal(mutatingShellCommand("git status --short"), undefined);
  assert.equal(mutatingShellCommand("git reset --hard HEAD"), "git mutation");
  assert.equal(mutatingShellCommand("printf test > output.txt"), "shell redirection");
  assert.equal(mutatingShellCommand("npm install"), "package mutation");
});

test("does not treat md inside filenames or argument values as a mutation", () => {
  assert.equal(mutatingShellCommand("ls docs/*.md"), undefined);
  assert.equal(mutatingShellCommand("cat README.md"), undefined);
  assert.equal(mutatingShellCommand("ls *.md"), undefined);
  assert.equal(mutatingShellCommand("git log --grep md"), undefined);
  assert.equal(mutatingShellCommand("rg -e md docs"), undefined);
});

test("still detects the Windows md alias and mkdir as filesystem mutations", () => {
  assert.equal(mutatingShellCommand("md newdir"), "filesystem mutation");
  assert.equal(mutatingShellCommand("mkdir newdir"), "filesystem mutation");
  assert.equal(mutatingShellCommand("md docs/new"), "filesystem mutation");
  assert.equal(mutatingShellCommand("echo ok && md docs/new"), "filesystem mutation");
});

test("does not treat delete words inside quoted arguments or filenames as a delete command", () => {
  assert.equal(mutatingShellCommand('rg -n "rm -rf" docs/'), undefined);
  assert.equal(mutatingShellCommand("git log --grep del"), undefined);
  assert.equal(mutatingShellCommand("rg erase src/"), undefined);
  assert.equal(mutatingShellCommand('git grep "rm "'), undefined);
  assert.equal(mutatingShellCommand('rg --glob "del*.ts" src'), undefined);
  assert.equal(mutatingShellCommand("cat docs/rmdir-notes.txt"), undefined);
  assert.equal(mutatingShellCommand("ls erase.log"), undefined);
});

test("still detects delete commands at command positions and inside shell wrappers", () => {
  assert.equal(mutatingShellCommand("rm -rf build"), "delete command");
  assert.equal(mutatingShellCommand("rmdir old"), "delete command");
  assert.equal(mutatingShellCommand("del file.txt"), "delete command");
  assert.equal(mutatingShellCommand("erase file.txt"), "delete command");
  assert.equal(mutatingShellCommand("ls; rm a"), "delete command");
  assert.equal(mutatingShellCommand("mkdir y && rm a"), "delete command");
  assert.equal(mutatingShellCommand("echo ok\nrm a"), "delete command");
  assert.equal(mutatingShellCommand('powershell -c "rm x"'), "delete command");
  assert.equal(mutatingShellCommand("bash -lc 'rm -rf build'"), "delete command");
  assert.equal(mutatingShellCommand('cmd /c "del file.txt"'), "delete command");
});

test("does not treat arrow text in quoted arguments as redirection", () => {
  assert.equal(mutatingShellCommand('git log --oneline --grep "->"'), undefined);
  assert.equal(mutatingShellCommand('rg "=>" src/'), undefined);
  assert.equal(mutatingShellCommand("git diff | grep -- '-->'"), undefined);
  assert.equal(mutatingShellCommand('rg "<div>" src/'), undefined);
  assert.equal(mutatingShellCommand("git log -S 'a > b'"), undefined);
  assert.equal(mutatingShellCommand('git log --format="%h -> %s" -1'), undefined);
});

test("does not treat unquoted arrow shapes as redirection", () => {
  assert.equal(mutatingShellCommand("git log --format=%h->%s"), undefined);
  assert.equal(mutatingShellCommand("rg a=>b src"), undefined);
  assert.equal(mutatingShellCommand("grep -- --> README.txt"), undefined);
  assert.equal(mutatingShellCommand("rg a>=b src"), undefined);
  assert.equal(mutatingShellCommand("rg a<>b src"), undefined);
});

test("blocks tee and dd file writes at command positions", () => {
  assert.equal(mutatingShellCommand("tee notes.md"), "filesystem mutation");
  assert.equal(mutatingShellCommand("tee out.txt"), "filesystem mutation");
  assert.equal(mutatingShellCommand("echo hi | tee out.txt"), "filesystem mutation");
  assert.equal(mutatingShellCommand("echo hi | tee -a out.txt"), "filesystem mutation");
  assert.equal(mutatingShellCommand("tee -a out.txt"), "filesystem mutation");
  assert.equal(mutatingShellCommand("tee -i out.txt"), "filesystem mutation");
  assert.equal(mutatingShellCommand("cat a |tee out.txt"), "filesystem mutation");
  assert.equal(mutatingShellCommand("echo ok; tee out.txt"), "filesystem mutation");
  assert.equal(mutatingShellCommand("echo ok && tee out.txt"), "filesystem mutation");
  assert.equal(mutatingShellCommand("echo ok\ntee out.txt"), "filesystem mutation");
  assert.equal(mutatingShellCommand("dd if=a of=b"), "filesystem mutation");
  assert.equal(mutatingShellCommand("dd of=notes.md"), "filesystem mutation");
  assert.equal(mutatingShellCommand("dd if=/dev/zero of=disk.img bs=1M count=1"), "filesystem mutation");
  assert.equal(mutatingShellCommand("echo ok; dd if=a of=b"), "filesystem mutation");
  assert.equal(mutatingShellCommand("echo ok && dd of=b"), "filesystem mutation");
});

test("does not treat tee or dd inside quoted prose or argument values as a mutation", () => {
  assert.equal(mutatingShellCommand("git log --grep tee"), undefined);
  assert.equal(mutatingShellCommand('git log --grep "tee"'), undefined);
  assert.equal(mutatingShellCommand('git grep "tee out.txt"'), undefined);
  assert.equal(mutatingShellCommand("rg -e dd docs"), undefined);
  assert.equal(mutatingShellCommand('rg -n "dd of=" docs/'), undefined);
  assert.equal(mutatingShellCommand("cat docs/tee-notes.txt"), undefined);
  assert.equal(mutatingShellCommand("ls dd.log"), undefined);
  assert.equal(mutatingShellCommand("dd if=a"), undefined);
  assert.equal(mutatingShellCommand("dd --help"), undefined);
  // A command separator inside quoted prose does not make the words a
  // command, so quoted spans are blanked before these two rules run.
  assert.equal(mutatingShellCommand('git log --grep "fix; tee notes"'), undefined);
  assert.equal(mutatingShellCommand('git log --grep "fix; dd of=notes"'), undefined);
});

test("blocks tee and dd writes whose arguments are quoted", () => {
  assert.equal(mutatingShellCommand('tee "out file.txt"'), "filesystem mutation");
  assert.equal(mutatingShellCommand('echo hi | tee -a "out file.txt"'), "filesystem mutation");
  assert.equal(mutatingShellCommand('dd if=a of="b c"'), "filesystem mutation");
});

test("still detects every shell redirect form", () => {
  assert.equal(mutatingShellCommand("rg foo > out.txt"), "shell redirection");
  assert.equal(mutatingShellCommand("rg foo >> out.txt"), "shell redirection");
  assert.equal(mutatingShellCommand("rg foo 2> err.txt"), "shell redirection");
  assert.equal(mutatingShellCommand("rg foo 2>> err.txt"), "shell redirection");
  assert.equal(mutatingShellCommand("rg foo &> log"), "shell redirection");
  assert.equal(mutatingShellCommand("rg foo &>> log"), "shell redirection");
  assert.equal(mutatingShellCommand("rg foo >| out.txt"), "shell redirection");
  assert.equal(mutatingShellCommand("rg foo | tee x > y"), "shell redirection");
  assert.equal(mutatingShellCommand("rg foo>out.txt"), "shell redirection");
  assert.equal(mutatingShellCommand("rg foo 2>&1"), "shell redirection");
  assert.equal(mutatingShellCommand("> out.txt"), "shell redirection");
  assert.equal(mutatingShellCommand("echo ok; > out.txt"), "shell redirection");
  assert.equal(mutatingShellCommand("echo ok && > out.txt"), "shell redirection");
  assert.equal(mutatingShellCommand("echo ok\n> out.txt"), "shell redirection");
  assert.equal(mutatingShellCommand('git log --grep "->" > out.txt'), "shell redirection");
});

test("detects git mutations after global options and stash subcommands", () => {
  assert.equal(mutatingShellCommand("git -C sub reset --hard HEAD"), "git mutation");
  assert.equal(mutatingShellCommand("git --git-dir=/repo stash drop"), "git mutation");
  assert.equal(mutatingShellCommand("git --no-pager clean -fd"), "git mutation");
  assert.equal(mutatingShellCommand("git -c core.quotepath=false stash drop"), "git mutation");
  assert.equal(mutatingShellCommand("git -C sub --no-pager reset --hard"), "git mutation");
});

test("detects npm and gh mutations while leaving read-only commands allowed", () => {
  assert.equal(mutatingShellCommand("npm --prefix pkg publish"), "package mutation");
  assert.equal(mutatingShellCommand("npm --prefix=pkg install"), "package mutation");
  assert.equal(mutatingShellCommand("gh pr merge 12"), "GitHub mutation");
  assert.equal(mutatingShellCommand("gh pr close 12"), "GitHub mutation");
  assert.equal(mutatingShellCommand("gh release create v1.2.3"), "GitHub mutation");

  assert.equal(mutatingShellCommand("git status --short"), undefined);
  assert.equal(mutatingShellCommand("git diff --stat"), undefined);
  assert.equal(mutatingShellCommand("git log -1"), undefined);
  assert.equal(mutatingShellCommand("npm run ci"), undefined);
  assert.equal(mutatingShellCommand("npm --prefix pkg run ci"), undefined);
  assert.equal(mutatingShellCommand("gh pr view 12"), undefined);
});

test("does not match mutation words inside option values or inspection text", () => {
  assert.equal(mutatingShellCommand("git -C 'repo reset archive' status"), undefined);
  assert.equal(mutatingShellCommand("git --git-dir='/repo reset' status"), undefined);
  assert.equal(mutatingShellCommand("npm --prefix 'pkg install sandbox' ls"), undefined);
  assert.equal(mutatingShellCommand("grep -F 'gh pr merge' README.txt"), undefined);
});

test("detects mutations at command boundaries in chained shell commands", () => {
  assert.equal(mutatingShellCommand("echo ok && git -C 'sub dir' reset --hard"), "git mutation");
  assert.equal(mutatingShellCommand("cd repo; npm --prefix 'pkg dir' publish"), "package mutation");
  assert.equal(mutatingShellCommand("printf example | gh pr merge 12"), "GitHub mutation");
});
