#!/usr/bin/env bash
# Take one ticket from `/specship:start` to approval 2 of `/specship:build` on
# the real Gemini CLI: the model writes the spec, this script approves it as
# the developer would, and `specship build` runs stages 5 to 10 headless.
#
#   GEMINI_BIN=/path/to/gemini scripts/e2e/gemini-build.sh [ticket-file] [model]
#
# Defaults: the loyalty ticket that states the order of checks, and gemini-3.8-flash. The run happens
# in a fresh temp project (a TypeScript package with vitest and fast-check).
# HOME is a temp folder, so the developer's own ~/.gemini and ~/.specship are
# never read or written, and the build's worktree lands under that folder.
#
#   WORK=<project folder of an earlier run> PHASE=build …   build again from its spec
#   PHASE=start …                                           stop after the spec
#
# Read the result for: READY=yes after start, every build stage "completed",
# the run "paused" at approval 2, and "shell: 0" in the start session.
# Needs a built dist/ and gemini-extension/ (`npm run build`), Gemini CLI
# (GEMINI_BIN, or `gemini` on PATH), GEMINI_API_KEY and network for npm.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TICKET="${1:-$ROOT/scripts/e2e/tickets/loyalty-redemption-ordered.txt}"
MODEL="${2:-gemini-3.8-flash}"
PHASE="${PHASE:-all}"
CLI="$ROOT/dist/bin/specship.js"
GEMINI_BIN="${GEMINI_BIN:-$(command -v gemini || true)}"
[[ -f "$CLI" ]] || { echo "Build first: npm run build" >&2; exit 1; }
[[ -f "$TICKET" ]] || { echo "No ticket file at $TICKET" >&2; exit 1; }
TICKET="$(cd "$(dirname "$TICKET")" && pwd)/$(basename "$TICKET")"
[[ -n "$GEMINI_BIN" && -e "$GEMINI_BIN" ]] || { echo "Gemini CLI not found: set GEMINI_BIN" >&2; exit 1; }
[[ -n "${GEMINI_API_KEY:-}" ]] || { echo "GEMINI_API_KEY is not set" >&2; exit 1; }

if [[ -n "${WORK:-}" ]]; then
  WORK="$(cd "$WORK" && pwd -P)"; BASE="$(dirname "$WORK")"
  [[ -d "$BASE/home" && -d "$BASE/bin" ]] || { echo "$WORK is not a project of an earlier run" >&2; exit 1; }
else
  BASE="$(cd "$(mktemp -d "${TMPDIR:-/tmp}/specship-gemini-build.XXXXXX")" && pwd -P)"
  WORK="$BASE/project"
fi
SANDBOX_HOME="$BASE/home"; SHIM="$BASE/bin"
mkdir -p "$SANDBOX_HOME" "$SHIM" "$WORK"
# The installed MCP entry, the hooks and the build stages run `specship` and
# `gemini`: make them this checkout's build and the Gemini CLI under test.
printf '#!/bin/sh\nexec node "%s" "$@"\n' "$CLI" > "$SHIM/specship"
printf '#!/bin/sh\nexec node "%s" "$@"\n' "$GEMINI_BIN" > "$SHIM/gemini"
chmod +x "$SHIM/specship" "$SHIM/gemini"
sandboxed() {
  PATH="$SHIM:$PATH" HOME="$SANDBOX_HOME" USERPROFILE="$SANDBOX_HOME" SPECSHIP_PORTAL=0 SPECSHIP_NO_UPDATE_CHECK=1 \
    GEMINI_CLI_TRUST_WORKSPACE=true "$@"
}
# The developer's own terminal: no agent marker in the environment.
developer() { sandboxed env -u GEMINI_CLI -u CLAUDECODE -u CLAUDE_CODE_ENTRYPOINT -u ANTIGRAVITY_AGENT "$@"; }

summarize() {  # <stream-json file>: the session's tool calls, shell attempts, failed calls and tokens
  python3 - "$1" <<'PY'
import collections, json, sys
uses, results, stats, last = [], {}, {}, ""
for line in open(sys.argv[1]):
    try: e = json.loads(line)
    except ValueError: continue
    t = e.get("type")
    if t == "tool_use": uses.append((e.get("tool_id"), e.get("tool_name", ""), e.get("parameters") or {}))
    elif t == "tool_result": results[e.get("tool_id")] = (e.get("status"), json.dumps(e.get("output") or e.get("error") or "")[:300])
    elif t == "result": stats = e.get("stats") or {}
    elif t == "message" and e.get("role") == "assistant": last = (last + e.get("content", "")) if e.get("delta") else e.get("content", "")
short = lambda n: n.replace("mcp_specship_specship_", "").replace("mcp_specship_", "")
shell = [p.get("command") for _, n, p in uses if n == "run_shell_command"]
failed = [(short(n), results[i][1]) for i, n, _ in uses if i in results and results[i][0] != "success"]
counts = collections.Counter(short(n) for _, n, _ in uses)
print(f"calls: {len(uses)} | shell: {len(shell)} | failed: {len(failed)} | input tokens: {stats.get('input_tokens')} | "
      f"output tokens: {stats.get('output_tokens')} | {round((stats.get('duration_ms') or 0) / 1000)} s")
print("tools:", dict(counts.most_common()) or "none")
for s in shell: print(f"  shell attempt: {s}")
for n, why in failed: print(f"  failed call: {n} — {why}")
print("--- final message ---\n" + last[-3000:])
PY
}

cd "$WORK"
if [[ ! -d .git ]]; then
  git init -q -b main
  git config user.email e2e@example.invalid; git config user.name e2e
  cat > package.json <<'JSON'
{"name":"e2e-shop","private":true,"type":"module","scripts":{"test":"vitest run","build":"tsc --noEmit"},"devDependencies":{"fast-check":"^3.23.2","typescript":"5.6.3","vitest":"3.2.4"}}
JSON
  cat > tsconfig.json <<'JSON'
{"compilerOptions":{"target":"ES2022","module":"ESNext","moduleResolution":"Bundler","strict":true,"noEmit":true,"skipLibCheck":true},"include":["src","__tests__"]}
JSON
  printf 'node_modules\n' > .gitignore
  mkdir -p src && printf 'export const SHOP_NAME = "e2e-shop";\n' > src/index.ts
  npm install --no-audit --no-fund > "$BASE/npm-install.log" 2>&1
  sandboxed node "$CLI" init . > "$BASE/setup.log" 2>&1
  sandboxed node "$CLI" install --yes >> "$BASE/setup.log" 2>&1
  [[ -f .specship/specship.db ]] || { echo "SpecShip did not initialize; see $BASE/setup.log" >&2; exit 1; }
  git add -A && git commit -q -m "chore: first commit"
fi
echo "Project: $WORK"
echo "Model:   $MODEL · Gemini CLI $(sandboxed gemini --version 2>/dev/null | tail -1)"

if [[ "$PHASE" != build ]]; then
  python3 - "$ROOT" "$TICKET" "$WORK" <<'PY'
import sys, tomllib
root, ticket, work = sys.argv[1:4]
prompt = tomllib.load(open(f"{root}/gemini-extension/commands/specship/start.toml", "rb"))["prompt"]
prompt = prompt.replace("{{args}}", open(ticket).read().strip())
prompt += f"""

---
Session notes:
- The developer is in a meeting and cannot answer questions. Everything they know is in the ticket above. When a step tells you to ask the developer something: if the ticket answers it, use the ticket's answer; if it does not, do NOT invent an answer — carry on and list the question under "OPEN QUESTIONS" in your final message.
- Write only under {work}/specs. Do not write source code or tests.
- Final message: the spec file path, the last lint result, the last spec gate result, and OPEN QUESTIONS (or "none").
"""
open(f"{work}/../start-prompt.txt", "w").write(prompt)
PY
  echo; echo "=== /specship:start ==="
  # The installed policy allows SpecShip's read-only and god tools; the tools
  # that change the work state or write files (specship_start, specship_edit,
  # specship_cli_run) ask the developer. A headless session has nobody to ask
  # and hides such tools, so this rule gives the answer a developer would. It
  # is passed to this session only: the build stages run on the installed policy.
  printf '[[rule]]\nmcpName = "specship"\ntoolName = "*"\ndecision = "allow"\npriority = 200\n' > "$BASE/developer-says-yes.toml"
  sandboxed gemini -m "$MODEL" --policy "$BASE/developer-says-yes.toml" -p "$(cat "$BASE/start-prompt.txt")" -o stream-json > "$BASE/start.jsonl" 2> "$BASE/start.err" < /dev/null || true
  summarize "$BASE/start.jsonl"
fi

shopt -s nullglob
SPECS=(specs/*.md)
(( ${#SPECS[@]} > 0 )) || { echo "No spec file was written under $WORK/specs"; exit 1; }
REQ="$(grep -ho 'id: REQ-[A-Z0-9-]*' "${SPECS[@]}" | awk '{print $2}' | grep -v '\.' | sort -u | head -1)"
echo; echo "=== lint and spec gate, run by this script ($REQ) ==="
sandboxed node "$CLI" lint "${SPECS[@]}" --path . --no-suggest | tail -15 || true
GATE="$(sandboxed node "$CLI" ready "$REQ" --path . | head -1 || true)"
echo "$GATE"
[[ "$PHASE" == start ]] && exit 0
# A spec that is not ready is the right end when the ticket leaves a business
# question open (the detailed loyalty ticket does not say which error wins);
# the ordered ticket states it, so the build can be reached.
[[ "$GATE" == READY=yes* ]] || { echo "The spec is not ready, so there is nothing to approve or build. See $BASE/start.jsonl"; exit 1; }

echo; echo "=== approval 1, as the developer ==="
if [[ -n "$(git status --porcelain)" ]]; then git add -A && git commit -q -m "spec: $REQ"; fi
developer node "$CLI" approve --spec "$REQ" --confirm-values --path . 2>&1 | tail -30

echo; echo "=== specship build $REQ ==="
START=$SECONDS
developer node "$CLI" build "$REQ" --path . > "$BASE/build.log" 2>&1 || true
tail -40 "$BASE/build.log"
echo "build took $((SECONDS - START)) s"
echo; echo "=== stages ==="
developer node "$CLI" workflow runs --path . 2>&1 | tail -40 || true
echo; echo "Everything is under $BASE (start.jsonl, build.log, home/.specship/worktrees)"
