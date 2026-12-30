/**
 * The agent pack SpecShip-lite installs — the shipped command doors and
 * skills (REQ-LITE-012). Agent-neutral data: the Gemini CLI target renders
 * these sources into its own surfaces.
 *
 * Commands ship from a `specship/` subdirectory of the commands dir so the
 * agent surfaces them under the `/specship:` namespace — `specship/explore.md`
 * → `/specship:explore`. Two tiers (INSTALL-WEDGE-DOC): the retrieval door
 * ships on every install; the governance doors ship unless `--no-sdd`.
 */

/** Retrieval tier — the reads door. Shipped on every install. */
export const RETRIEVAL_TIER_COMMANDS = [
  'specship/explore.md', // reads: explore / trace / impact → /specship:explore
] as const;

/** Governance tier — the intent + gate doors. Default-on; `--no-sdd` drops it. */
export const GOVERNANCE_TIER_COMMANDS = [
  'specship/spec.md',  // intent loop: view / new / fast / implement / review / triage / behaviour / domain
  'specship/check.md', // gate & health: check / drifted / fix / relink / health
  'specship/learn.md', // capture door: crystallize this session's workflow as a skill proposal (LEARN-DOC)
  'specship/day.md',   // daily door: my sprint board → pick → start (TASKSHIP-BRIDGE-DOC)
  // The four commands of the enterprise workflow (GATE-DOC, REQ-GATE-008); `check` is above.
  'specship/start.md',  // stages 1–4: ticket → spec → spec gate → approval 1
  'specship/build.md',  // stages 5–12: tests first → … → approval 2 → pull request
  'specship/status.md', // my work: state, approvals, pull request, drift, unsent metrics
] as const;

/**
 * Skills the installer writes (AUTHG-DOC, REQ-AUTHG-007). Paths are relative
 * to the skills dir and mirror the repo's `skills/` layout. SpecShip-lite ships
 * exactly `spec-author` (REQ-LITE-012.A2) — the `design-md` skill went with the
 * Claude Design import (REQ-LITE-004).
 */
export const SHIPPED_SKILLS = [
  'spec-author/SKILL.md',
  'spec-author/references/template.md', // the fill-in form (DEPTH-DOC)
  'spec-author/references/example.md', // one finished spec that scores 100 (DEPTH-DOC)
  'spec-author/references/format.md',
  'spec-author/references/quality-rubric.md',
  'spec-author/references/gap-questions.md',
  'spec-author/references/review-checklist.md',
  'spec-author/references/properties.md', // the property contract (PROP-DOC)
] as const;

