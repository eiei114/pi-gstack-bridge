# Changelog

## [0.1.16] - 2026-12-29

### Changed

- Update `@earendil-works/pi-*` (`pi-agent-core`, `pi-ai`, `pi-coding-agent`, `pi-tui`) development dependencies to `1.10.0` and regenerate the Pi SDK smoke report and per-case evidence against that pinned version.

## [0.1.15] - 2026-12-16

### Fixed

- Keep a truncated child output whole on a code-point boundary. `clampOutput` used to cut at a fixed number of UTF-16 code units, so when the limit landed on the high half of a surrogate pair (an emoji or a rare CJK character) the tool result ended with a lone high surrogate right before `[output truncated]` and the tail rendered as a replacement character. The clamp now drops one more code unit when the last kept unit is a high surrogate, so a clamped string never ends with a lone surrogate, while `MAX_OUTPUT_CHARS`, the `[output truncated]` marker and the 16,000/4,000 call-site limits are unchanged.

## [0.1.14] - 2026-12-15

### Fixed

- Block `tee` and `dd of=` file writes in the read-only child guard. `tee out.txt`, `echo hi | tee -a out.txt` and `dd if=a of=b` write files without a shell redirect, so they now return a `filesystem mutation` reason when they appear at a command position (start of the text or after `;`, `&`, `|` or a newline), while quoted spans are blanked before these rules run and argument values such as `git log --grep tee` stay allowed, so prose like `git log --grep "fix; tee notes"` is not blocked. `dd` only matches when the same command carries an `of=` operand, so `dd if=a` and `dd --help` remain allowed; the guard has no help special-case, so `tee --help` is blocked like any other `tee` invocation. Existing redirect handling is unchanged and `tee x > y` keeps its `shell redirection` reason.

## [0.1.13] - 2026-12-14

### Fixed

- Summarize staged tracked changes in the child context file. The `Diff stat` section now runs `git diff HEAD --stat --` instead of `git diff --stat`, so a change the parent already staged with `git add` no longer disappears from the child context and the section matches the `git status --short` output above it. The trailing `--` keeps a tracked file named `HEAD` from making the revision ambiguous, and a repository with no commit yet keeps the index-only summary it always reported. The branch and status commands, the context layout and the output cap are unchanged, and untracked files stay covered by `git status --short`.

## [0.1.12] - 2026-12-13

### Fixed

- Block model CLI launches that go through a package runner (`npx codex exec "review this"`, `bunx claude -p hi`, `pnpm dlx gemini --version`, `yarn dlx codex review`, `pnpm exec codex`), including the bare `npx codex` form with no further flags, so a gstack child reaches the models only through `gstack_pi_agent` or `gstack_pi_review`. Ordinary runner commands such as `npx prettier --check .` or `pnpm exec tsc --noEmit` stay allowed.

## [0.1.11] - 2026-12-13

### Fixed

- Stop the read-only child guard from treating `rm`, `rmdir`, `del` or `erase` inside quoted arguments (`rg -n "rm -rf" docs/`, `git log --grep del`) or filenames as a delete command; only a delete command at a command position (start of the text or after `;`, `&`, `|` or a newline), including inside shell wrappers such as `powershell -c "rm x"`, still matches.

## [0.1.10] - 2026-12-12

### Fixed

- Stop the read-only child guard from treating arrow text (`->`, `=>`, `-->`) or a `>` inside a quoted argument (`--grep "->"`, `-S 'a > b'`) as shell redirection; only an unquoted redirect operator (`>`, `>>`, `&>`, `>|`, `2>`) still matches.

## [0.1.9] - 2026-12-05

### Fixed

- SIGKILL a timed-out or aborted Pi child that ignores `SIGTERM` once a short grace window expires, so a detached child can no longer keep running after the run reports a timeout or an abort.

## [0.1.8] - 2026-12-05

### Fixed

- Stop the read-only child guard from treating `md` inside filenames (`README.md`, `*.md`) or argument values (`--grep md`) as a filesystem mutation; only a standalone `md` command still matches.

## [0.1.7] - 2026-12-04

### Changed

- Document the `GSTACK_PI_BRIDGE_PROVIDER` environment variable in the README configuration table.

### Fixed

- Do not launch a Pi child if its run was cancelled before or during startup preparation.
- Preserve UTF-8 characters split across Pi child stdout or stderr chunks in the result and `output.txt`.
- Keep the Pi SDK smoke run from hanging forever when a Pi host survives cleanup on a loaded Windows machine; the run now releases the host's pipes and exits within a fixed deadline.

## [0.1.6] - 2026-11-07

### Changed

- Pin the Pi SDK development dependencies to 1.5.0 and verify the bridge against the actual Pi host.

## [0.1.5] - 2026-11-07

### Fixed

- Derive Pi SDK smoke expectations from the exact development dependency pins so compatible SDK updates do not fail against stale hard-coded versions.

## [0.1.4] - 2026-10-16

### Changed

- Pin Pi SDK development dependencies to 1.2.0 and run live extension compatibility smoke cases in CI on Linux and Windows.

## 0.1.2 - 2026-09-27

- chore: periodic patch bump after 7+ days without npm publish

## [0.1.3] - 2026-09-30

### Changed

- Update `@earendil-works/pi-*` dependencies to `0.99.1`.

## [0.1.1] - 2026-08-30

- Make the bridge own the gstack `Agent` and `Task` compatibility tools.
- Block direct model CLI probes and shell invocations while preserving ordinary subprocesses.
- Remove the obsolete spawnkit compatibility environment patch.

## [0.1.0] - 2026-08-13

- Add Pi-native gstack Agent/Task compatibility routing.
- Add `gstack_pi_agent` and `gstack_pi_review` tools.
- Block direct Codex, Claude, and Gemini CLI invocations.
- Add Windows-aware Pi CLI resolution and smoke diagnostics.
