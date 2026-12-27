---
id: CONFL-DOC
title: SpecShip-lite — Phase 7 Confluence Data Center connector
owner: specship-lite
priority: high
version: 1
---

<!-- id: CONFL-DOC -->
# SpecShip-lite — Phase 7 Confluence Data Center connector

Confluence is the fifth system SpecShip-lite adapts to. When a spec is
approved, and again at release, the connector creates or updates one
Confluence page per spec document — the document itself, followed by its
traceability table — plus one page holding the project's flow diagram. It is
built the same way as the Phase 6 connectors (CONN-DOC): the Data Center REST
API with a personal access token, owner-only credentials under `~/.specship/`,
the shared guarded transport, honest failure, opt-in MCP tools and a
confirmation before any write. No package is added (REQ-LITE-001).

Source: *SpecShip assessment and enterprise edition design*, "Toolchain map"
(the Confluence Data Center row) and "Build plan" item 8 (Phase 7). The pilot
itself (two teams for four weeks) is not code and is not part of this spec.

Notes on the reading of the design (each `[needs review]`):

- A spec document is **approved** when its frontmatter says `status:
  approved` (the committed record a release job can read), or when the work
  state holds approval 1 for a requirement in that document (the moment of
  spec approval in the developer's terminal, GATE-DOC REQ-GATE-004). Any other
  document is refused before a request is sent. `[needs review]`
- A page is identified by its exact title in the configured space: `<document
  title> (<document id>)` for a spec, `<project> — flow diagram` for the
  diagram. Confluence keeps titles unique per space, so a title lookup finds
  the page whichever machine published it first. `[needs review]`
- Confluence Data Center has no built-in Mermaid renderer, so the flow diagram
  is published as Mermaid source in a `code` macro. `[needs review]`
- The page body carries no commit id or time, so publishing an unchanged
  document twice produces the same body and sends no write. `[needs review]`

**Non-goals:**

- Confluence Cloud, OAuth, attachments and page deletion. A page whose spec
  document was removed is left alone; people archive pages.
- Reading Confluence edits back into the spec. The spec is the contract; the
  page says so at the top.
- Wiring the publish into a default workflow stage. A stage runs `specship
  confluence publish <doc> --yes` as a `bash` node where a team wants it.

<!-- id: REQ-CONFL-001 -->
## The Confluence connector MUST use the shared credential pattern and guarded transport

`confluence` is a connector system like Bitbucket, Jenkins and SonarQube: its
settings live in the owner-only `~/.specship/confluence.json` (overridable
with `SPECSHIP_CONFLUENCE_CONFIG`), each field can be overridden by a
`SPECSHIP_CONFLUENCE_*` environment variable, and `connectors.confluence` in
`specship.config.json` may hold the non-secret `space` and `parentPage`. It
needs a base URL, a personal access token and a space key. Every request goes
through the shared transport (REQ-CONN-001): `Authorization: Bearer <token>`,
host lock, no redirects, time limit, custom CA. `specship connect confluence`
saves and tests the settings with one read of the space. A timeout, an auth
error or a missing permission makes the publish `skipped` with the reason —
never a success.

properties: none — configuration and transport reuse the Phase 6 code whose host-lock and redaction properties are REQ-CONN-001.P1 and .P2; each Confluence case is an example against the stub

implementations:
  - src/connectors/confluence.ts:ConfluenceClient
  - src/connectors/connect.ts:runConnect
  - src/connectors/config.ts:credentialFilePaths
  - src/guard/guardrails.ts:decideRead

verifies:
  - __tests__/connectors/confluence.test.ts:reqConfl001A1
  - __tests__/connectors/confluence.test.ts:reqConfl001A2
  - __tests__/connectors/confluence.test.ts:reqConfl001A3

## Acceptance
<!-- id: REQ-CONFL-001.A1 -->
- `specship connect confluence --base-url <stub> --token <pat> --space SPEC` writes `confluence.json` with mode `0600`, reads the space with `Authorization: Bearer <pat>` and prints the space's name; without a space key it reports `space` as missing.
<!-- id: REQ-CONFL-001.A2 -->
- A 401, a 403 and a response slower than the time limit each make the publish result `skipped` with `auth`, `permission` or `timeout` in the reason, the token is in none of the output, and the command exits non-zero.
<!-- id: REQ-CONFL-001.A3 -->
- The G12 read guard denies the agent's read tools on `~/.specship/confluence.json`.

<!-- id: REQ-CONFL-002 -->
## Each spec document MUST publish as one storage-format page with its traceability table

The page body is Confluence storage format (XHTML). It opens with an info
panel naming the source file and saying the spec is the contract, then the
document rendered from its Markdown — headings, paragraphs, lists, pipe
tables, inline code and fenced blocks as `code` macros, with the `<!-- id: …
-->` comments dropped and every text character escaped — and ends with the
traceability table: one row per requirement and per acceptance criterion or
property of the document, naming the code that implements it, the tests that
verify it, and its link state from the spec store. The flow diagram page holds
the project's Mermaid flow diagram (FLOWDIAG-DOC) in a `code` macro.

implementations:
  - src/connectors/confluence.ts:markdownToStorage
  - src/connectors/confluence.ts:buildTraceability
  - src/connectors/confluence.ts:buildSpecPage
  - src/connectors/confluence.ts:buildFlowDiagramPage

verifies:
  - __tests__/connectors/confluence.test.ts:reqConfl002A1
  - __tests__/connectors/confluence.test.ts:reqConfl002A2
  - __tests__/connectors/confluence.test.ts:reqConfl002A3
  - __tests__/connectors/confluence-properties.test.ts:reqConfl002P1

## Acceptance
<!-- id: REQ-CONFL-002.A1 -->
- A document with a heading, a bullet list, a pipe table, inline code and a fenced block renders to `<h2>`, `<ul>`, `<table>`, `<code>` and a `code` macro; it keeps none of its `<!-- id: -->` comments, and `a < b & c` reads `a &lt; b &amp; c`.
<!-- id: REQ-CONFL-002.A2 -->
- The traceability table has a row for the requirement and for each of its criteria, naming the implementing symbol, the verifying test and the link state; a criterion with no link reads `not linked`.
<!-- id: REQ-CONFL-002.A3 -->
- The flow diagram page holds the Mermaid source inside a `code` macro's CDATA section, and a `]]>` inside the source is split so the section stays closed exactly once.

## Properties
<!-- id: REQ-CONFL-002.P1 -->
- Whatever Markdown a spec document holds, its rendered page body is well-formed markup: every tag that opens is closed in order, and no raw `<` or `&` is left in text.
  kind: invariant
  target: src/connectors/confluence.ts:markdownToStorage
  inputs: Markdown text of 0..40 lines, each a heading, a bullet, a numbered item, a pipe-table row, a fence marker, an id comment or free text drawn from printable ASCII including `<`, `>`, `&`, `*`, `` ` ``, `|`, `[`, `]` and `]]>`
  oracle: wellFormed(result)
  covers: A1
  tags: security

<!-- id: REQ-CONFL-003 -->
## Only an approved spec document MAY be published

Before any request, the publish checks the document is approved: its
frontmatter says `status: approved`, or the work state records approval 1 for
a requirement in it. Otherwise it is refused with a reason naming both ways to
approve, and the stub sees no request.

properties: none — a two-source boolean check; one example per source and one refusal

implementations:
  - src/connectors/confluence.ts:documentApproval
  - src/connectors/confluence.ts:planConfluencePublish

verifies:
  - __tests__/connectors/confluence.test.ts:reqConfl003A1
  - __tests__/connectors/confluence.test.ts:reqConfl003A2

## Acceptance
<!-- id: REQ-CONFL-003.A1 -->
- A document with no `status: approved` and no approval 1 for its requirements is refused naming `status: approved` and `specship approve`, and the stub records zero requests.
<!-- id: REQ-CONFL-003.A2 -->
- The same document publishes once its frontmatter says `status: approved`, and a different unmarked document publishes while the work state holds approval 1 for one of its requirements.

<!-- id: REQ-CONFL-004 -->
## Re-publishing MUST update the page in place, never create a duplicate

The page is looked up by its exact title in the space. None found: it is
created under the configured parent page. Found: it is updated with `PUT`
carrying the current version number plus one, and the version message carries
the body's fingerprint. A found page whose version message already carries the
same fingerprint is left alone — no write. A version conflict (HTTP 409) is
reported for that page and not retried.

properties: none — a three-way decision on one lookup; the stub drives each branch, and the body fingerprint is a hash of a deterministic render

implementations:
  - src/connectors/confluence.ts:ConfluenceClient
  - src/connectors/confluence.ts:publishPage

verifies:
  - __tests__/connectors/confluence.test.ts:reqConfl004A1
  - __tests__/connectors/confluence.test.ts:reqConfl004A2
  - __tests__/connectors/confluence.test.ts:reqConfl004A3

## Acceptance
<!-- id: REQ-CONFL-004.A1 -->
- The first publish creates the spec page and the flow diagram page under the parent page; after the spec changes, the second publish sends a `PUT` with version 2 and the space still holds two pages.
<!-- id: REQ-CONFL-004.A2 -->
- Publishing an unchanged document again reports `unchanged` for both pages and sends no `POST` or `PUT`.
<!-- id: REQ-CONFL-004.A3 -->
- When Confluence answers the update with HTTP 409, the result names the page and `conflict`, and exactly one `PUT` was sent.

<!-- id: REQ-CONFL-005 -->
## Every write MUST be confirmed, and the interactive agent MUST get read-only Confluence tools

`specship confluence publish <document>` shows the plan — each page and
whether it will be created, updated or left unchanged — and asks before it
writes; `--yes` confirms up front, `--dry-run` never writes, and with neither
and no terminal to ask on it refuses. The MCP tools exist only when the
Confluence integration is enabled (`specship install --with-confluence`, which
sets `SPECSHIP_INTEGRATIONS=confluence`): `specship_confluence_preview` is
read-only and returns the plan with its fingerprint; `specship_confluence_publish`
writes only when called with `confirm: true` and the fingerprint of the plan as
it stands now. The guard denies `specship_confluence_publish` in the
interactive session (G10); the write belongs to a workflow stage or to the
developer's terminal.

properties: none — a confirmation gate over a fixed plan; one example per path

implementations:
  - src/connectors/confluence.ts:publishConfluenceDocument
  - src/lifecycle/cli.ts:registerPhase6Commands
  - src/mcp/confluence-tools.ts:handleSpecshipConfluencePreview
  - src/mcp/confluence-tools.ts:handleSpecshipConfluencePublish
  - src/guard/guardrails.ts:decideMcpTool

verifies:
  - __tests__/connectors/confluence-cli.test.ts:reqConfl005A1
  - __tests__/connectors/confluence-cli.test.ts:reqConfl005A2
  - __tests__/connectors/confluence-cli.test.ts:reqConfl005A3

## Acceptance
<!-- id: REQ-CONFL-005.A1 -->
- Run with no terminal and without `--yes`, `specship confluence publish` prints the plan, refuses naming `--yes`, and sends no write; `--dry-run` prints the plan and sends no write; `--yes` publishes.
<!-- id: REQ-CONFL-005.A2 -->
- Without the Confluence integration neither tool is listed; with it, `specship_confluence_publish` without `confirm: true`, or with a fingerprint that no longer matches the plan, writes nothing and says so, and with both it publishes.
<!-- id: REQ-CONFL-005.A3 -->
- The guard denies `specship_confluence_publish` under any host prefix as G10, and `specship_confluence_preview` passes.
