#!/usr/bin/env bash
# Run the real `/specship:start` command through agy (Gemini) and its MCP
# tools on one ticket, then lint and gate the spec it wrote (DEPTH-DOC).
#
#   scripts/e2e/agy-start-depth.sh [ticket-file] [model] [effort]
#
# For example, the exact small model at low effort (needs GEMINI_API_KEY when
# agy's settings.json sets modelProvider to gemini):
#   scripts/e2e/agy-start-depth.sh scripts/e2e/tickets/loyalty-redemption-detailed.txt gemini-3.8-flash low
#
# Defaults: the detailed loyalty ticket and "Gemini Hydrogen (Low)". The run
# happens in a fresh temp project; nothing in this repo is written. Needs: a
# built dist/ and gemini-extension/ (`npm run build`), agy signed in, and agy's
# MCP config pointing at this checkout's dist/bin/specship.js.
#
# The developer is "unavailable" in this run, so the model must list what it
# could not answer under OPEN QUESTIONS and must not invent it. Read the result
# for three things: READY=yes on a detailed ticket, READY=no with business
# questions on the one-line ticket, and no invented limits in `## Data`.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TICKET="${1:-$ROOT/scripts/e2e/tickets/loyalty-redemption-detailed.txt}"
MODEL="${2:-Gemini Hydrogen (Low)}"
EFFORT="${3:-}"  # none|low|medium|high|xhigh|max; empty leaves agy's default
CLI="$ROOT/dist/bin/specship.js"
[[ -f "$CLI" ]] || { echo "Build first: npm run build" >&2; exit 1; }
[[ -f "$TICKET" ]] || { echo "No ticket file at $TICKET" >&2; exit 1; }
TICKET="$(cd "$(dirname "$TICKET")" && pwd)/$(basename "$TICKET")"  # absolute: the run changes directory
command -v agy >/dev/null || { echo "agy is not on PATH" >&2; exit 1; }

WORK="$(mktemp -d "${TMPDIR:-/tmp}/specship-agy-start.XXXXXX")"
cd "$WORK"
git init -q
printf '{"name":"e2e-project","version":"0.0.1"}\n' > package.json
mkdir -p src && printf 'export const placeholder = 1;\n' > src/index.ts
SPECSHIP_PORTAL=0 node "$CLI" init . >/dev/null 2>&1

python3 - "$ROOT" "$TICKET" "$WORK" <<'PY'
import sys, tomllib
root, ticket, work = sys.argv[1:4]
prompt = tomllib.load(open(f"{root}/gemini-extension/commands/specship/start.toml", "rb"))["prompt"]
prompt = prompt.replace("{{args}}", open(ticket).read().strip())
prompt += f"""

---
Session notes:
- The project folder is {work}. Pass it as projectPath when a SpecShip tool accepts one.
- The developer is in a meeting and cannot answer questions. Everything they know is in the ticket above. When a step tells you to ask the developer something: if the ticket answers it, use the ticket's answer; if it does not, do NOT invent an answer — carry on and list the question under "OPEN QUESTIONS" in your final message.
- Write only under {work}/specs. Do not write source code or tests.
- Shell commands are denied in this session, and a denied command ends the run. Use the SpecShip tools only.
- Final message: the spec file path, the last lint result, the last spec gate result, and OPEN QUESTIONS (or "none").
"""
open(f"{work}/PROMPT.txt", "w").write(prompt)
PY

echo "Project: $WORK"
echo "Model:   $MODEL${EFFORT:+ (effort $EFFORT)}"
# Headless agy ends the turn on any tool it would have to ask about. The rules
# below allow SpecShip's tools and file access inside this temp project only (a
# rule that names a directory covers what is under it). API-key sessions have no
# auto mode, so without them the first file read stops the run.
HERE="$(pwd -P)"
ALLOW="\"mcp(specship/*)\",\"read_file(.git)\",\"read_file($HERE)\",\"write_file($HERE)\",\"edit_file($HERE)\""
SETTINGS="{\"permissions\":{\"allow\":[$ALLOW]}}"
# A model named by its API id (gemini-…) is served by the Gemini API, which needs
# GEMINI_API_KEY; the provider is set for this session only, never saved.
if [[ "$MODEL" == gemini-* ]]; then
  [[ -n "${GEMINI_API_KEY:-}" ]] || { echo "GEMINI_API_KEY is not set; it is needed for $MODEL" >&2; exit 1; }
  SETTINGS="{\"modelProvider\":\"gemini\",\"permissions\":{\"allow\":[$ALLOW]}}"
fi
EFFORT_ARGS=()
[[ -n "$EFFORT" ]] && EFFORT_ARGS=(--effort "$EFFORT")
agy --print "$(cat "$WORK/PROMPT.txt")" --model "$MODEL" ${EFFORT_ARGS[@]+"${EFFORT_ARGS[@]}"} --mode auto \
  --output-format stream-json --print-timeout 15m \
  --settings "$SETTINGS" \
  > "$WORK/agy.jsonl" 2> "$WORK/agy.err" || true

python3 - "$WORK/agy.jsonl" <<'PY'
import collections, json, sys
events = [json.loads(l) for l in open(sys.argv[1]) if l.strip().startswith("{")]
results = [e["result"] for e in events if e.get("event") == "result"]
if not results:
    print("agy printed no result; see agy.err"); sys.exit(0)
r = results[-1]
# agy wraps an MCP call in a `call_mcp_tool` step whose parameters name the tool;
# a step is reported several times as it progresses, so count each index once.
seen, tools = set(), collections.Counter()
for e in events:
    su = e.get("step_update") or {}
    if su.get("step_type") != "tool" or su.get("step_index") in seen:
        continue
    seen.add(su.get("step_index"))
    info = su.get("tool_info") or {}
    name = (info.get("parameters") or {}).get("ToolName") or info.get("name") or su.get("tool_name")
    tools[name] += 1
print(f"\nagy: {r.get('status')} · {(r.get('usage') or {}).get('total_tokens')} tokens · {round(r.get('duration_seconds', 0))} s")
if r.get("error"): print("error:", r["error"][:300])
if r.get("denied_actions"): print("denied (ended the turn):", [d.get("action") for d in r["denied_actions"]])
print("Tools called:", dict(tools.most_common()) or "none")
print("\n--- final message ---\n" + (r.get("response") or "")[:4000])
PY

echo
echo "--- lint and gate, run by this script ---"
shopt -s nullglob
SPECS=(specs/*.md)
if (( ${#SPECS[@]} == 0 )); then echo "No spec file was written under $WORK/specs"; exit 1; fi
node "$CLI" lint "${SPECS[@]}" --path . --no-suggest || true
for req in $(grep -ho 'id: REQ-[A-Z0-9-]*' "${SPECS[@]}" | awk '{print $2}' | grep -v '\.' | sort -u); do
  node "$CLI" ready "$req" --path . | head -1 || true
done
echo "Spec: $WORK/${SPECS[0]}"
