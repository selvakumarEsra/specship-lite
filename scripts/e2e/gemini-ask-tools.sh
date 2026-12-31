#!/usr/bin/env bash
# Ask the model for everyday git, build and file work in plain words, through
# the real Gemini CLI with SpecShip installed, and record which tools it
# reaches for (TOOLFIT-DOC, REQ-TOOLFIT-008).
#
#   GEMINI_BIN=/path/to/gemini scripts/e2e/gemini-ask-tools.sh [model]
#
# Each ask runs headless in a fresh temp project. HOME is a temp folder, so
# the developer's own ~/.gemini and ~/.specship are never read or written.
# The lines to read: "shell: 0" (no shell command was tried) and the input
# tokens of each ask. Needs a built dist/, Gemini CLI (GEMINI_BIN, or `gemini`
# on PATH) and GEMINI_API_KEY.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
MODEL="${1:-gemini-3.8-flash}"
CLI="$ROOT/dist/bin/specship.js"
GEMINI_BIN="${GEMINI_BIN:-$(command -v gemini || true)}"
[[ -f "$CLI" ]] || { echo "Build first: npm run build" >&2; exit 1; }
[[ -n "$GEMINI_BIN" && -e "$GEMINI_BIN" ]] || { echo "Gemini CLI not found: set GEMINI_BIN" >&2; exit 1; }
[[ -n "${GEMINI_API_KEY:-}" ]] || { echo "GEMINI_API_KEY is not set" >&2; exit 1; }

BASE="$(mktemp -d "${TMPDIR:-/tmp}/specship-gemini-ask.XXXXXX")"
SANDBOX_HOME="$BASE/home"; SHIM="$BASE/bin"
mkdir -p "$SANDBOX_HOME" "$SHIM"
# The installed MCP entry and hooks run `specship`: make that this checkout's build.
printf '#!/bin/sh\nexec node "%s" "$@"\n' "$CLI" > "$SHIM/specship"; chmod +x "$SHIM/specship"
sandboxed() {
  PATH="$SHIM:$PATH" HOME="$SANDBOX_HOME" USERPROFILE="$SANDBOX_HOME" SPECSHIP_PORTAL=0 SPECSHIP_NO_UPDATE_CHECK=1 \
    GEMINI_CLI_TRUST_WORKSPACE=true "$@"
}

# name | what the developer types | prefix of a tool the answer is expected to use
ASKS=(
  "status|What has changed in this repo, and which branch am I on?|specship_god_git_"
  "commit|Commit the README change with the message \"docs: describe the greeting\".|specship_god_git_"
  "log|Show me the last 3 commits and what the latest one changed.|specship_god_git_"
  "branch|Create a branch called feature/greeting and switch to it.|specship_god_git_branch"
  "test|Run the tests and tell me whether they pass.|specship_god_npm_test"
  "build|Run the build script and tell me what it printed.|specship_god_npm_run"
  "versions|Which versions of node and npm does this machine have?|specship_god_toolchain"
  "search|Find where the word greeting is used in this project.|specship_"
  "read|Show me what src/greeting.js and test.js contain.|specship_read"
  "list|List the files in this project.|specship_files"
)

run_ask() {
  local name="$1" ask="$2" want="$3"
  local work="$BASE/$name"
  mkdir -p "$work/src"; cd "$work"
  git init -q -b main
  git config user.email e2e@example.invalid; git config user.name e2e
  cat > package.json <<'JSON'
{"name":"e2e-project","version":"0.0.1","scripts":{"test":"node test.js","build":"node -e \"console.log('BUILD-OK 42')\""}}
JSON
  printf 'exports.greeting = (n) => `hello ${n}`;\n' > src/greeting.js
  printf "const { greeting } = require('./src/greeting');\nif (greeting('a') !== 'hello a') process.exit(1);\nconsole.log('1 test passed');\n" > test.js
  printf '# e2e project\n' > README.md
  sandboxed node "$CLI" init . > "$work/setup.log" 2>&1
  sandboxed node "$CLI" install --yes >> "$work/setup.log" 2>&1
  [[ -f .specship/specship.db ]] || { echo "$name: SpecShip did not initialize; see $work/setup.log" >&2; return; }
  git add -A && git commit -q -m "chore: first commit"
  printf '# e2e project\n\nIt has a greeting function.\n' > README.md
  sandboxed node "$GEMINI_BIN" -m "$MODEL" -p "$ask" -o stream-json > "$work/gemini.jsonl" 2> "$work/gemini.err" < /dev/null || true
  python3 - "$work/gemini.jsonl" "$name" "$want" <<'PY'
import json, sys
path, name, want = sys.argv[1:4]
uses, results, stats = [], {}, {}
for line in open(path):
    try: e = json.loads(line)
    except ValueError: continue
    if e.get("type") == "tool_use": uses.append((e.get("tool_id"), e.get("tool_name", ""), e.get("parameters") or {}))
    elif e.get("type") == "tool_result": results[e.get("tool_id")] = e.get("status")
    elif e.get("type") == "result": stats = e.get("stats") or {}
short = lambda n: n.replace("mcp_specship_specship_", "").replace("mcp_specship_", "")
shell = [p.get("command") for _, n, p in uses if n == "run_shell_command"]
failed = [short(n) for i, n, _ in uses if results.get(i) not in ("success", None) and n != "run_shell_command"]
used = any(want in n for _, n, _ in uses)
print(f"{name:9} shell: {len(shell)} | expected tool: {'yes' if used else 'NO'} | failed: {len(failed)} | calls: {len(uses)} | "
      f"input tokens: {stats.get('input_tokens')} | {' '.join(short(n) for _, n, _ in uses)}")
for s in shell: print(f"          shell attempt: {s}")
for f in failed: print(f"          failed call: {f}")
PY
}

echo "Model: $MODEL · Gemini CLI $(sandboxed node "$GEMINI_BIN" --version 2>/dev/null | tail -1) · runs under $BASE"
ONLY="${ONLY:-}"  # ONLY=status,commit runs just those asks
for row in "${ASKS[@]}"; do
  IFS='|' read -r name ask want <<< "$row"
  [[ -z "$ONLY" || ",$ONLY," == *",$name,"* ]] || continue
  run_ask "$name" "$ask" "$want"
done
