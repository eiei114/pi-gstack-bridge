const MODEL_CLI_NAMES = "codex|claude|gemini";
// A package runner holds the command position instead of the model CLI, so
// `npx codex exec ...` launches the same forbidden CLI as `codex exec ...`.
const PACKAGE_RUNNER = "npx|bunx|(?:pnpm|yarn)\\s+(?:dlx|exec)|dlx";
// Runners take their own options before the package name (`npx --yes codex`).
// Keep the option token unambiguous (`-\S+`, not `--?\S+`) so a long run of
// options cannot make the matcher backtrack exponentially.
const RUNNER_OPTIONS = "(?:-\\S+\\s+)*";

function matchDirectModelCli(text: string): string | undefined {
  const lookup = new RegExp(`\\b(?:command\\s+-v|which|where)\\s+(${MODEL_CLI_NAMES})(?:\\.exe)?\\b`, "iu");
  const lookupMatch = text.match(lookup);
  if (lookupMatch) return lookupMatch[1];

  const bareInvocation = new RegExp(
    `(?:^|[;&|\\n]\\s*|\\b(?:${PACKAGE_RUNNER})\\s+${RUNNER_OPTIONS})\\b(${MODEL_CLI_NAMES})(?:\\.exe)?(?=\\s*(?:\\\\?["'])*(?:\\d*>>?|&>|$))`,
    "iu",
  );
  const bareMatch = text.match(bareInvocation);
  if (bareMatch) return bareMatch[1];

  const invocation = new RegExp(
    `(?:^|[;&|\\n]\\s*|\\b(?:env|timeout|nohup|command|${PACKAGE_RUNNER})\\s+)(?:[^;&|\\n]*?\\s+)?\\b(${MODEL_CLI_NAMES})(?:\\.exe)?\\s+(?:exec|review|run|chat|login|--version|--help|-p|--prompt|--print|--model|--dangerously-skip-permissions)\\b`,
    "iu",
  );
  const invocationMatch = text.match(invocation);
  return invocationMatch?.[1];
}

function extractShellArgument(text: string, start: number): { content: string; end: number } {
  if (text[start] !== "\"" && text[start] !== "'") {
    return { content: text.slice(start), end: text.length };
  }

  let content = "";
  let quote: "\"" | "'" | undefined;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (quote === "'") {
      if (ch === "'") quote = undefined;
      else content += ch;
      continue;
    }

    if (quote === "\"") {
      if (ch === "\"") {
        quote = undefined;
        continue;
      }
      if (ch === "\\" && i + 1 < text.length && /[\\"$`\n]/u.test(text[i + 1]!)) {
        content += text[i + 1];
        i++;
        continue;
      }
      content += ch;
      continue;
    }

    if (/\s/u.test(ch)) return { content, end: i };
    if (ch === "'" || ch === "\"") {
      quote = ch;
      continue;
    }
    if (ch === "\\" && i + 1 < text.length) {
      content += text[i + 1];
      i++;
      continue;
    }
    content += ch;
  }
  return { content, end: text.length };
}

function unwrapShellSegments(text: string): string[] {
  const segments: string[] = [];
  const wrappers = [
    /(?:^|[;&|\n]\s*)(?:(?:env|timeout|nohup|command)\s+(?:[^\s"';&|]+\s+)*?)?\b(?:bash|sh)\b(?:\s+-[^\s"']*)*\s+-[a-z]*c\b\s*/giu,
    /(?:^|[;&|\n]\s*)(?:(?:env|timeout|nohup|command)\s+(?:[^\s"';&|]+\s+)*?)?\b(?:powershell(?:\.exe)?|pwsh(?:\.exe)?)\b(?:\s+-[^\s"']*)*\s+(?:-Command|-c)\b\s*/giu,
    /(?:^|[;&|\n]\s*)(?:(?:env|timeout|nohup|command)\s+(?:[^\s"';&|]+\s+)*?)?\bcmd(?:\.exe)?\b\s+\/c\b\s*/giu,
  ];

  for (const wrapper of wrappers) {
    let match: RegExpExecArray | null;
    wrapper.lastIndex = 0;
    while ((match = wrapper.exec(text)) !== null) {
      let i = wrapper.lastIndex;
      while (i < text.length && /\s/u.test(text[i]!)) i++;
      if (i >= text.length) continue;
      const argument = extractShellArgument(text, i);
      const content = argument.content;
      const trimmed = content.trim();
      if (trimmed) segments.push(trimmed);
      wrapper.lastIndex = argument.end;
    }
  }

  return segments;
}

export function directModelCli(command: string): string | undefined {
  const text = command.trim();
  if (!text) return undefined;

  const seen = new Set<string>();
  const stack = [text];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (seen.has(current)) continue;
    seen.add(current);

    const match = matchDirectModelCli(current);
    if (match) return match;

    for (const segment of unwrapShellSegments(current)) {
      if (!seen.has(segment)) stack.push(segment);
    }
  }

  return undefined;
}

export function directModelCliReason(command: string): string | undefined {
  const cli = directModelCli(command);
  return cli
    ? `Direct ${cli} CLI execution is disabled. Use gstack_pi_agent or gstack_pi_review so the work runs through Pi.`
    : undefined;
}

function maskQuotedSpans(text: string): string {
  let masked = "";
  for (let i = 0; i < text.length; i++) {
    const quote = text[i];
    if (quote !== "\"" && quote !== "'") {
      masked += quote;
      continue;
    }
    const close = text.indexOf(quote, i + 1);
    // Keep the tail of an unclosed quote so a redirect after it stays visible.
    if (close === -1) return masked + text.slice(i);
    masked += " ".repeat(close - i + 1);
    i = close;
  }
  return masked;
}

export function mutatingShellCommand(command: string): string | undefined {
  const text = command.trim();
  if (!text) return undefined;
  const commandStart = String.raw`(?:^|[;&|\r\n]\s*)`;
  // Keep quoted option values indivisible and make the unquoted alternative
  // disjoint, so a word inside a path cannot backtrack into a subcommand.
  const shellArgument = String.raw`(?:"[^"]*"|'[^']*'|[^\s"';&|]+)`;
  const gitGlobalOption = String.raw`(?:(?:-C\s+|--git-dir\s+|-c\s+)${shellArgument}|--git-dir=${shellArgument}|--no-pager)`;
  const unquotedText = maskQuotedSpans(text);
  // A bare \b(?:rm|rmdir|del|erase)\b also hits argument values and filenames
  // (`rg -n "rm -rf" docs/`, `git log --grep del`, `rg erase src/`). Like `md`
  // below, keep the delete names anchored to a command position (start of the
  // text or after ; & | or a newline) with whitespace after the name, so only
  // `rm -rf x`-style invocations match. Shell-wrapped segments are unwrapped
  // first so `powershell -c "rm x"` stays blocked. Do not move these words
  // back into the word-boundary group.
  const deleteCommand = new RegExp(String.raw`${commandStart}(?:rm|rmdir|del|erase)\s`, "iu");
  const seen = new Set<string>();
  const stack = [text];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (seen.has(current)) continue;
    seen.add(current);
    if (deleteCommand.test(current)) return "delete command";
    stack.push(...unwrapShellSegments(current));
  }
  const patterns: Array<[RegExp, string, string?]> = [
    // `md` is the Windows alias of `mkdir`, but unlike `mkdir` a bare \bmd\b
    // also hits filenames (`README.md`, `*.md`) and argument values
    // (`--grep md`). Keep `md` anchored to a command position (start of the
    // text or after ; & | or a newline) with whitespace after it, so only
    // `md newdir`-style invocations match. Do not move `md` back into the
    // word-boundary group.
    [
      new RegExp(String.raw`\b(?:mv|move|cp|copy|touch|mkdir|chmod|chown)\b|${commandStart}md\s`, "iu"),
      "filesystem mutation",
    ],
    // A bare `>` also hits arrow text in read-only inspection commands
    // (`git log --grep "->"`, `rg "=>" src/`, `git log -S 'a > b'`), so match
    // the operator against text whose quoted spans are blanked out, and only
    // when the character in front of it is not an arrow character (`-`, `=`,
    // `<` or another `>`); a trailing lookahead rules out `>=`. Real redirects
    // stay blocked in every form (`>`, `>>`, `&>`, `>|`, fd-prefixed `2>`), at
    // the start of the text or after whitespace, `;`, `&`, `|` or a newline.
    // Do not move the redirect back to a bare `>` match.
    [/(?:^|[^-=<>])&?>>?\|?(?!=)/u, "shell redirection", unquotedText],
    // `tee` and `dd of=` write files without a shell redirect, so anchor them
    // to a command position like `md` above; argument values (`git log --grep
    // tee`) stay allowed because they are not at a command position. Like the
    // redirect rule, both match against text whose quoted spans are blanked
    // out, so quoted prose that merely contains a command-like fragment
    // (`git log --grep "fix; tee notes"`) stays allowed. There is no help
    // special-case anywhere in this guard, so `tee --help` is blocked too;
    // keep the rule simple. `dd` only matches when the same command carries
    // an `of=` operand, so `dd --help` and `dd if=a` stay allowed. A quoted
    // destination key (`dd if=a "of=b c"`) is deliberately not matched: a
    // quoted `of=` is indistinguishable from prose, while the ordinary forms
    // (`dd if=a of=b`, `dd if=a of="b c"`) still match. Placed after the
    // redirect rule so `tee x > y` keeps its existing "shell redirection"
    // reason.
    [new RegExp(String.raw`${commandStart}tee\s`, "iu"), "filesystem mutation", unquotedText],
    [new RegExp(String.raw`${commandStart}dd\s[^\n;&|]*\bof=`, "iu"), "filesystem mutation", unquotedText],
    [
      new RegExp(
        `${commandStart}git\\s+(?:${gitGlobalOption}\\s+)*(?:reset|clean|checkout|restore|switch|commit|merge|rebase|cherry-pick|apply|push|tag|stash\\s+(?:apply|clear|drop|pop|push|save|store))\\b`,
        "iu",
      ),
      "git mutation",
    ],
    [
      new RegExp(
        `${commandStart}(?:npm(?:\\s+--prefix(?:=|\\s+)${shellArgument})*|pnpm|yarn|bun)\\s+(?:install|add|remove|uninstall|publish|version)\\b`,
        "iu",
      ),
      "package mutation",
    ],
    [new RegExp(`${commandStart}gh\\s+(?:pr\\s+(?:merge|close)|release\\s+create)\\b`, "iu"), "GitHub mutation"],
    [/(?:sed|perl)\s+[^\n]*\s-i(?:\s|$)/iu, "in-place edit"],
  ];
  for (const [pattern, reason, subject] of patterns) {
    if (pattern.test(subject ?? text)) return reason;
  }
  return undefined;
}
