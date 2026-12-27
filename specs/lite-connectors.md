---
id: CONN-DOC
title: SpecShip-lite — Phase 6 connectors (Bitbucket Data Center, Jenkins, SonarQube)
owner: specship-lite
priority: high
version: 1
---

<!-- id: CONN-DOC -->
# SpecShip-lite — Phase 6 connectors (Bitbucket Data Center, Jenkins, SonarQube)

SpecShip-lite is the single adapter between the developer's ticket and the
enterprise toolchain. Jira already has a connector (`src/jira/`). This phase
adds three more of the same shape: Bitbucket Data Center raises the pull
request, Jenkins runs the full tier and hands its test reports back so links
become `verified`, and SonarQube's quality gate becomes the scanner lane. Each
calls the system's REST API directly with Node's own `fetch`/`https`; no new
package is added (REQ-LITE-001).

Source: *SpecShip assessment and enterprise edition design*, "Toolchain map"
and "Build plan → Phase 6". Confluence is Phase 7 and out of scope.

Exit for the phase (shared with GATE-DOC, REQ-GATE-009): one ticket goes from a
Jira key to a Bitbucket pull request with two approvals, and Jenkins promotes
its links to `verified`. The suite proves it against local stub servers; no
test ever calls a real system.

Notes on the reading of the design (each `[needs review]`):

- Bitbucket Data Center authenticates with an HTTP access token sent as
  `Bearer`; SonarQube with a user token sent as `Bearer` (SonarQube 10+);
  Jenkins with a user name and API token sent as HTTP Basic, because Jenkins
  has no bearer scheme. `[needs review]`
- "Reads review and build status" is read as: approvals counted from the pull
  request's reviewers, build results from the build-status API, and the merge
  check's vetoes from the pull request's merge endpoint. `[needs review]`
- A Jenkins result of `FAILURE` or `UNSTABLE` still has its reports ingested,
  so the failing tests turn their links `broken`; the lane is `failed`, never
  `skipped`. `ABORTED`, a cancelled queue item and a poll timeout are `skipped`
  with the reason. `[needs review]`

**Non-goals:**

- Bitbucket Cloud, OAuth, and the Confluence connector (Phase 7).
- MCP tools for Bitbucket, Jenkins and SonarQube. The interactive agent reads
  their results through `specship` commands and the status door; writes happen
  only in workflow stages (GUARD-DOC, REQ-GUARD-008). The opt-in tool pattern
  stays Jira's alone for now.
- Merging a pull request. People merge; SpecShip never does.
- Nightly scheduling of the long property and mutation runs. Jenkins owns the
  schedule; the connector triggers and reads one job.

<!-- id: REQ-CONN-001 -->
## Every connector MUST share one guarded transport and one credential pattern

Credentials live in one owner-only file per system under `~/.specship/`
(`bitbucket.json`, `jenkins.json`, `sonarqube.json`; overridable with
`SPECSHIP_<SYSTEM>_CONFIG`), with `SPECSHIP_<SYSTEM>_*` environment overrides
for Jenkins agents. Non-secret settings (project, repository, job, project
key, target branch, base URL) may also sit under `connectors.<system>` in
`specship.config.json`, which wins for the repository's identity fields; a
credential placed there is rejected. Every request is pinned to the configured
host, never follows a redirect, carries a time limit, can use a custom CA
bundle or the insecure opt-in exactly as Jira Data Center does, and never puts
a token in a message. A failure is reported as a kind (`auth`, `permission`,
`not-found`, `timeout`, `network`, `redirect`, `http`, `config`) and a lane
that fails to reach its system becomes `skipped` with that reason — never a
pass.

implementations:
  - src/connectors/http.ts:ConnectorHttp
  - src/connectors/http.ts:resolveRequestUrl
  - src/connectors/http.ts:redactSecret
  - src/connectors/config.ts:resolveConnectorSettings
  - src/connectors/config.ts:saveConnectorConfig
  - src/connectors/types.ts:skippedLane

verifies:
  - __tests__/connectors/connector-http.test.ts:reqConn001A1
  - __tests__/connectors/connector-http.test.ts:reqConn001A2
  - __tests__/connectors/connector-http.test.ts:reqConn001A3
  - __tests__/connectors/connector-http.test.ts:reqConn001A4
  - __tests__/connectors/connector-http.test.ts:reqConn001A5
  - __tests__/connectors/connector-http.test.ts:reqConn001A6
  - __tests__/connectors/connector-properties.test.ts:reqConn001P1
  - __tests__/connectors/connector-properties.test.ts:reqConn001P2

## Acceptance
<!-- id: REQ-CONN-001.A1 -->
- A saved connector file has mode `0600`, and an environment variable overrides the file field by field; with neither a base URL nor a token the system is reported as not configured, naming the missing field.
<!-- id: REQ-CONN-001.A2 -->
- `specship.config.json` naming `token`, `password`, `secret`, `pat` or `apiToken` under `connectors.<system>` is a configuration error that names the key and leaves its value out of the message; its `project`, `repo`, `job` and `projectKey` win over the user file and the environment.
<!-- id: REQ-CONN-001.A3 -->
- A redirect response is refused and not followed, and an absolute URL on another host or scheme (such as a Jenkins `Location` header) is refused before any request is sent.
<!-- id: REQ-CONN-001.A4 -->
- HTTP 401 is `auth`, 403 is `permission`, 404 is `not-found`, a response slower than the time limit is `timeout`, a refused connection is `network`; none of the messages contains the token, and each becomes a `skipped` lane carrying the reason.
<!-- id: REQ-CONN-001.A5 -->
- With a custom CA bundle the connector completes a request against a TLS server signed by that CA, and an unreadable CA path is a configuration error naming the path.
<!-- id: REQ-CONN-001.A6 -->
- Bitbucket and SonarQube requests carry `Authorization: Bearer <token>`, Jenkins requests carry HTTP Basic built from the user and token, and the header is sent only to the configured host.

## Properties
<!-- id: REQ-CONN-001.P1 -->
- Whatever path or URL a caller passes, the request either goes to the configured scheme, host and port or is refused before it is sent.
  kind: invariant
  target: src/connectors/http.ts:resolveRequestUrl
  inputs: base URL from http or https on hosts a.example or b.example with port 1..65535 and a context path of 0..2 segments; target string of length 0..120 that is a relative path, an absolute URL on the same or another host, a protocol-relative URL, or a path holding `..` or `@`
  oracle: result.refused or sameOrigin(new URL(result.url), new URL(base))
  covers: A3
  tags: security
<!-- id: REQ-CONN-001.P2 -->
- No message the connector produces contains the token, whatever the token and whatever text surrounds it.
  kind: invariant
  target: src/connectors/http.ts:redactSecret
  inputs: token string of length 8..64 from printable ASCII; message text of length 0..300 holding the token 0..3 times at any offset
  oracle: occurrences(token, output) == 0 and output.length <= input.length + 16 * occurrences(token, input)
  covers: A4
  tags: security

<!-- id: REQ-CONN-002 -->
## The Bitbucket Data Center connector MUST raise the pull request and read its review and build status

`BitbucketClient` speaks the Data Center REST API (`/rest/api/1.0`,
`/rest/build-status/1.0`) for one configured project and repository. It is the
`GitHostConnector` that `raisePullRequest` (REQ-JIRA-006) was waiting for: the
pull request goes from the pushed branch to the target branch (default
`main`), its title carries the Jira key and its description carries the key on
its own line plus the quality report summary.

properties: none — each call maps one request to one response shape; the response classes are examples against the stub, and the host lock and token rules are the properties of REQ-CONN-001

implementations:
  - src/connectors/bitbucket.ts:BitbucketClient
  - src/connectors/bitbucket.ts:bitbucketGitHost
  - src/connectors/bitbucket.ts:buildBitbucketPrDescription

verifies:
  - __tests__/connectors/bitbucket.test.ts:reqConn002A1
  - __tests__/connectors/bitbucket.test.ts:reqConn002A2
  - __tests__/connectors/bitbucket.test.ts:reqConn002A3
  - __tests__/connectors/bitbucket.test.ts:reqConn002A4

## Acceptance
<!-- id: REQ-CONN-002.A1 -->
- Creating a pull request posts `fromRef` `refs/heads/<branch>` and `toRef` `refs/heads/<target>` for the configured project and repository, and returns the pull request's id and web URL.
<!-- id: REQ-CONN-002.A2 -->
- The description holds `Jira: <KEY>` on its own line and the quality report summary (run status, stages, approvals, tests); a bypassed commit is listed in it.
<!-- id: REQ-CONN-002.A3 -->
- The status read returns the state, the number of approving reviewers, the build results of the head commit counted as successful, failed and in progress, and whether Bitbucket's merge check allows the merge with its veto messages.
<!-- id: REQ-CONN-002.A4 -->
- A 409 for an existing pull request, or any other error, comes back as `{ ok: false }` with a reason and no throw, so `raisePullRequest` reports `create-failed` and leaves the branch intact.

<!-- id: REQ-CONN-003 -->
## The Jenkins connector MUST run a job and hand its test reports to the verify ingest

`JenkinsClient` triggers the configured job (a folder path `a/b` is
`/job/a/job/b`) with parameters, follows the queue item to its build, polls
the build until it settles, and downloads the archived artifacts that match
the report patterns. `specship jenkins run` ingests each downloaded report
through the same path as `specship verify --report` (vitest JSON, JUnit XML,
`go test -json`), so Jenkins promotes links to `verified` and demotes them to
`broken`. The pipeline pulse's release lane reads the job's last build when
Jenkins is configured.

properties: none — the queue-then-build walk is a fixed sequence of three request shapes with a bounded poll; each terminal state is an example against the stub

implementations:
  - src/connectors/jenkins.ts:JenkinsClient
  - src/connectors/jenkins.ts:runJenkinsVerification
  - src/connectors/jenkins.ts:jenkinsJobPath
  - src/pulse/pulse.ts:checkRelease
  - src/lifecycle/cli.ts:registerPhase6Commands

verifies:
  - __tests__/connectors/jenkins.test.ts:reqConn003A1
  - __tests__/connectors/jenkins.test.ts:reqConn003A2
  - __tests__/connectors/jenkins.test.ts:reqConn003A3
  - __tests__/connectors/jenkins.test.ts:reqConn003A4
  - __tests__/connectors/jenkins.test.ts:reqConn003A5

## Acceptance
<!-- id: REQ-CONN-003.A1 -->
- A trigger posts to `/job/<a>/job/<b>/buildWithParameters` with the parameters, follows the `Location` queue item until it names a build, and polls that build until `building` is false.
<!-- id: REQ-CONN-003.A2 -->
- Artifacts matching the report patterns are downloaded into the target directory under their relative paths; none matching is reported as `skipped` with the reason "no test reports archived", never as a pass.
<!-- id: REQ-CONN-003.A3 -->
- `SUCCESS` is a `passed` lane, `FAILURE` and `UNSTABLE` are `failed` with their reports still ingested, and `ABORTED`, a cancelled queue item or a poll past the time limit is `skipped` with the reason.
<!-- id: REQ-CONN-003.A4 -->
- `specship jenkins run` on an initialised project ingests the downloaded reports, and a `tests` link whose test passed in Jenkins becomes `verified` with the report as its source.
<!-- id: REQ-CONN-003.A5 -->
- With Jenkins configured, the pulse release lane is `ok` for a last build of `SUCCESS` and `fail` for `FAILURE`, naming the build number; without it the lane keeps its "no CI connector configured" skip.

<!-- id: REQ-CONN-004 -->
## The SonarQube connector MUST turn the branch quality gate into the scanner lane

`SonarQubeClient` reads `/api/qualitygates/project_status` for the configured
project key and branch, and the branch's new issues counted by severity from
`/api/issues/search`. `specship sonar gate` prints the lane and exits non-zero
when it failed.

properties: none — the lane is a three-way mapping of the gate status plus a count read; each status is an example against the stub

implementations:
  - src/connectors/sonarqube.ts:SonarQubeClient
  - src/connectors/sonarqube.ts:sonarLane

verifies:
  - __tests__/connectors/sonarqube.test.ts:reqConn004A1
  - __tests__/connectors/sonarqube.test.ts:reqConn004A2
  - __tests__/connectors/sonarqube.test.ts:reqConn004A3

## Acceptance
<!-- id: REQ-CONN-004.A1 -->
- A gate status `OK` is a `passed` lane and `ERROR` is `failed`, naming each failing condition's metric, actual value and threshold.
<!-- id: REQ-CONN-004.A2 -->
- New issues on the branch are counted by severity (`BLOCKER`, `CRITICAL`, `MAJOR`, `MINOR`, `INFO`) and reported with the lane.
<!-- id: REQ-CONN-004.A3 -->
- A gate status `NONE`, an unknown project, or an unreachable server is a `skipped` lane with the reason, never `passed`.

<!-- id: REQ-CONN-005 -->
## `specship connect <system>` MUST configure and test each connector

One command replaces a setup flow per system: `specship connect bitbucket |
jenkins | sonarqube | jira` writes the given fields to that system's owner-only
file and then makes one read-only call to prove the credentials work.
`--test-only` tests what is already configured without writing.

properties: none — the command writes one file and makes one probe; each system and each outcome is an example against the stub

implementations:
  - src/connectors/connect.ts:runConnect
  - src/lifecycle/cli.ts:registerPhase6Commands

verifies:
  - __tests__/connectors/connect-cli.test.ts:reqConn005A1
  - __tests__/connectors/connect-cli.test.ts:reqConn005A2
  - __tests__/connectors/connect-cli.test.ts:reqConn005A3

## Acceptance
<!-- id: REQ-CONN-005.A1 -->
- `connect bitbucket --base-url … --token … --project … --repo …` writes `bitbucket.json` with mode `0600`, probes the repository, and prints the repository it reached without printing the token.
<!-- id: REQ-CONN-005.A2 -->
- A probe that fails prints the failure kind and reason and exits non-zero; the fields are still saved so the user can fix one and re-run with `--test-only`.
<!-- id: REQ-CONN-005.A3 -->
- An unknown system exits non-zero naming the four known systems, and `--test-only` on a system with nothing configured reports it as not configured.
