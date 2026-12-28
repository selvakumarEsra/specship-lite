---
id: INSTENT-DOC
title: SpecShip-lite — optional enterprise systems at install
owner: specship-lite
priority: high
version: 1
---

<!-- id: INSTENT-DOC -->
# SpecShip-lite — optional enterprise systems at install

The enterprise pipeline reaches four systems: Nexus for packages, and Bitbucket,
Jenkins and SonarQube for the pull request, build and quality gate. Each has its
own setup command today (`specship nexus connect`, `specship connect <system>`).
A new user should not have to discover them. The interactive install asks for
each one, and every question is optional: SpecShip-lite installs and runs with
none of them.

Source: user directive, 2026-12-28 — "Nexus address, Bitbucket, Jenkins and
SonarQube: keep it optional and collect these data as part of installation".

**Non-goals:** new storage for these settings (the existing owner-only files
under `~/.specship/` are reused); Confluence and JIRA, which keep their own
setup; failing or blocking the install on any of these systems.

<!-- id: REQ-INSTENT-001 -->
## The interactive install MUST offer to set up each enterprise system, all optional

After the agent wiring, the install asks once whether to set up enterprise
systems now. On yes, it asks about Nexus, Bitbucket, Jenkins and SonarQube in
turn. Each starts with a yes/no question that defaults to no. A system that is
already configured is named and not asked about again. A non-interactive
install (`--yes`, or no terminal) asks nothing and says how to set them up
later.

properties: none — the questions are a fixed sequence over four systems; an example per branch (declined, accepted, already configured, non-interactive) covers it

implementations:
  - src/installer/enterprise-setup.ts:planEnterpriseSetup
  - src/installer/enterprise-setup.ts:runEnterpriseSetup

verifies:
  - __tests__/install-enterprise.test.ts:reqInstent001A1
  - __tests__/install-enterprise.test.ts:reqInstent001A2
  - __tests__/install-enterprise.test.ts:reqInstent001A3

## Acceptance
<!-- id: REQ-INSTENT-001.A1 -->
- Declining the first question, or each system's question, writes nothing and the install completes.
<!-- id: REQ-INSTENT-001.A2 -->
- A system whose settings already resolve is reported as configured, with the command to change it, and is not asked about.
<!-- id: REQ-INSTENT-001.A3 -->
- With `--yes` or no terminal, no question is asked, nothing is written, and the install names `specship nexus connect` and `specship connect <system>` for later.

<!-- id: REQ-INSTENT-002 -->
## Answers MUST be saved where the existing commands save them

The answers go through the same functions as `specship nexus connect` and
`specship connect <system>`, so the files, field names and owner-only mode are
identical. Nexus asks for the base URL, an optional user and token, and the
repository for each of npm, Maven, PyPI and Go (each optional). Bitbucket asks
for the base URL, token, project and repository. Jenkins asks for the base URL,
user, token and job. SonarQube asks for the base URL, token and project key.
Tokens are read without echo. A blank base URL skips that system.

properties: none — each system maps a fixed list of prompts onto its existing save function; one example per system covers it

implementations:
  - src/installer/enterprise-setup.ts:ENTERPRISE_QUESTIONS
  - src/installer/enterprise-setup.ts:saveEnterpriseAnswers

verifies:
  - __tests__/install-enterprise.test.ts:reqInstent002A1
  - __tests__/install-enterprise.test.ts:reqInstent002A2
  - __tests__/install-enterprise.test.ts:reqInstent002A3

## Acceptance
<!-- id: REQ-INSTENT-002.A1 -->
- Answers for Bitbucket, Jenkins and SonarQube land in `~/.specship/<system>.json` with the same fields `specship connect` writes, and the file is mode 0600.
<!-- id: REQ-INSTENT-002.A2 -->
- Nexus answers land in `~/.specship/nexus.json` with `baseUrl`, `user`, `token` and `repositories.<ecosystem>`, and an ecosystem left blank is absent.
<!-- id: REQ-INSTENT-002.A3 -->
- A blank base URL saves nothing for that system, and a token prompt is a masked prompt.

<!-- id: REQ-INSTENT-003 -->
## A saved connector MUST be tested once, and a failed test MUST NOT fail the install

After saving Bitbucket, Jenkins or SonarQube, the install makes the same single
read-only call as `specship connect <system> --test-only` and reports the
result. A failure (unreachable host, bad token, missing field) is reported with
its reason and the command to fix it, and the install continues. Nothing it
prints contains a token.

properties: none — the outcome is pass or fail of one injected call per system; examples cover both and the token redaction

implementations:
  - src/installer/enterprise-setup.ts:runEnterpriseSetup

verifies:
  - __tests__/install-enterprise.test.ts:reqInstent003A1
  - __tests__/install-enterprise.test.ts:reqInstent003A2

## Acceptance
<!-- id: REQ-INSTENT-003.A1 -->
- A passing test is reported as connected; a failing one is reported with its reason and `specship connect <system>`, and the setup goes on to the next system.
<!-- id: REQ-INSTENT-003.A2 -->
- No line the setup prints contains the token that was entered.
