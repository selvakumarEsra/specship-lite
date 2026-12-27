/**
 * CONFL-DOC REQ-CONFL-005 — every Confluence write is confirmed: the CLI asks
 * (or takes --yes), the MCP publish tool needs confirm + the previewed plan
 * fingerprint, and the guard denies the publish tool in the interactive
 * session (G10). Driven against a local stub; the CLI runs from dist/.
 */
import * as fs from 'fs';
import * as path from 'path';
import { execFile } from 'child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConfluenceClient } from '../../src/connectors/confluence';
import { handleSpecshipConfluencePreview, handleSpecshipConfluencePublish } from '../../src/mcp/confluence-tools';
import { filterIntegrationTools, tools } from '../../src/mcp/tools';
import { decideMcpTool } from '../../src/guard/guardrails';
import { isolateConnectorEnv, startConfluenceStub } from './fixtures/connector-stub-server';
import { makeConfluenceProject, type ConfluenceProject } from './fixtures/confluence-project';

const TOKEN = 'confluence-cli-pat-919191';
const BIN = path.join(__dirname, '..', '..', 'dist', 'bin', 'specship.js');
let iso: ReturnType<typeof isolateConnectorEnv>;
let stub: Awaited<ReturnType<typeof startConfluenceStub>>;
let project: ConfluenceProject;

beforeEach(async () => {
  iso = isolateConnectorEnv();
  stub = await startConfluenceStub('SPEC');
  project = await makeConfluenceProject({ status: 'approved' });
});
afterEach(async () => {
  await stub.close();
  project.cleanup();
  iso.restore();
});

const writes = (): number => stub.requests.filter((r) => r.method === 'POST' || r.method === 'PUT').length;

/** Async so the in-process stub keeps answering; stdin is not a terminal. */
function cli(args: string[]): Promise<{ status: number; out: string }> {
  const env = { ...process.env, ...iso.env, SPECSHIP_CONFLUENCE_BASE_URL: stub.url, SPECSHIP_CONFLUENCE_TOKEN: TOKEN, SPECSHIP_CONFLUENCE_SPACE: 'SPEC' };
  return new Promise((resolve) => {
    const child = execFile(process.execPath, [BIN, ...args], { cwd: project.dir, env, timeout: 60_000 }, (err, stdout, stderr) => {
      resolve({ status: err ? Number((err as { code?: number }).code ?? 1) : 0, out: `${stdout}${stderr}` });
    });
    child.stdin?.end();
  });
}

async function reqConfl005A1(): Promise<void> {
  project.cg.close();
  const refused = await cli(['confluence', 'publish', 'specs/pay.md']);
  expect(refused.status).not.toBe(0);
  expect(refused.out).toMatch(/create "Payments fees \(PAY-DOC\)"/);
  expect(refused.out).toMatch(/--yes/);
  expect(writes()).toBe(0);

  const dry = await cli(['confluence', 'publish', 'specs/pay.md', '--dry-run']);
  expect(dry.status, dry.out).toBe(0);
  expect(dry.out).toMatch(/Dry run: nothing was written/);
  expect(writes()).toBe(0);

  const yes = await cli(['confluence', 'publish', 'specs/pay.md', '--yes']);
  expect(yes.status, yes.out).toBe(0);
  expect(yes.out).toMatch(/created "Payments fees \(PAY-DOC\)"/);
  expect(stub.state.pages.map((p) => p.title)).toContain('Payments fees (PAY-DOC)');
  expect(yes.out).not.toContain(TOKEN);
}

async function reqConfl005A2(): Promise<void> {
  const names = (env: NodeJS.ProcessEnv): string[] => filterIntegrationTools(tools, env).map((t) => t.name).filter((n) => n.startsWith('specship_confluence_'));
  expect(names({})).toEqual([]);
  expect(names({ SPECSHIP_INTEGRATIONS: 'jira' })).toEqual([]);
  expect(names({ SPECSHIP_INTEGRATIONS: 'jira,confluence' })).toEqual(['specship_confluence_preview', 'specship_confluence_publish']);

  const deps = {
    projectRoot: project.dir,
    client: new ConfluenceClient({ baseUrl: stub.url, token: TOKEN, space: 'SPEC', insecureTls: false }),
    context: { source: project.cg.getSpecQueries(), diagram: null, projectName: 'billing' },
  };
  const preview = await handleSpecshipConfluencePreview({ document: 'PAY-DOC' }, deps);
  expect(preview.isError).toBeFalsy();
  const fp = /plan_fingerprint: "([0-9a-f]{16})"/.exec(preview.content[0]!.text)?.[1];
  expect(fp).toBeTruthy();
  expect(writes()).toBe(0);

  const noConfirm = await handleSpecshipConfluencePublish({ document: 'PAY-DOC', plan_fingerprint: fp }, deps);
  expect(noConfirm.isError).toBe(true);
  expect(noConfirm.content[0]!.text).toMatch(/Nothing was written/);
  const stale = await handleSpecshipConfluencePublish({ document: 'PAY-DOC', confirm: true, plan_fingerprint: '0000000000000000' }, deps);
  expect(stale.isError).toBe(true);
  expect(stale.content[0]!.text).toMatch(/plan changed since it was previewed/);
  expect(writes()).toBe(0);

  const ok = await handleSpecshipConfluencePublish({ document: 'PAY-DOC', confirm: true, plan_fingerprint: fp }, deps);
  expect(ok.isError, ok.content[0]!.text).toBeFalsy();
  expect(stub.state.pages.map((p) => p.title)).toEqual(['Payments fees (PAY-DOC)']);
  expect(ok.content[0]!.text).not.toContain(TOKEN);
}

function reqConfl005A3(): void {
  for (const name of ['specship_confluence_publish', 'mcp_specship_specship_confluence_publish', 'mcp__specship__specship_confluence_publish']) {
    const d = decideMcpTool(name);
    expect(d.allow, name).toBe(false);
    expect(d.rule).toBe('G10');
    expect(d.reason).toMatch(/specship confluence publish/);
  }
  expect(decideMcpTool('specship_confluence_preview').allow).toBe(true);
  expect(decideMcpTool('mcp_specship_specship_confluence_preview').allow).toBe(true);
}

describe('CONFL-DOC — confirmed writes and read-only agent tools', () => {
  it('REQ-CONFL-005.A1: the CLI refuses without --yes and no terminal, writes nothing on --dry-run, publishes with --yes', reqConfl005A1, 120_000);
  it('REQ-CONFL-005.A2: the tools are opt-in, and publish needs confirm plus the current plan fingerprint', reqConfl005A2, 30_000);
  it('REQ-CONFL-005.A3: the guard denies the Confluence publish tool under any prefix; preview passes', reqConfl005A3);
});
