/**
 * Phase 6/7 CLI surface (CONN-DOC, CONFL-DOC, GATE-DOC, GUARD-DOC): `connect`,
 * `jenkins`, `sonar`, `bitbucket`, `confluence`, `start`, `approve`, `reject`, `bypass`, `build`,
 * `ship`, `work` and the internal `guard` hook command. Registered from
 * `bin/specship.ts` in one call so the shared CLI file stays untouched
 * otherwise.
 */

import * as path from 'path';
import { randomUUID } from 'crypto';
import type { Command } from 'commander';
import { getSpecShipDir, isInitialized } from '../directory';

function out(line = ''): void {
  // eslint-disable-next-line no-console
  console.log(line);
}

function fail(message: string, code = 1): never {
  // eslint-disable-next-line no-console
  console.error(message);
  process.exit(code);
}

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return '';
  const chunks: Buffer[] = [];
  try {
    for await (const c of process.stdin) chunks.push(c as Buffer);
  } catch {
    /* no stdin */
  }
  return Buffer.concat(chunks).toString('utf-8');
}

function rootOf(p?: string): string {
  return path.resolve(p ?? process.cwd());
}

/** The readiness gate as a plain check (`specship ready`). */
async function readinessCheck(projectRoot: string, requirement: string): Promise<{ ready: boolean; findings: string[]; confirm: string[]; confirmCount: number }> {
  const { assessReadinessFromFile } = await import('../spec-quality/readiness');
  const { formatConfirm } = await import('../spec-depth/cases');
  const { openIndexCodeView } = await import('../properties/open-index');
  const opened = await openIndexCodeView(projectRoot);
  try {
    const r = assessReadinessFromFile(projectRoot, requirement, new Set(), opened?.view ?? null);
    return { ready: r.ready, findings: r.reasons.length ? r.reasons : r.ready ? [] : ['not ready (see `specship ready`)'], confirm: formatConfirm(r.confirm), confirmCount: r.confirm.length };
  } finally {
    opened?.close();
  }
}

async function openExecutor(projectRoot: string) {
  const { default: SpecShip } = await import('../index');
  const { WorkflowExecutor } = await import('../workflows/executor');
  const { WorktreeProvider } = await import('../isolation/worktree');
  const cg = await SpecShip.open(projectRoot);
  const specQueries = cg.getSpecQueries();
  const executor = new WorkflowExecutor(specQueries, new WorktreeProvider(specQueries), projectRoot);
  return { cg, specQueries, executor };
}

function runVariables(projectRoot: string, runId: string): Record<string, string> {
  return { ARTIFACTS_DIR: path.join(getSpecShipDir(projectRoot), 'artifacts'), CONTEXT: projectRoot, RUN_ID: runId };
}

/** Resume the paused build run after approval 2 / a rejection; settles the work state. */
async function resumeBuildRun(projectRoot: string, runId: string, mode: 'approve' | 'reject', text?: string): Promise<string> {
  const { loadWorkflowByName } = await import('../workflows/discovery');
  const { cg, specQueries, executor } = await openExecutor(projectRoot);
  try {
    const run = specQueries.getWorkflowRunById(runId);
    if (!run) return 'missing';
    const loaded = loadWorkflowByName(projectRoot, run.workflowName);
    if (!loaded) return 'missing';
    if (mode === 'approve') executor.approve(runId, text);
    else executor.reject(runId, text);
    await executor.resume(loaded.workflow, runId, {
      projectRoot,
      inputs: run.inputs,
      variables: runVariables(projectRoot, runId),
    });
    // The returned run object is the in-memory start snapshot; the store has the settled status.
    return specQueries.getWorkflowRunById(runId)?.status ?? 'unknown';
  } finally {
    cg.destroy();
  }
}

export function registerPhase6Commands(program: Command): void {
  // -------------------------------------------------------------------------
  // connect (REQ-CONN-005)
  // -------------------------------------------------------------------------
  program
    .command('connect <system>')
    .description('Configure and test a connector: bitbucket | jenkins | sonarqube | confluence | jira (credentials go to ~/.specship/<system>.json, owner-only)')
    .option('--base-url <url>', 'Server base URL (include any context path)')
    .option('--token <token>', 'HTTP access token (Bitbucket), API token (Jenkins), user token (SonarQube) or personal access token (Confluence, Jira)')
    .option('--user <name>', 'Jenkins user the API token belongs to')
    .option('--project <key>', 'Bitbucket project key (or Jira project)')
    .option('--repo <slug>', 'Bitbucket repository slug')
    .option('--target-branch <name>', 'Bitbucket branch pull requests target (default main)')
    .option('--job <path>', 'Jenkins job (folders as a/b)')
    .option('--project-key <key>', 'SonarQube project key')
    .option('--space <key>', 'Confluence space key')
    .option('--parent-page <id>', 'Confluence page id new pages are created under')
    .option('--ca-cert <pem>', 'Custom CA bundle for a corporate TLS certificate')
    .option('--insecure-tls', 'Disable TLS verification (last resort)')
    .option('--test-only', 'Test what is configured; write nothing')
    .action(async (system: string, o: Record<string, string | boolean | undefined>) => {
      const { runConnect } = await import('../connectors/connect');
      const r = await runConnect(system, {
        baseUrl: o.baseUrl as string | undefined,
        token: o.token as string | undefined,
        user: o.user as string | undefined,
        project: o.project as string | undefined,
        repo: o.repo as string | undefined,
        targetBranch: o.targetBranch as string | undefined,
        job: o.job as string | undefined,
        projectKey: o.projectKey as string | undefined,
        space: o.space as string | undefined,
        parentPage: o.parentPage as string | undefined,
        caCert: o.caCert as string | undefined,
        insecureTls: Boolean(o.insecureTls),
        testOnly: Boolean(o.testOnly),
      });
      for (const l of r.lines) out(l);
      if (!r.ok) process.exit(1);
    });

  // -------------------------------------------------------------------------
  // jenkins (REQ-CONN-003)
  // -------------------------------------------------------------------------
  program
    .command('jenkins <action>')
    .description('Jenkins: run (trigger the job, wait, fetch its test reports and ingest them) | last (the last build\'s result)')
    .option('-p, --path <path>', 'Project path')
    .option('--param <kv...>', 'Build parameter KEY=VALUE (repeatable)')
    .option('--reports <globs>', 'Comma-separated artifact patterns for test reports')
    .option('--timeout <ms>', 'Give up waiting after this many ms (default 30 min)')
    .option('--poll <ms>', 'Poll interval in ms (default 2000)')
    .option('--no-ingest', 'Download the reports without ingesting them')
    .option('-j, --json', 'Output as JSON')
    .action(async (action: string, o: { path?: string; param?: string[]; reports?: string; timeout?: string; poll?: string; ingest?: boolean; json?: boolean }) => {
      const projectRoot = rootOf(o.path);
      const { JenkinsClient, runJenkinsVerification } = await import('../connectors/jenkins');
      const { mergeConnectorSettings } = await import('../connectors/config');
      const { skippedLane } = await import('../connectors/types');
      let client;
      try {
        client = JenkinsClient.fromConfig(projectRoot);
      } catch (err) {
        const lane = skippedLane('jenkins', err);
        if (o.json) out(JSON.stringify(lane, null, 2));
        else out(`jenkins: skipped — ${lane.reason}`);
        process.exit(1);
      }
      if (action === 'last') {
        try {
          const b = await client.lastBuild();
          out(o.json ? JSON.stringify(b, null, 2) : `Jenkins ${client.job} #${b.number}: ${b.building ? 'building' : b.result}`);
          return;
        } catch (err) {
          out(`jenkins: skipped — ${skippedLane('jenkins', err).reason}`);
          process.exit(1);
        }
      }
      if (action !== 'run') fail(`Unknown jenkins action "${action}" — use run or last`);
      const params: Record<string, string> = {};
      for (const kv of o.param ?? []) {
        const i = kv.indexOf('=');
        if (i <= 0) fail(`--param must be KEY=VALUE (got "${kv}")`);
        params[kv.slice(0, i)] = kv.slice(i + 1);
      }
      const settings = mergeConnectorSettings('jenkins', projectRoot);
      const patterns = o.reports ? o.reports.split(',').map((s) => s.trim()).filter(Boolean) : settings.reports;
      const destDir = path.join(getSpecShipDir(projectRoot), 'reports', 'jenkins', String(Date.now()));
      let cg: import('../index').SpecShip | null = null;
      if (o.ingest !== false) {
        if (!isInitialized(projectRoot)) fail(`SpecShip not initialized in ${projectRoot}; run "specship init" or pass --no-ingest.`);
        const { default: SpecShip } = await import('../index');
        cg = await SpecShip.open(projectRoot);
      }
      const ingestCounts = { promoted: [] as string[], demoted: [] as string[] };
      try {
        const lane = await runJenkinsVerification({
          client,
          params,
          reportPatterns: patterns,
          destDir,
          timeoutMs: o.timeout ? Number(o.timeout) : undefined,
          pollMs: o.poll ? Number(o.poll) : undefined,
          ingest: cg
            ? (file) => {
                const r = cg!.verifyFromReport(file, { runId: `jenkins:${client.job}` });
                ingestCounts.promoted.push(...r.promoted.map((p) => p.specId));
                ingestCounts.demoted.push(...r.demoted.map((d) => d.specId));
                return { promoted: r.promoted.length, demoted: r.demoted.length };
              }
            : undefined,
        });
        if (o.json) out(JSON.stringify({ ...lane, promotedSpecs: ingestCounts.promoted, demotedSpecs: ingestCounts.demoted }, null, 2));
        else {
          out(`jenkins: ${lane.status}${lane.reason ? ` — ${lane.reason}` : ''}`);
          for (const s of ingestCounts.promoted) out(`  verified  ${s}`);
          for (const s of ingestCounts.demoted) out(`  broken    ${s}`);
        }
        if (lane.status !== 'passed') process.exitCode = 1;
      } finally {
        cg?.destroy();
      }
    });

  // -------------------------------------------------------------------------
  // sonar (REQ-CONN-004)
  // -------------------------------------------------------------------------
  program
    .command('sonar <action>')
    .description('SonarQube: gate — the branch quality gate and new issues by severity as the scanner lane (exits non-zero unless passed)')
    .option('-p, --path <path>', 'Project path')
    .option('--branch <name>', 'Branch to read (default: the project\'s main branch)')
    .option('-j, --json', 'Output as JSON')
    .action(async (action: string, o: { path?: string; branch?: string; json?: boolean }) => {
      if (action !== 'gate') fail(`Unknown sonar action "${action}" — use gate`);
      const { SonarQubeClient, sonarLane } = await import('../connectors/sonarqube');
      const { skippedLane } = await import('../connectors/types');
      let lane;
      try {
        lane = await sonarLane(SonarQubeClient.fromConfig(rootOf(o.path)), o.branch);
      } catch (err) {
        lane = skippedLane('scanner', err);
      }
      if (o.json) out(JSON.stringify(lane, null, 2));
      else {
        out(`scanner: ${lane.status}${lane.reason ? ` — ${lane.reason}` : ''}`);
        const issues = (lane.details as { newIssues?: Record<string, number> } | undefined)?.newIssues;
        if (issues) out(`  new issues: ${Object.entries(issues).map(([k, v]) => `${k} ${v}`).join(', ')}`);
      }
      if (lane.status !== 'passed') process.exit(1);
    });

  // -------------------------------------------------------------------------
  // confluence (CONFL-DOC, REQ-CONFL-005)
  // -------------------------------------------------------------------------
  program
    .command('confluence <action> <document>')
    .description('Confluence Data Center: publish an approved spec document (a doc id or a specs/ file) as a page with its traceability table, plus the flow diagram page. Shows the plan and asks before writing.')
    .option('-p, --path <path>', 'Project path')
    .option('-y, --yes', 'Confirm the write without asking')
    .option('--dry-run', 'Show the plan; write nothing')
    .option('--no-diagram', 'Do not publish the flow diagram page')
    .option('-j, --json', 'Output as JSON')
    .action(async (action: string, document: string, o: { path?: string; yes?: boolean; dryRun?: boolean; diagram?: boolean; json?: boolean }) => {
      if (action !== 'publish' && action !== 'preview') fail(`Unknown confluence action "${action}" — use publish or preview`);
      const projectRoot = rootOf(o.path);
      const c = await import('../connectors/confluence');
      let client: import('../connectors/confluence').ConfluenceClient;
      try {
        client = c.ConfluenceClient.fromConfig(projectRoot);
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        if (o.json) out(JSON.stringify({ status: 'skipped', reason }, null, 2));
        else out(`Confluence publish skipped — config: ${reason}`);
        process.exit(1);
      }
      let ctx: Awaited<ReturnType<typeof c.openPublishContext>>;
      try {
        ctx = await c.openPublishContext(projectRoot);
      } catch (err) {
        fail(err instanceof Error ? err.message : String(err));
      }
      try {
        const outcome = await c.publishConfluenceDocument({
          projectRoot,
          document,
          client,
          context: ctx,
          dryRun: action === 'preview' || o.dryRun === true,
          withDiagram: o.diagram !== false,
          confirm: async (plan) => {
            if (o.yes) return true;
            if (!process.stdin.isTTY || !process.stdout.isTTY) {
              out('Refusing to write to Confluence without a confirmation: no terminal to ask on. Re-run with --yes to confirm, or --dry-run to only show the plan.');
              return false;
            }
            for (const l of c.describePlan(plan)) out(l);
            const readline = await import('readline');
            const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
            const answer = await new Promise<string>((resolve) => rl.question('Publish these pages to Confluence? [y/N] ', resolve));
            rl.close();
            return /^y(es)?$/i.test(answer.trim());
          },
        });
        if (o.json) out(JSON.stringify({ status: outcome.status, reason: outcome.reason, fingerprint: outcome.plan?.fingerprint, pages: outcome.pages ?? outcome.plan?.pages.map((p) => ({ title: p.title, action: p.action, pageId: p.pageId })) }, null, 2));
        else for (const l of outcome.lines) out(l);
        if (outcome.status !== 'published' && outcome.status !== 'planned') process.exit(1);
      } finally {
        ctx.close();
      }
    });

  // -------------------------------------------------------------------------
  // bitbucket (REQ-CONN-002)
  // -------------------------------------------------------------------------
  program
    .command('bitbucket <action> [id]')
    .description('Bitbucket Data Center: pr <id> — a pull request\'s approvals, build results and merge check')
    .option('-p, --path <path>', 'Project path')
    .option('-j, --json', 'Output as JSON')
    .action(async (action: string, id: string | undefined, o: { path?: string; json?: boolean }) => {
      if (action !== 'pr') fail(`Unknown bitbucket action "${action}" — use pr <id>`);
      const projectRoot = rootOf(o.path);
      const { readWorkState } = await import('../guard/work-state');
      const prId = id ? Number(id) : readWorkState(projectRoot).pullRequest?.id;
      if (!prId || !Number.isFinite(prId)) fail('Name the pull request: specship bitbucket pr <id>');
      const { BitbucketClient } = await import('../connectors/bitbucket');
      try {
        const s = await BitbucketClient.fromConfig(projectRoot).pullRequestStatus(prId);
        if (o.json) out(JSON.stringify(s, null, 2));
        else {
          out(`#${s.id} ${s.title} — ${s.state}`);
          out(`  approvals: ${s.approvals} (${s.reviewers.map((r) => `${r.name} ${r.status}`).join(', ') || 'no reviewers'})`);
          out(`  builds:    ${s.builds.successful} successful, ${s.builds.failed} failed, ${s.builds.inProgress} in progress`);
          if (s.merge) out(`  merge:     ${s.merge.canMerge ? 'allowed' : `blocked — ${s.merge.vetoes.join('; ')}`}`);
        }
      } catch (err) {
        const { skippedLane } = await import('../connectors/types');
        fail(`bitbucket: ${skippedLane('bitbucket', err).reason}`);
      }
    });

  // -------------------------------------------------------------------------
  // start / approve / reject / bypass / build / ship / work (GATE-DOC)
  // -------------------------------------------------------------------------
  program
    .command('start <ticket...>')
    .description('Stage 1: open a ticket (a Jira key or a description) into the "speccing" state, then draft the spec')
    .option('-p, --path <path>', 'Project path')
    .option('--spec <REQ>', 'The requirement id, when the spec already exists')
    .action(async (ticket: string[], o: { path?: string; spec?: string }) => {
      const projectRoot = rootOf(o.path);
      const { runStart } = await import('./start');
      const r = await runStart({
        projectRoot,
        arg: ticket.join(' '),
        requirement: o.spec,
        jira: () => {
          const { resolveJiraCredentials } = require('../jira/config') as typeof import('../jira/config');
          const { JiraClient } = require('../jira/client') as typeof import('../jira/client');
          return new JiraClient(resolveJiraCredentials(projectRoot));
        },
      });
      for (const l of r.lines) out(l);
      if (!r.ok) process.exit(1);
    });

  program
    .command('approve')
    .description('Record approval 1 (spec, in "speccing") or approval 2 (diff and report, in "awaiting-final") — developer terminal only')
    .option('-p, --path <path>', 'Project path')
    .option('--spec <REQ>', 'The requirement approval 1 is for (default: the active one)')
    .option('--comment <text>', 'Comment recorded with the approval')
    .option('--confirm-values', 'Approval 1: you have checked the values the spec states and the ticket does not')
    .action(async (o: { path?: string; spec?: string; comment?: string; confirmValues?: boolean }) => {
      const projectRoot = rootOf(o.path);
      const { recordApproval, refuseInsideAgent } = await import('./approve');
      const refusal = refuseInsideAgent('approve');
      if (refusal) fail(refusal);
      const { readWorkState } = await import('../guard/work-state');
      const requirement = o.spec ?? readWorkState(projectRoot).requirement;
      const pre = requirement ? await readinessCheck(projectRoot, requirement) : { ready: false, findings: [], confirm: [], confirmCount: 0 };
      const r = recordApproval({ projectRoot, spec: o.spec, comment: o.comment, confirmValues: o.confirmValues === true, readiness: () => pre });
      for (const l of r.lines) out(l);
      if (!r.ok) process.exit(1);
      if (r.stage === 2) {
        if (!r.runId) fail('No build run is recorded for approval 2; run `specship build` again.');
        const status = await resumeBuildRun(projectRoot, r.runId, 'approve', o.comment);
        const { readWorkState: rs } = await import('../guard/work-state');
        const after = rs(projectRoot);
        out(`Build run ${r.runId} → ${status}; work state: ${after.state}.`);
        if (after.pullRequest) out(`Pull request: ${after.pullRequest.url}`);
        if (status === 'failed') process.exit(1);
      }
    });

  program
    .command('reject')
    .description('Reject at approval 2 with a reason; the build run revises and stops at approval 2 again — developer terminal only')
    .option('-p, --path <path>', 'Project path')
    .requiredOption('--reason <text>', 'Why the change is rejected')
    .action(async (o: { path?: string; reason: string }) => {
      const projectRoot = rootOf(o.path);
      const { recordRejection } = await import('./approve');
      const r = recordRejection({ projectRoot, reason: o.reason });
      for (const l of r.lines) out(l);
      if (!r.ok) process.exit(1);
      if (r.runId) {
        const status = await resumeBuildRun(projectRoot, r.runId, 'reject', o.reason);
        const { readWorkState, transitionWorkState } = await import('../guard/work-state');
        if (status === 'paused' && readWorkState(projectRoot).state === 'building') {
          transitionWorkState(projectRoot, 'report', { stage: 'approval-2' });
        }
        out(`Build run ${r.runId} → ${status}.`);
      }
    });

  program
    .command('bypass')
    .description('Let one commit through the edit guard and the git hooks for a hotfix; recorded and shown on the pull request — developer terminal only')
    .option('-p, --path <path>', 'Project path')
    .requiredOption('--reason <text>', 'Why the checks are bypassed (e.g. an incident id)')
    .action(async (o: { path?: string; reason: string }) => {
      const { recordBypass } = await import('./approve');
      const r = recordBypass({ projectRoot: rootOf(o.path), reason: o.reason });
      for (const l of r.lines) out(l);
      if (!r.ok) process.exit(1);
    });

  program
    .command('build <specId>')
    .description('Stages 5 to 12 for an approved requirement: runs the specship-build workflow in a worktree and stops at approval 2')
    .option('-p, --path <path>', 'Project path')
    .option('--plan-file <file>', 'A plan; a small change inside the linked files skips approval 1')
    .action(async (specId: string, o: { path?: string; planFile?: string }) => {
      const projectRoot = rootOf(o.path);
      if (!isInitialized(projectRoot)) fail(`SpecShip not initialized in ${projectRoot}. Run \`specship init\` first.`);
      const { runBuild, BUILD_WORKFLOW } = await import('./build');
      const { loadWorkflowByName } = await import('../workflows/discovery');
      const loaded = loadWorkflowByName(projectRoot, BUILD_WORKFLOW);
      if (!loaded) fail(`The ${BUILD_WORKFLOW} workflow was not found.`);
      const runId = randomUUID();
      const r = await runBuild({
        projectRoot,
        requirement: specId,
        planFile: o.planFile ? path.resolve(o.planFile) : undefined,
        runId,
        startWorkflow: async ({ branchName, inputs }) => {
          const { cg, specQueries, executor } = await openExecutor(projectRoot);
          try {
            const result = await executor.start(loaded.workflow, {
              projectRoot,
              inputs,
              runId,
              branchName,
              variables: runVariables(projectRoot, runId),
              runMetadata: inputs.JIRA_KEY ? { jira: { issueKey: inputs.JIRA_KEY, specId } } : undefined,
            });
            return { status: specQueries.getWorkflowRunById(result.run.id)?.status ?? result.run.status };
          } finally {
            cg.destroy();
          }
        },
      });
      for (const l of r.lines) out(l);
      if (!r.ok) process.exit(1);
    });

  program
    .command('ship')
    .description('Stage 12 (run by the build workflow after approval 2): push the branch, raise the Bitbucket pull request, move the Jira issue')
    .option('-p, --path <path>', 'Project path (the main checkout holding .specship/)')
    .option('--worktree <dir>', 'The worktree the branch lives in (default: cwd)')
    .action(async (o: { path?: string; worktree?: string }) => {
      const projectRoot = rootOf(o.path);
      const worktreePath = path.resolve(o.worktree ?? process.cwd());
      const { runShip } = await import('./ship');
      const { isConnectorConfigured } = await import('../connectors/config');
      const { BitbucketClient, bitbucketGitHost } = await import('../connectors/bitbucket');
      const gitHost = isConnectorConfigured('bitbucket', projectRoot) ? bitbucketGitHost(BitbucketClient.fromConfig(projectRoot)) : null;
      let jira: { client: import('./ship').ShipJira; inReview: string } | null = null;
      try {
        const { resolveJiraCredentials } = await import('../jira/config');
        const { JiraClient } = await import('../jira/client');
        const creds = resolveJiraCredentials(projectRoot);
        jira = { client: new JiraClient(creds), inReview: creds.transitions?.inReview ?? 'In Review' };
      } catch {
        jira = null;
      }
      const r = await runShip({ projectRoot, worktreePath, gitHost, jira });
      for (const l of r.lines) out(l);
      if (!r.ok) process.exit(1);
    });

  program
    .command('work [action] [arg]')
    .description('The work state: (no action) status — ticket, stage, approvals, pull request, drift, unsent metrics | stage <name> | report [--run] | reset')
    .option('-p, --path <path>', 'Project path')
    .option('--run <id>', 'report: the build run id (default: the active run)')
    .option('-j, --json', 'Output as JSON')
    .action(async (action: string | undefined, arg: string | undefined, o: { path?: string; run?: string; json?: boolean }) => {
      const { resolveWorkRoot, readWorkState, patchWorkState, transitionWorkState } = await import('../guard/work-state');
      const projectRoot = resolveWorkRoot(rootOf(o.path));
      const work = await import('./work');
      switch (action ?? 'status') {
        case 'status': {
          let drifted: number | null = null;
          let unsent: number | null = null;
          if (isInitialized(projectRoot)) {
            try {
              const { DatabaseConnection, getDatabasePath } = await import('../db');
              const conn = DatabaseConnection.open(getDatabasePath(projectRoot));
              try {
                const db = conn.getDb();
                drifted = Number((db.prepare("SELECT COUNT(*) AS n FROM spec_links WHERE state = 'drifted'").get() as { n: number }).n);
                try {
                  unsent = Number((db.prepare("SELECT COUNT(*) AS n FROM telemetry_outbox WHERE status = 'pending'").get() as { n: number }).n);
                } catch {
                  unsent = null;
                }
              } finally {
                conn.close();
              }
            } catch {
              /* counts stay unavailable */
            }
          }
          let review: import('./work').PullRequestReview | undefined;
          const s = readWorkState(projectRoot);
          if (s.pullRequest?.id) {
            try {
              const { BitbucketClient } = await import('../connectors/bitbucket');
              const st = await BitbucketClient.fromConfig(projectRoot).pullRequestStatus(s.pullRequest.id);
              review = { approvals: st.approvals, state: st.state, builds: st.builds, canMerge: st.merge?.canMerge };
            } catch {
              review = undefined;
            }
          }
          const status = work.buildWorkStatus({ projectRoot, driftedLinks: drifted, unsentEvents: unsent, review });
          if (o.json) out(JSON.stringify(status, null, 2));
          else for (const l of work.formatWorkStatus(status)) out(l);
          return;
        }
        case 'stage': {
          if (!arg) fail('work stage needs a stage name');
          patchWorkState(projectRoot, { stage: arg });
          return;
        }
        case 'report': {
          const state = readWorkState(projectRoot);
          const runId = o.run && o.run !== '$RUN_ID' ? o.run : state.runId;
          let summary = '_No quality report could be built for this run._';
          if (runId && isInitialized(projectRoot)) {
            try {
              const { DatabaseConnection, getDatabasePath } = await import('../db');
              const { buildRunReport } = await import('../telemetry/report');
              const conn = DatabaseConnection.open(getDatabasePath(projectRoot));
              try {
                summary = work.summarizeReport(buildRunReport(conn.getDb(), projectRoot, runId).payload, state.scopeExpansion);
              } finally {
                conn.close();
              }
            } catch (err) {
              summary = `_The quality report could not be built: ${err instanceof Error ? err.message : String(err)}_`;
            }
          }
          if (state.state === 'building') work.recordReport(projectRoot, summary);
          else patchWorkState(projectRoot, { reportSummary: summary });
          out(summary);
          return;
        }
        case 'reset': {
          // The agent may reset (REQ-CLITOOLS-001.A6, owner decision): it
          // records no approval, and the history keeps the reset.
          transitionWorkState(projectRoot, 'reset', {});
          out('Work state reset to idle.');
          return;
        }
        default:
          fail(`Unknown work action "${action}" — use status, stage, report or reset`);
      }
    });

  // -------------------------------------------------------------------------
  // guard (GUARD-DOC) — internal hook command
  // -------------------------------------------------------------------------
  program
    .command('guard <kind> [hookArgs...]')
    .description('Internal hook: prompt | tool | record (agent hooks); pre-commit | pre-push (git hooks); install-git-hooks | remove-git-hooks; admin-policy (print the managed administrator policy)')
    .option('-p, --path <path>', 'Project path (git-hook install/remove)')
    .action(async (kind: string, _hookArgs: string[], o: { path?: string }) => {
      if (kind === 'prompt' || kind === 'tool' || kind === 'record') {
        const raw = await readStdin();
        const { runGuardHook } = await import('../guard/hook');
        const text = runGuardHook(kind, raw);
        if (text) process.stdout.write(text);
        process.exit(0);
      }
      if (kind === 'admin-policy') {
        // REQ-GUARD-015: the same text the pack ships in gemini-extension/admin/.
        const { renderGeminiAdminPolicyToml } = await import('../installer/targets/gemini');
        process.stdout.write(renderGeminiAdminPolicyToml());
        return;
      }
      const { resolveWorkRoot } = await import('../guard/work-state');
      const git = await import('../guard/git-guard');
      if (kind === 'pre-commit' || kind === 'pre-push') {
        const cwd = process.cwd();
        const workRoot = resolveWorkRoot(cwd);
        const r = kind === 'pre-commit' ? git.runPreCommit(cwd, workRoot) : git.runPrePush(cwd, workRoot, await readStdin());
        if (r.message) console.error(r.message);
        process.exit(r.code);
      }
      if (kind === 'install-git-hooks') {
        const r = git.installGuardGitHooks(rootOf(o.path));
        out(r.skipped ? `Git guard hooks not installed: ${r.skipped}.` : `Installed git guard hooks (${r.installed.join(', ')}) in ${r.hooksDir}.`);
        return;
      }
      if (kind === 'remove-git-hooks') {
        const removed = git.removeGuardGitHooks(rootOf(o.path));
        out(removed.length ? `Removed git guard hooks: ${removed.join(', ')}.` : 'No git guard hooks to remove.');
        return;
      }
      fail(`Unknown guard kind "${kind}"`);
    });

}
