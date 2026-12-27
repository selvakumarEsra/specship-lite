/**
 * Local stub servers for the connectors (CONN-DOC, CONFL-DOC): Bitbucket Data
 * Center, Jenkins, SonarQube and Confluence Data Center speak their REST shapes on 127.0.0.1, so the
 * production clients run over a real socket and the suite never calls a real
 * system. Modelled on `__tests__/jira/fixtures/jira-stub-server.ts`.
 *
 * Each `start*Stub` returns the generic stub plus the system's state, which a
 * test mutates (approve a pull request, finish a build) to drive a scenario.
 */

import * as fs from 'fs';
import * as http from 'http';
import * as https from 'https';
import * as path from 'path';
import type { AddressInfo } from 'net';

export interface StubResponse {
  status?: number;
  body?: unknown;
  raw?: string;
  contentType?: string;
  headers?: Record<string, string>;
  /** Wait this long before answering (timeout tests). */
  delayMs?: number;
}

export interface RecordedRequest {
  method: string;
  url: string;
  pathname: string;
  headers: http.IncomingHttpHeaders;
  rawBody: string;
  body?: any;
}

export type StubHandler = (req: RecordedRequest) => StubResponse;

export interface Stub {
  url: string;
  port: number;
  requests: RecordedRequest[];
  setRoute(key: string, response: StubResponse | StubHandler): void;
  requestsFor(method: string, pattern: string): RecordedRequest[];
  close(): Promise<void>;
}

function pathMatches(pathname: string, pattern: string): boolean {
  if (!pattern.includes('*')) return pathname === pattern;
  const re = pattern
    .split('*')
    .map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp(`^${re}$`).test(pathname);
}

const TLS_DIR = path.join(__dirname, '..', '..', 'jira', 'fixtures');
export const STUB_TLS_CERT = path.join(TLS_DIR, 'tls-cert.pem');

/** A generic stub; routes are matched in insertion order, `*` matches any run of characters. */
export async function startStub(opts: { tls?: boolean; context?: string } = {}): Promise<Stub> {
  const routes = new Map<string, StubResponse | StubHandler>();
  const requests: RecordedRequest[] = [];
  const handler = (req: http.IncomingMessage, res: http.ServerResponse): void => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf-8');
      const url = req.url ?? '/';
      let pathname = url.split('?')[0] ?? '/';
      if (opts.context && pathname.startsWith(opts.context)) pathname = pathname.slice(opts.context.length) || '/';
      let body: any;
      try {
        body = rawBody ? JSON.parse(rawBody) : undefined;
      } catch {
        body = undefined;
      }
      const rec: RecordedRequest = { method: req.method ?? 'GET', url, pathname, headers: req.headers, rawBody, body };
      requests.push(rec);
      let chosen: StubResponse | StubHandler | undefined;
      for (const [key, value] of routes) {
        const [method, pattern] = key.split(' ', 2);
        if (method === rec.method && pattern && pathMatches(pathname, pattern)) {
          chosen = value;
          break;
        }
      }
      const out: StubResponse = chosen === undefined ? { status: 404, body: { errors: [{ message: `no stub route for ${rec.method} ${pathname}` }] } } : typeof chosen === 'function' ? chosen(rec) : chosen;
      const send = (): void => {
        const status = out.status ?? 200;
        const headers: Record<string, string> = { ...(out.headers ?? {}) };
        let payload = '';
        if (out.raw !== undefined) {
          payload = out.raw;
          headers['Content-Type'] = out.contentType ?? 'text/plain';
        } else if (out.body !== undefined) {
          payload = JSON.stringify(out.body);
          headers['Content-Type'] = out.contentType ?? 'application/json';
        }
        if (status === 204) {
          res.writeHead(204, headers);
          res.end();
          return;
        }
        headers['Content-Length'] = String(Buffer.byteLength(payload));
        res.writeHead(status, headers);
        res.end(payload);
      };
      if (out.delayMs) setTimeout(send, out.delayMs);
      else send();
    });
  };
  const server = opts.tls
    ? https.createServer({ key: fs.readFileSync(path.join(TLS_DIR, 'tls-key.pem')), cert: fs.readFileSync(STUB_TLS_CERT) }, handler)
    : http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const base = `${opts.tls ? 'https' : 'http'}://127.0.0.1:${port}${opts.context ?? ''}`;
  return {
    url: base,
    port,
    requests,
    setRoute: (key, response) => {
      // Newest route wins, so set generic patterns before specific ones and a
      // test can replace a default by setting it again.
      const rest = [...routes.entries()].filter(([k]) => k !== key);
      routes.clear();
      routes.set(key, response);
      for (const [k, v] of rest) routes.set(k, v);
    },
    requestsFor: (method, pattern) => requests.filter((r) => r.method === method && pathMatches(r.pathname, pattern)),
    close: () =>
      new Promise<void>((resolve) => {
        (server as http.Server).closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

// ---------------------------------------------------------------------------
// Bitbucket Data Center
// ---------------------------------------------------------------------------

export interface BitbucketState {
  prs: Array<{ id: number; title: string; description: string; fromRef: string; toRef: string; reviewers: Array<{ name: string; approved: boolean }>; latestCommit: string }>;
  builds: Record<string, Array<{ state: string; key: string }>>;
  merge: { canMerge: boolean; vetoes: string[] };
}

export async function startBitbucketStub(project = 'PAY', repo = 'billing'): Promise<Stub & { state: BitbucketState; approve(id: number, name: string): void }> {
  const stub = await startStub();
  const state: BitbucketState = { prs: [], builds: {}, merge: { canMerge: false, vetoes: ['Requires 2 approvals'] } };
  const repoPath = `/rest/api/1.0/projects/${project}/repos/${repo}`;
  stub.setRoute(`GET ${repoPath}`, { body: { slug: repo, name: repo, project: { key: project } } });
  stub.setRoute(`POST ${repoPath}/pull-requests`, (req) => {
    const id = state.prs.length + 1;
    if (state.prs.some((p) => p.fromRef === req.body?.fromRef?.id)) {
      return { status: 409, body: { errors: [{ message: 'Only one pull request may be open for a given source and target branch' }] } };
    }
    state.prs.push({
      id,
      title: String(req.body?.title ?? ''),
      description: String(req.body?.description ?? ''),
      fromRef: String(req.body?.fromRef?.id ?? ''),
      toRef: String(req.body?.toRef?.id ?? ''),
      reviewers: [{ name: 'alice', approved: false }, { name: 'bob', approved: false }],
      latestCommit: 'abc123',
    });
    return { status: 201, body: { id, title: req.body?.title, links: { self: [{ href: `${stub.url}/projects/${project}/repos/${repo}/pull-requests/${id}` }] } } };
  });
  stub.setRoute(`GET ${repoPath}/pull-requests/*`, (req) => {
    const id = Number(req.pathname.split('/').pop());
    const pr = state.prs.find((p) => p.id === id);
    if (!pr) return { status: 404, body: { errors: [{ message: 'no such pull request' }] } };
    return {
      body: {
        id,
        title: pr.title,
        state: 'OPEN',
        fromRef: { id: pr.fromRef, latestCommit: pr.latestCommit },
        reviewers: pr.reviewers.map((r) => ({ user: { name: r.name }, approved: r.approved, status: r.approved ? 'APPROVED' : 'UNAPPROVED' })),
      },
    };
  });
  stub.setRoute(`GET ${repoPath}/pull-requests/*/merge`, () => ({ body: { canMerge: state.merge.canMerge, vetoes: state.merge.vetoes.map((m) => ({ summaryMessage: m })) } }));
  stub.setRoute('GET /rest/build-status/1.0/commits/*', (req) => ({ body: { values: state.builds[req.pathname.split('/').pop() ?? ''] ?? [] } }));
  return Object.assign(stub, {
    state,
    approve(id: number, name: string) {
      const pr = state.prs.find((p) => p.id === id);
      const r = pr?.reviewers.find((x) => x.name === name);
      if (r) r.approved = true;
    },
  });
}

// ---------------------------------------------------------------------------
// Jenkins
// ---------------------------------------------------------------------------

export interface JenkinsStubState {
  /** Result the next build ends with. */
  result: 'SUCCESS' | 'FAILURE' | 'UNSTABLE' | 'ABORTED';
  /** Polls of the build before it reports `building: false`. */
  buildingPolls: number;
  /** Polls of the queue item before it names a build. */
  queuePolls: number;
  cancelQueue: boolean;
  /** Archived artifacts: relative path → body. */
  artifacts: Record<string, string>;
  lastNumber: number;
  triggers: Array<Record<string, string>>;
}

export async function startJenkinsStub(jobPath = '/job/payments/job/billing'): Promise<Stub & { state: JenkinsStubState }> {
  const stub = await startStub();
  const state: JenkinsStubState = { result: 'SUCCESS', buildingPolls: 1, queuePolls: 1, cancelQueue: false, artifacts: {}, lastNumber: 41, triggers: [] };
  let queueSeen = 0;
  let buildSeen = 0;
  stub.setRoute(`GET ${jobPath}/api/json`, { body: { name: 'billing', fullName: 'payments/billing' } });
  const trigger = (req: RecordedRequest): StubResponse => {
    state.triggers.push(Object.fromEntries(new URLSearchParams(req.rawBody)));
    queueSeen = 0;
    buildSeen = 0;
    state.lastNumber++;
    return { status: 201, headers: { Location: `${stub.url}/queue/item/${state.lastNumber}/` } };
  };
  stub.setRoute(`POST ${jobPath}/buildWithParameters`, trigger);
  stub.setRoute(`POST ${jobPath}/build`, trigger);
  stub.setRoute('GET /queue/item/*/api/json', () => {
    if (state.cancelQueue) return { body: { cancelled: true } };
    queueSeen++;
    if (queueSeen <= state.queuePolls) return { body: { why: 'Waiting for next available executor' } };
    return { body: { executable: { number: state.lastNumber, url: `${stub.url}${jobPath}/${state.lastNumber}/` } } };
  });
  const buildBody = (n: number, building: boolean): unknown => ({
    number: n,
    url: `${stub.url}${jobPath}/${n}/`,
    building,
    result: building ? null : state.result,
    artifacts: Object.keys(state.artifacts).map((rel) => ({ fileName: path.basename(rel), relativePath: rel })),
  });
  stub.setRoute(`GET ${jobPath}/*/api/json`, (req) => {
    const n = Number(req.pathname.split('/').slice(-3)[0]);
    buildSeen++;
    return { body: buildBody(n, buildSeen <= state.buildingPolls) };
  });
  stub.setRoute(`GET ${jobPath}/lastBuild/api/json`, () => ({ body: buildBody(state.lastNumber, false) }));
  stub.setRoute(`GET ${jobPath}/*/artifact/*`, (req) => {
    const rel = decodeURIComponent(req.pathname.split('/artifact/')[1] ?? '');
    const body = state.artifacts[rel];
    return body === undefined ? { status: 404, raw: 'not found' } : { raw: body, contentType: 'application/octet-stream' };
  });
  return Object.assign(stub, { state });
}

// ---------------------------------------------------------------------------
// SonarQube
// ---------------------------------------------------------------------------

export interface SonarStubState {
  gate: 'OK' | 'ERROR' | 'NONE';
  conditions: Array<{ metricKey: string; status: string; actualValue: string; errorThreshold: string; comparator: string }>;
  severities: Record<string, number>;
}

export async function startSonarStub(projectKey = 'pay-billing'): Promise<Stub & { state: SonarStubState }> {
  const stub = await startStub();
  const state: SonarStubState = { gate: 'OK', conditions: [], severities: { MAJOR: 2, MINOR: 5 } };
  stub.setRoute('GET /api/authentication/validate', { body: { valid: true } });
  stub.setRoute('GET /api/components/show', (req) =>
    req.url.includes(`component=${projectKey}`) ? { body: { component: { key: projectKey } } } : { status: 404, body: { errors: [{ msg: 'Component not found' }] } },
  );
  stub.setRoute('GET /api/qualitygates/project_status', (req) =>
    req.url.includes(`projectKey=${projectKey}`)
      ? { body: { projectStatus: { status: state.gate, conditions: state.conditions } } }
      : { status: 404, body: { errors: [{ msg: `Project '${projectKey}' not found` }] } },
  );
  stub.setRoute('GET /api/issues/search', () => ({
    body: {
      total: Object.values(state.severities).reduce((a, b) => a + b, 0),
      issues: [],
      facets: [{ property: 'severities', values: Object.entries(state.severities).map(([val, count]) => ({ val, count })) }],
    },
  }));
  return Object.assign(stub, { state });
}

/** Point every connector at a temp config dir and clear inherited env. */
// ---------------------------------------------------------------------------
// Confluence Data Center
// ---------------------------------------------------------------------------

export interface ConfluenceStubPage {
  id: string;
  title: string;
  space: string;
  ancestors: string[];
  version: number;
  message: string;
  body: string;
}

export interface ConfluenceStubState {
  pages: ConfluenceStubPage[];
  /** When set, the next PUT answers 409 (a concurrent edit). */
  conflictNextPut: boolean;
}

/** Confluence Data Center REST (`/rest/api/space`, `/rest/api/content`) with titles unique per space. */
export async function startConfluenceStub(spaceKey = 'SPEC', spaceName = 'Specifications'): Promise<Stub & { state: ConfluenceStubState }> {
  const stub = await startStub();
  const state: ConfluenceStubState = { pages: [], conflictNextPut: false };
  let nextId = 1000;
  const view = (p: ConfluenceStubPage): Record<string, unknown> => ({
    id: p.id,
    type: 'page',
    title: p.title,
    space: { key: p.space },
    version: { number: p.version, message: p.message },
    body: { storage: { value: p.body, representation: 'storage' } },
    ancestors: p.ancestors.map((id) => ({ id })),
  });
  stub.setRoute('GET /rest/api/space/*', (req) => {
    const key = decodeURIComponent(req.pathname.split('/').pop() ?? '');
    return key === spaceKey ? { body: { key: spaceKey, name: spaceName, type: 'global' } } : { status: 404, body: { message: `No space with key : ${key}` } };
  });
  stub.setRoute('GET /rest/api/content', (req) => {
    const q = new URL(req.url, 'http://stub').searchParams;
    const results = state.pages.filter((p) => p.space === q.get('spaceKey') && (!q.get('title') || p.title === q.get('title')));
    return { body: { results: results.map(view), size: results.length } };
  });
  stub.setRoute('POST /rest/api/content', (req) => {
    const b = req.body ?? {};
    const space = String(b.space?.key ?? '');
    if (state.pages.some((p) => p.space === space && p.title === b.title)) {
      return { status: 400, body: { message: 'A page with this title already exists: A page already exists with the same TITLE in this space' } };
    }
    const page: ConfluenceStubPage = {
      id: String(nextId++),
      title: String(b.title ?? ''),
      space,
      ancestors: Array.isArray(b.ancestors) ? b.ancestors.map((a: any) => String(a.id)) : [],
      version: 1,
      message: String(b.version?.message ?? ''),
      body: String(b.body?.storage?.value ?? ''),
    };
    state.pages.push(page);
    return { body: view(page) };
  });
  stub.setRoute('PUT /rest/api/content/*', (req) => {
    const id = req.pathname.split('/').pop();
    const page = state.pages.find((p) => p.id === id);
    if (!page) return { status: 404, body: { message: 'No content found' } };
    const b = req.body ?? {};
    if (state.conflictNextPut || Number(b.version?.number) !== page.version + 1) {
      state.conflictNextPut = false;
      return { status: 409, body: { message: `Version must be incremented on update. Current version is: ${page.version}` } };
    }
    page.version += 1;
    page.title = String(b.title ?? page.title);
    page.message = String(b.version?.message ?? '');
    page.body = String(b.body?.storage?.value ?? '');
    return { body: view(page) };
  });
  return Object.assign(stub, { state });
}

export function isolateConnectorEnv(): { dir: string; env: Record<string, string>; restore: () => void } {
  const keys = Object.keys(process.env).filter((k) => /^SPECSHIP_(BITBUCKET|JENKINS|SONARQUBE|CONFLUENCE|JIRA)_/.test(k));
  const saved = new Map(keys.map((k) => [k, process.env[k]]));
  for (const k of keys) delete process.env[k];
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'conn-home-'));
  const env = {
    SPECSHIP_BITBUCKET_CONFIG: path.join(dir, 'bitbucket.json'),
    SPECSHIP_JENKINS_CONFIG: path.join(dir, 'jenkins.json'),
    SPECSHIP_SONARQUBE_CONFIG: path.join(dir, 'sonarqube.json'),
    SPECSHIP_CONFLUENCE_CONFIG: path.join(dir, 'confluence.json'),
    SPECSHIP_JIRA_CONFIG: path.join(dir, 'jira.json'),
  };
  Object.assign(process.env, env);
  return {
    dir,
    env,
    restore: () => {
      for (const k of Object.keys(env)) delete process.env[k];
      for (const [k, v] of saved) if (v !== undefined) process.env[k] = v;
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}
