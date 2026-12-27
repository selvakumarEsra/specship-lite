/**
 * CONFL-DOC — the Confluence Data Center connector against a local stub
 * (REQ-CONFL-001..004). No test calls a real system.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFile } from 'child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runConnect } from '../../src/connectors/connect';
import {
  ConfluenceClient,
  buildFlowDiagramPage,
  buildTraceability,
  markdownToStorage,
  publishConfluenceDocument,
  type PublishContext,
} from '../../src/connectors/confluence';
import { decideRead } from '../../src/guard/guardrails';
import { writeWorkState, emptyWorkState } from '../../src/guard/work-state';
import { isolateConnectorEnv, startConfluenceStub } from './fixtures/connector-stub-server';
import { makeConfluenceProject, PAY_SPEC, type ConfluenceProject } from './fixtures/confluence-project';

const TOKEN = 'confluence-pat-424242';
const BIN = path.join(__dirname, '..', '..', 'dist', 'bin', 'specship.js');
let iso: ReturnType<typeof isolateConnectorEnv>;
let stub: Awaited<ReturnType<typeof startConfluenceStub>>;
let project: ConfluenceProject | null = null;

beforeEach(async () => {
  iso = isolateConnectorEnv();
  stub = await startConfluenceStub('SPEC', 'Specifications');
});
afterEach(async () => {
  await stub.close();
  project?.cleanup();
  project = null;
  iso.restore();
});

function client(extra: { parentPage?: string; timeoutMs?: number } = {}): ConfluenceClient {
  return new ConfluenceClient({ baseUrl: stub.url, token: TOKEN, space: 'SPEC', insecureTls: false, ...extra });
}

function context(p: ConfluenceProject, diagram: string | null = 'flowchart TD\n  main --> fee'): PublishContext {
  return { source: p.cg.getSpecQueries(), diagram, projectName: 'billing' };
}

async function publish(p: ConfluenceProject, c = client(), diagram?: string | null) {
  return publishConfluenceDocument({ projectRoot: p.dir, document: 'specs/pay.md', client: c, context: context(p, diagram), confirm: () => true });
}

const writes = (): number => stub.requests.filter((r) => r.method === 'POST' || r.method === 'PUT').length;

// --- REQ-CONFL-001 ------------------------------------------------------------

async function reqConfl001A1(): Promise<void> {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'confl-cwd-'));
  try {
    const r = await runConnect('confluence', { baseUrl: stub.url, token: TOKEN, space: 'SPEC', cwd });
    expect(r.ok, r.lines.join('\n')).toBe(true);
    const file = iso.env.SPECSHIP_CONFLUENCE_CONFIG;
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(r.lines.join('\n')).toMatch(/Connected to Confluence Data Center .*space SPEC \(Specifications\)/);
    expect(r.lines.join('\n')).not.toContain(TOKEN);
    const probe = stub.requestsFor('GET', '/rest/api/space/SPEC');
    expect(probe.length).toBe(1);
    expect(probe[0]!.headers.authorization).toBe(`Bearer ${TOKEN}`);

    fs.rmSync(file);
    const missing = await runConnect('confluence', { baseUrl: stub.url, token: TOKEN, cwd });
    expect(missing.ok).toBe(false);
    expect(missing.lines.join('\n')).toMatch(/missing space/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}

/** Async so the in-process stub keeps answering while the CLI runs. */
function cli(args: string[], cwd: string, env: Record<string, string>): Promise<{ status: number; out: string }> {
  return new Promise((resolve) => {
    execFile(process.execPath, [BIN, ...args], { cwd, env: { ...process.env, ...env }, timeout: 60_000 }, (err, stdout, stderr) => {
      resolve({ status: err ? Number((err as { code?: number }).code ?? 1) : 0, out: `${stdout}${stderr}` });
    });
  });
}

async function reqConfl001A2(): Promise<void> {
  project = await makeConfluenceProject({ status: 'approved' });
  const cases: Array<[string, Parameters<typeof stub.setRoute>[1], string]> = [
    ['401', { status: 401, body: { message: `bad token ${TOKEN}` } }, 'auth'],
    ['403', { status: 403, body: { message: 'no permission' } }, 'permission'],
    ['slow', { delayMs: 600, body: { results: [] } }, 'timeout'],
  ];
  for (const [label, response, kind] of cases) {
    stub.setRoute('GET /rest/api/content', response);
    const r = await publish(project, client({ timeoutMs: 200 }));
    expect(r.status, label).toBe('skipped');
    expect(r.reason, label).toMatch(new RegExp(`^${kind}:`));
    expect(r.lines.join('\n'), label).not.toContain(TOKEN);
  }
  expect(writes()).toBe(0);
  // The command exits non-zero on a skip, without printing the token.
  stub.setRoute('GET /rest/api/content', { status: 401, body: { message: `bad token ${TOKEN}` } });
  const env = { ...iso.env, SPECSHIP_CONFLUENCE_BASE_URL: stub.url, SPECSHIP_CONFLUENCE_TOKEN: TOKEN, SPECSHIP_CONFLUENCE_SPACE: 'SPEC' };
  const run = await cli(['confluence', 'publish', 'specs/pay.md', '--yes'], project.dir, env);
  expect(run.status).not.toBe(0);
  expect(run.out).toMatch(/skipped — auth:/);
  expect(run.out).not.toContain(TOKEN);
}

function reqConfl001A3(): void {
  for (const p of ['~/.specship/confluence.json', path.join(os.homedir(), '.specship', 'confluence.json')]) {
    const d = decideRead(p, []);
    expect(d.allow, p).toBe(false);
    expect(d.rule).toBe('G12');
  }
}

// --- REQ-CONFL-002 ------------------------------------------------------------

function reqConfl002A1(): void {
  const md = [
    '---',
    'id: X-DOC',
    '---',
    '<!-- id: X-DOC -->',
    '## Fees',
    '',
    'Text with `code` and a < b & c.',
    '',
    '- first',
    '- second',
    '',
    '| Col | Other |',
    '| --- | --- |',
    '| a | b |',
    '',
    '```ts',
    'const x = 1 < 2 && 3;',
    '```',
  ].join('\n');
  const out = markdownToStorage(md);
  expect(out).toContain('<h2>Fees</h2>');
  expect(out).toContain('<ul><li>first</li><li>second</li></ul>');
  expect(out).toMatch(/<table><tbody><tr><th>Col<\/th><th>Other<\/th><\/tr><tr><td>a<\/td><td>b<\/td><\/tr><\/tbody><\/table>/);
  expect(out).toContain('<code>code</code>');
  expect(out).toContain('<ac:structured-macro ac:name="code"><ac:parameter ac:name="language">ts</ac:parameter><ac:plain-text-body><![CDATA[const x = 1 < 2 && 3;]]>');
  expect(out).toContain('a &lt; b &amp; c');
  expect(out).not.toContain('<!--');
  expect(out).not.toContain('id: X-DOC');
}

async function reqConfl002A2(): Promise<void> {
  project = await makeConfluenceProject();
  const rows = buildTraceability(project.cg.getSpecQueries(), 'specs/pay.md');
  expect(rows.map((r) => [r.id, r.kind])).toEqual([
    ['REQ-PAY-001', 'requirement'],
    ['REQ-PAY-001.A1', 'criterion'],
    ['REQ-PAY-001.A2', 'criterion'],
  ]);
  expect(rows[0]).toMatchObject({ implementedBy: ['src/fee.ts:fee'], state: 'implemented' });
  expect(rows[1]!.verifiedBy.join(' ')).toContain('__tests__/fee.test.ts');
  expect(rows[1]!.text).toBe('a charge adds one.');
  expect(rows[2]).toMatchObject({ implementedBy: [], verifiedBy: [], state: 'not linked' });
}

function reqConfl002A3(): void {
  const page = buildFlowDiagramPage('billing', '<!-- generated -->\n# Application flow\n\n```mermaid\nflowchart TD\n  a["x]]>y"] --> b\n```\n');
  expect(page.title).toBe('billing — flow diagram');
  expect(page.body).toContain('<ac:structured-macro ac:name="code">');
  expect(page.body).toContain('<![CDATA[flowchart TD\n  a["x]]]]><![CDATA[>y"] --> b]]>');
  expect(page.body).not.toContain('# Application flow');
  // The section closes exactly once per CDATA opened.
  expect(page.body.split('<![CDATA[').length).toBe(page.body.split(']]>').length);
}

// --- REQ-CONFL-003 ------------------------------------------------------------

async function reqConfl003A1(): Promise<void> {
  project = await makeConfluenceProject();
  const r = await publish(project);
  expect(r.status).toBe('refused');
  expect(r.reason).toMatch(/status: approved/);
  expect(r.reason).toMatch(/specship approve/);
  expect(stub.requests.length).toBe(0);
}

async function reqConfl003A2(): Promise<void> {
  project = await makeConfluenceProject();
  // Approval 1 in the work state for a requirement of the document.
  writeWorkState(project.dir, { ...emptyWorkState(), state: 'approved', requirement: 'REQ-PAY-001', approvals: [{ stage: 1, by: 'dev@corp', at: new Date().toISOString() }] });
  const byState = await publish(project);
  expect(byState.status, byState.lines.join('\n')).toBe('published');
  expect(byState.plan!.approvedVia).toBe('work-state');
  // The frontmatter status alone, with the work state back to idle.
  writeWorkState(project.dir, emptyWorkState());
  fs.writeFileSync(path.join(project.dir, 'specs', 'pay.md'), PAY_SPEC('approved'));
  const byFrontmatter = await publish(project);
  expect(byFrontmatter.status, byFrontmatter.lines.join('\n')).toBe('published');
  expect(byFrontmatter.plan!.approvedVia).toBe('frontmatter');
}

// --- REQ-CONFL-004 ------------------------------------------------------------

async function reqConfl004A1(): Promise<void> {
  project = await makeConfluenceProject({ status: 'approved' });
  const first = await publish(project, client({ parentPage: '77' }));
  expect(first.status, first.lines.join('\n')).toBe('published');
  expect(first.pages!.map((p) => p.action)).toEqual(['created', 'created']);
  expect(stub.state.pages.map((p) => [p.title, p.ancestors])).toEqual([
    ['Payments fees (PAY-DOC)', ['77']],
    ['billing — flow diagram', ['77']],
  ]);
  const specPage = stub.state.pages[0]!;
  expect(specPage.body).toContain('<h2>Traceability</h2>');
  expect(specPage.body).toContain('src/fee.ts:fee');

  fs.writeFileSync(path.join(project.dir, 'specs', 'pay.md'), PAY_SPEC('approved').replace('The fee is added once per charge.', 'The fee is added exactly once per charge.'));
  const second = await publish(project, client({ parentPage: '77' }));
  expect(second.status, second.lines.join('\n')).toBe('published');
  expect(second.pages!.map((p) => p.action)).toEqual(['updated', 'unchanged']);
  const puts = stub.requestsFor('PUT', '/rest/api/content/*');
  expect(puts.length).toBe(1);
  expect(puts[0]!.body.version.number).toBe(2);
  expect(stub.state.pages.length).toBe(2);
  expect(stub.state.pages[0]!.body).toContain('exactly once');
}

async function reqConfl004A2(): Promise<void> {
  project = await makeConfluenceProject({ status: 'approved' });
  await publish(project);
  const before = writes();
  expect(before).toBe(2);
  const again = await publish(project);
  expect(again.status).toBe('published');
  expect(again.pages!.map((p) => p.action)).toEqual(['unchanged', 'unchanged']);
  expect(writes()).toBe(before);
}

async function reqConfl004A3(): Promise<void> {
  project = await makeConfluenceProject({ status: 'approved' });
  await publish(project, client(), null);
  fs.writeFileSync(path.join(project.dir, 'specs', 'pay.md'), PAY_SPEC('approved').replace('once per charge', 'once for each charge'));
  stub.state.conflictNextPut = true;
  const r = await publish(project, client(), null);
  expect(r.status).toBe('conflict');
  expect(r.reason).toMatch(/conflict: "Payments fees \(PAY-DOC\)"/);
  expect(stub.requestsFor('PUT', '/rest/api/content/*').length).toBe(1);
}

describe('CONFL-DOC — Confluence Data Center connector', () => {
  it('REQ-CONFL-001.A1: connect confluence saves an owner-only file and reads the space with the bearer token', reqConfl001A1);
  it('REQ-CONFL-001.A2: auth, permission and timeout failures make the publish skipped with the reason, never the token', reqConfl001A2, 60_000);
  it('REQ-CONFL-001.A3: the G12 guard denies reading the Confluence credential file', reqConfl001A3);
  it('REQ-CONFL-002.A1: Markdown renders to storage format with escaped text and no id comments', reqConfl002A1);
  it('REQ-CONFL-002.A2: the traceability table lists the requirement and each criterion with code, tests and state', reqConfl002A2, 30_000);
  it('REQ-CONFL-002.A3: the flow diagram page holds the Mermaid source in a CDATA-safe code macro', reqConfl002A3);
  it('REQ-CONFL-003.A1: an unapproved document is refused before any request', reqConfl003A1, 30_000);
  it('REQ-CONFL-003.A2: frontmatter status approved, or approval 1 in the work state, lets it publish', reqConfl003A2, 30_000);
  it('REQ-CONFL-004.A1: the first publish creates both pages; a changed spec updates in place at version 2', reqConfl004A1, 30_000);
  it('REQ-CONFL-004.A2: re-publishing an unchanged document sends no write', reqConfl004A2, 30_000);
  it('REQ-CONFL-004.A3: a 409 on update is reported as a conflict and not retried', reqConfl004A3, 30_000);
});
