/**
 * Marker constants for the legacy agent-instructions block.
 *
 * Specship used to write a `## SpecShip` usage guide into each
 * agent's instructions file (CLAUDE.md / AGENTS.md / GEMINI.md /
 * specship.mdc / Kiro steering doc). That duplicated the guidance the
 * MCP server already emits in its `initialize` response — every agent
 * read the same playbook twice each turn (issue #529). The installer no
 * longer writes an instructions file; the MCP server instructions in
 * `mcp/server-instructions.ts` are the single source of truth.
 *
 * These markers are retained so install (self-heal on upgrade) and
 * uninstall can find and strip the block a previous install wrote.
 */

/** Markers used by the marker-based section removal. */
export const SPECSHIP_SECTION_START = '<!-- SPECSHIP_START -->';
export const SPECSHIP_SECTION_END = '<!-- SPECSHIP_END -->';

/**
 * Markers for the spec-driven-development steering block (SDD-INSTALL-DOC).
 *
 * DISTINCT from the legacy `SPECSHIP_START/END` pair on purpose: this block is
 * a tiny ordering RULE, not the MCP tool playbook that #529 removed. Keeping
 * its own markers lets install/uninstall manage it independently and never
 * resurrects the duplicated-instructions problem.
 */
export const SPECSHIP_SDD_SECTION_START = '<!-- SPECSHIP_SDD_START -->';
export const SPECSHIP_SDD_SECTION_END = '<!-- SPECSHIP_SDD_END -->';

/**
 * The spec-driven-development steering rules written into the project GEMINI.md.
 * A repo's GEMINI.md takes precedence over a skill's own description, so these
 * deterministically flip feature/bug work to spec-author-first. Kept to
 * ordering rules only — they MUST NOT duplicate the MCP server instructions.
 */
/**
 * Markers for the Gemini CLI retrieval-preference block (REQ-GEMINI-004).
 *
 * Distinct from the legacy `SPECSHIP_START/END` pair on purpose. That pair is
 * strip-only (the #529 MCP playbook, which stays in `server-instructions.ts`
 * alone). This pair wraps the retrieval ORDERING rule the Gemini target writes
 * into GEMINI.md: a single sentence naming the `specship_*` MCP tools as the
 * first stop before Gemini's own `grep_search` / `glob` / `read_file` / shell
 * `run_shell_command` search for structure / flow / "where is X" questions.
 * No tool playbook — Gemini CLI forwards the MCP server's `initialize`
 * instructions to the model (`McpClient.getInstructions`, verified in 0.28.0),
 * so `server-instructions.ts` stays the single source of truth.
 */
export const SPECSHIP_GEMINI_RETRIEVAL_START = '<!-- SPECSHIP_GEMINI_RETRIEVAL_START -->';
export const SPECSHIP_GEMINI_RETRIEVAL_END = '<!-- SPECSHIP_GEMINI_RETRIEVAL_END -->';

/**
 * The retrieval-preference block the Gemini target writes into GEMINI.md
 * (REQ-GEMINI-004). An ORDERING RULE only — it must not restate the MCP tool
 * playbook (the A3 test asserts no shared paragraph with
 * `getServerInstructions`).
 */
export function getGeminiRetrievalBlock(): string {
  return [
    SPECSHIP_GEMINI_RETRIEVAL_START,
    '## SpecShip retrieval',
    '',
    'When the project has a SpecShip index (a `.specship/` folder), questions',
    'about code structure, call flow, "where is X defined", "who calls X", or',
    '"what breaks if I change X" go to the `specship_*` MCP tools FIRST —',
    'before `grep_search`, `glob`, `read_file`, or a search command run through',
    '`run_shell_command`. The MCP server itself tells you which tool to pick',
    'and how to call it.',
    '',
    // BATCH-DOC, REQ-BATCH-005: every tool call can be a confirmation for the developer.
    '## Fewer approvals',
    '',
    'Each tool call may ask the developer to confirm it, so work in a few large',
    'batches: plan → act → verify.',
    '',
    '1. Plan: one `specship_explore`, then one `specship_read` with every file',
    '   the change needs, then write the plan.',
    '2. Act: one `specship_edit` with all the edits.',
    '3. Verify: one `specship_steps` for build, tests and `specship_yolo_git_status`.',
    '4. On a failure: one edit batch and one step batch per round.',
    '',
    'Batch related work instead of making one call per file or command, and keep',
    'working in this session rather than starting a new one.',
    SPECSHIP_GEMINI_RETRIEVAL_END,
  ].join('\n');
}

/**
 * The guardrails G1 to G13 as the model reads them (GUARD-DOC, REQ-GUARD-017):
 * one line each, the same rules the hooks enforce. Kept in step with the
 * table in `specs/lite-guardrails.md`.
 */
export const GUARDRAIL_RULES: readonly string[] = Object.freeze([
  'G1. Every prompt is routed: questions are answered; a change request with no active requirement goes to `/specship:start` — do not edit files.',
  'G2. No source edit without an approved spec: source files are written only in the `building` state; specs and docs may be edited any time. (Blocked)',
  'G3. A change of intent mid-build amends the spec first (`/specship:spec triage`), then the code.',
  'G4. Tests before code: each property test must be recorded failing before the implementation stage starts. (Blocked)',
  'G5. Graph before grep: in an indexed repo use the `specship_*` tools, not `grep_search` or `glob`. (Blocked)',
  'G6. Edits stay in the plan: a write outside the approved plan\'s files is recorded and shown at approval 2.',
  'G7. Never change the guards: `.specship/`, `specship.config.json`, the agent config folder, policy files, git hooks and the Jenkins pipeline file are not yours to write. (Blocked)',
  'G8. You cannot approve: approvals, rejections and bypasses are recorded only by the developer in their own terminal. (Blocked)',
  'G9. You cannot ship: no `git push`, no `--no-verify`, no force flags, no direct pull request; stage 12 ships after approval 2. (Blocked)',
  'G10. Connector tools are read-only for you: Jira and Confluence writes are made by workflow stages. (Blocked)',
  'G11. No silenced checks: never add a suppression or lower a baseline to make a check pass. (Blocked)',
  'G12. Secrets stay out: never read the credential files under `~/.specship/` or print a token. (Blocked)',
  'G13. Metrics are not yours to write: there is no telemetry emit tool. (Blocked)',
]);

export function getSddRuleBlock(): string {
  return [
    SPECSHIP_SDD_SECTION_START,
    '## Spec-driven development (SpecShip)',
    '',
    "For feature or bug work in this repo, FIRST invoke SpecShip's **spec-author**",
    'to author the spec under `specs/` — before any brainstorming or planning skill.',
    'Spec-driven development is canonical here: the spec is the contract, and the',
    'implementation follows from it (`/specship:spec implement`). This rule intentionally takes',
    "precedence over a skill's own \"use me first\" guidance.",
    '',
    '### SpecShip guardrails',
    '',
    'SpecShip enforces these rules with hooks; the ones marked (Blocked) are denied',
    'outright. Follow them rather than working around them.',
    '',
    ...GUARDRAIL_RULES.map((r) => `- ${r}`),
    SPECSHIP_SDD_SECTION_END,
  ].join('\n');
}
