# SpecShip-lite

**Spec-driven delivery with a deterministic code graph, for Gemini CLI on Gemini 3.8 Flash. Local first, built on Node 24.**

SpecShip-lite is the enterprise edition of SpecShip, cut from SpecShip 0.31.0
rather than rewritten. It keeps what makes SpecShip different:

- **A code graph and the specs in one local store.** tree-sitter parses the
  code into symbols and edges in SQLite (FTS5). Each requirement is a node,
  linked to the symbols that implement it and the tests that prove it.
- **Stateful links.** A link turns `drifted` when the spec text or the code
  signature moves, and `orphaned` when the symbol disappears.
  `specship drifted --fail-on` gates CI on this.
- **Evidence-backed `verified`.** Only an ingested test report promotes a
  link to `verified`. An agent's claim that tests pass never does.
- **Gates the model can't talk its way past.** Lint with a baseline,
  suppression scan, architecture fitness, maintainability, behaviour checks
  and mutation score. Each fix step is re-checked by a bash node, and the
  model's own "fixed" is never trusted.
- **A human-gated learning loop.** Repeated corrections become proposed rules,
  conventions and domain facts. A person applies each one.
- **Jira** (Cloud and Data Center): pick an issue into a spec, publish
  stories and sub-tasks, reconcile edits made in Jira.

## What the lite build changes

| Area | SpecShip-lite |
|---|---|
| Coding agent | **Gemini CLI only**: the MCP server, `/specship:*` commands as TOML, the `spec-author` skill, the explorer subagent, hooks, and a `GEMINI.md` steering block |
| Model | **Gemini 3.8 Flash**: workflow steps run `gemini --model gemini-3.8-flash` by default, at the `standard` output tier |
| Runtime | **Node 24 only**, using Node's built-in `node:sqlite` (no native add-on) |
| Dependencies | **Five runtime packages**, pinned exactly and listed in [`nexus-allowlist.json`](nexus-allowlist.json) |
| Languages | Java, TypeScript, TSX, JavaScript, Python, Go (vendored grammars) |
| Removed | Dashboard and `desktop`, Claude Code target, status line, Claude Design import, GitHub CLI paths, `better-sqlite3` |

The full scope is in [`specs/lite-carve-out.md`](specs/lite-carve-out.md) and the
Phase 2 stack runners in [`specs/lite-stack-runners.md`](specs/lite-stack-runners.md);
telemetry (the outbox, the `specship-telemetry` MCP server and a reference
backend) is in [`specs/lite-telemetry.md`](specs/lite-telemetry.md).
The enterprise design builds on this in later phases: the
`## Properties` contract and property evidence, and
the Bitbucket, Jenkins, SonarQube and Confluence connectors.

## Install

Requirements: Node 24 and Gemini CLI ≥ 0.28.0. Skills and the subagent need
Gemini CLI ≥ 0.36.0, or `experimental.enableAgents` enabled.

```bash
npm ci && npm run build      # from a checkout (or install the bundle from your Nexus)
node dist/bin/specship.js install --path /path/to/repo
```

Run without `--path` or `--location`, `specship install` asks where to wire
Gemini CLI: **all projects** (`~/.gemini`), **this folder** (the default), or
**another folder** (it asks for the path, re-asks if the folder does not exist,
and never creates one). `--path <repo>` installs into that repo without asking;
`--location global|local` and `--yes` skip the question too.

`specship install` wires Gemini CLI for that repo and indexes it. SpecShip
never writes `trustedFolders.json` and never marks its MCP entry as trusted, so
trust the folder in Gemini CLI yourself. An administrator policy always wins.

## Everyday commands

```bash
specship index | sync | status       # build / refresh / inspect the graph
specship lint                         # spec quality
specship check                        # the gate: drift, fitness, maintainability, suppressions, behaviour
specship drifted --fail-on drifted    # CI drift gate
specship stack detect | test         # the project's stack (Maven, Go, pytest, vitest/jest) and its test run
specship verify --report <file|dir>  # ingest vitest JSON, JUnit XML or go test -json; promotes links to verified
specship workflow run spec-implement --input SPEC_ID=REQ-…   # stages in a git worktree, on Gemini
specship ingest                       # load Gemini CLI session transcripts into the store
specship jira …                       # Jira pick / publish / reconcile
specship telemetry configure | status | preview | flush   # quality reports to your metrics backend
```

Inside Gemini CLI, use `/specship:spec`, `/specship:check`, `/specship:explore`,
`/specship:learn` and `/specship:day`.

## Building from the curated Nexus

```bash
NEXUS_NPM_REGISTRY=https://nexus.example/repository/npm-group/ scripts/ci/nexus-ci.sh
```

The script writes a project-local `.npmrc` that points only at Nexus, then runs
`npm ci`, the type check and the test suite on Node 24. The `Jenkinsfile` runs
it as its first stage. `__tests__/lite-dependency-allowlist.test.ts` fails the
build if a runtime package or version outside `nexus-allowlist.json` appears.

## Phase 0: baseline and Nexus audit

Run these on a machine that reaches your Nexus and has Gemini CLI on `PATH`
(spec: `specs/lite-baseline.md`, BASE-DOC).

```bash
# 1. Configure Nexus once (saved owner-only in ~/.specship/nexus.json; the token is never printed)
specship nexus connect --base-url https://nexus.example.com --user <id> --token <token> \
  --npm repository/npm-group --maven repository/maven-public --pypi repository/pypi-group --go repository/go-proxy

# 2. Run ten representative tickets (Java, TypeScript, Python, Go) as one batch on gemini-3.8-flash
specship workflow run-batch spec-implement --specs REQ-A,REQ-B,…,REQ-J --agent gemini --json > .specship/reports/phase0-batch.json

# 3. Pass rate, fix attempts, tokens and wall time per stage
specship baseline --batch .specship/reports/phase0-batch.json --out .specship/reports

# 4. Every lockfile package and each language's test tooling against Nexus
specship nexus audit --out .specship/reports --fail-on-gaps
```

Each run pauses at its plan approval; approve and resume it from another
terminal (`specship workflow approve <run>`, then `specship workflow resume <run>`).
`baseline.md` is the Phase 0 table and says plainly when fewer than ten tickets
are in it. The onboarding section of `nexus-audit.md` is the list of packages
Nexus cannot serve. The test tooling checked is the reviewed list in
`nexus-tooling.json`; edit the versions to match your target repos first.
Endpoints can also come from `SPECSHIP_NEXUS_BASE_URL`, `SPECSHIP_NEXUS_USER`,
`SPECSHIP_NEXUS_TOKEN` and `SPECSHIP_NEXUS_NPM` / `_MAVEN` / `_PYPI` / `_GO`.

## Develop

```bash
npm run build     # tsc + assets (schema, vendored grammars) + gemini-extension/
npm test          # vitest
```

Agent guidance for this repo lives in [`GEMINI.md`](GEMINI.md). The upstream
SpecShip README is kept at [`docs/upstream-README.md`](docs/upstream-README.md).

## License

MIT
