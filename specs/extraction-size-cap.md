---
id: EXTSIZE-DOC
title: Configurable extraction file-size cap
owner: specship
priority: medium
epicKey: SSHIP-583
jira: SSHIP-901
jira_issue_REQ-EXTSIZE-001: SSHIP-901
jira_fingerprint_REQ-EXTSIZE-001: 598e979c722c44a5
jira_issue_REQ-EXTSIZE-002: SSHIP-908
jira_fingerprint_REQ-EXTSIZE-002: 9c9f575f7a901ab3
jira_issue_REQ-EXTSIZE-003: SSHIP-913
jira_fingerprint_REQ-EXTSIZE-003: 8fd881ae5a771cb1
properties: none — written before the property contract (PROP-DOC); properties are added when a requirement is next changed
---

<!-- id: EXTSIZE-DOC -->
# Configurable extraction file-size cap

Extraction skips any file larger than a fixed 1 MiB and records a
`size_exceeded` warning. The cap keeps generated bundles, minified JS and
vendored files from using up the parser's WASM memory and the worker-recycle
budget. It also drops large hand-written sources, such as a 1.09 MB Rust
`src/app.rs`, and the user can't change it: there is no setting, env var or
flag, so a whole module is missing from the graph.

This makes the cap a runtime setting, `SPECSHIP_MAX_FILE_SIZE`. It resolves
through the existing settings chain (RUNSET-DOC: env var > project
`.specship/settings.json` > install `~/.specship/settings.json` > built-in
default). The built-in default stays 1 MiB, so nothing changes for a user who
hasn't set it. A hard 16 MiB ceiling still protects the parser.

**Non-goals:** per-path or per-language caps (one cap per project); a CLI
flag on `specship index` (the env var already covers one-off runs); turning
the cap off entirely; changing how files are parsed or the WASM heap size.

**Test plan:** unit tests for size-string parsing and clamping; extraction
tests that index a fixture just over and just under the cap through both the
bulk and single-file paths, with the cap set by env var and by project
settings file.

<!-- id: REQ-EXTSIZE-001 -->
## The extraction size cap MUST be configurable through the runtime settings chain

The maximum size of a file that extraction will parse is the value of
`SPECSHIP_MAX_FILE_SIZE`, resolved with RUNSET precedence for the project
being indexed. The same effective cap applies to the bulk path (full
`specship index`) and the single-file path (sync / watcher re-index), so a
file can't be indexed by one path and skipped by the other.

The value is a size string. It is either a plain non-negative integer number
of bytes (`"2097152"`) or an integer with a binary unit suffix `KB` or `MB`,
case-insensitive, where 1 KB = 1024 bytes and 1 MB = 1024 × 1024 bytes
(`"1536KB"`, `"2MB"`). Unset means the built-in default of 1 MiB.

implementations:
  - src/extraction/index.ts:ExtractionOrchestrator.indexAll
  - src/extraction/index.ts:ExtractionOrchestrator.indexFileWithContent

## Acceptance
<!-- id: REQ-EXTSIZE-001.A1 -->
- With no setting anywhere, a 1,048,577-byte source file is skipped with a
  `size_exceeded` warning and a 1,048,576-byte file is indexed. The default
  matches today's behaviour exactly.
<!-- id: REQ-EXTSIZE-001.A2 -->
- With `{"SPECSHIP_MAX_FILE_SIZE":"2MB"}` in `<repo>/.specship/settings.json`,
  a 1.09 MB source file in that repo is parsed by `specship index` and its
  symbols are queryable.
<!-- id: REQ-EXTSIZE-001.A3 -->
- `SPECSHIP_MAX_FILE_SIZE=512KB` as an env var overrides a project file value
  of `"2MB"`, and a 600 KB file is then skipped.
<!-- id: REQ-EXTSIZE-001.A4 -->
- `"2097152"`, `"2048KB"`, `"2mb"` and `"2MB"` all resolve to the same
  2,097,152-byte cap.
<!-- id: REQ-EXTSIZE-001.A5 -->
- With the cap raised, editing an over-default file and letting sync or the
  watcher re-index it keeps it indexed. The single-file path honours the same
  cap as the bulk path.
<!-- id: REQ-EXTSIZE-001.A6 -->
- A file skipped under a lower cap is picked up after the cap is raised by
  either `specship index` or a plain `specship sync`, with no `uninit` /
  `init` and no `--force` needed.

<!-- id: REQ-EXTSIZE-002 -->
## Invalid or excessive cap values MUST fall back safely and say so

A bad setting must never break indexing or silently index nothing. A value
that doesn't parse (non-numeric, negative, zero, an unknown unit) falls back
to the 1 MiB default. A value above the 16 MiB ceiling is clamped to 16 MiB.
In both cases the index run reports one warning naming
`SPECSHIP_MAX_FILE_SIZE`, the rejected value and the cap actually used.

implementations:
  - src/extraction/index.ts:ExtractionOrchestrator.indexAll

## Acceptance
<!-- id: REQ-EXTSIZE-002.A1 -->
- `"abc"`, `"-5"`, `"0"` and `"3GB"` each index with the 1 MiB default and
  produce one warning that names the setting and the value.
<!-- id: REQ-EXTSIZE-002.A2 -->
- `"200MB"` indexes with a 16 MiB cap and produces one warning saying the
  value was clamped to 16 MiB.
<!-- id: REQ-EXTSIZE-002.A3 -->
- An invalid value never aborts `specship index`. The run completes and every
  file under the effective cap is indexed.
<!-- id: REQ-EXTSIZE-002.A4 -->
- The warning appears once per index run, not once per file.

<!-- id: REQ-EXTSIZE-003 -->
## Size-skip warnings MUST tell the user how to raise the cap

The `size_exceeded` warning for a skipped file keeps its code and severity,
so existing summaries and the `files exceeded size limit` label are
unchanged. Its message states the effective cap and names
`SPECSHIP_MAX_FILE_SIZE` as the way to raise it, so a user who finds a file
missing from the graph can fix it without reading source.

implementations:
  - src/extraction/index.ts:ExtractionOrchestrator.indexAll
  - src/extraction/index.ts:ExtractionOrchestrator.indexFileWithContent

## Acceptance
<!-- id: REQ-EXTSIZE-003.A1 -->
- A skipped file's warning has code `size_exceeded`, severity `warning`, and
  a message containing the file's size, the effective cap and the text
  `SPECSHIP_MAX_FILE_SIZE`.
<!-- id: REQ-EXTSIZE-003.A2 -->
- The user-facing docs that list SpecShip's settings document
  `SPECSHIP_MAX_FILE_SIZE`, including its format, the 1 MiB default and the
  16 MiB ceiling, and that it can be set in `.specship/settings.json`.
<!-- id: REQ-EXTSIZE-003.A3 -->
- `CHANGELOG.md` has an `## [Unreleased]` → `### New Features` entry saying
  the file-size limit for indexing is now configurable.
