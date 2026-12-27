/**
 * Jenkins connector (CONN-DOC, REQ-CONN-003).
 *
 * Triggers the configured job, follows the queue item to its build, polls the
 * build until it settles and downloads the archived test reports so the
 * existing verify ingest (vitest JSON, JUnit XML, `go test -json`) can promote
 * links to `verified`. Jenkins has no bearer scheme, so requests carry HTTP
 * Basic built from the user and an API token.
 */

import * as fs from 'fs';
import * as path from 'path';
import picomatch from 'picomatch';
import { ConnectorHttp } from './http';
import { DEFAULT_REPORT_PATTERNS, resolveConnectorSettings, type ConnectorSettings } from './config';
import { ConnectorError, skippedLane, type LaneResult } from './types';

/** `a/b` → `/job/a/job/b` (folders); an already-prefixed path is kept. */
export function jenkinsJobPath(job: string): string {
  const trimmed = job.trim().replace(/^\/+|\/+$/g, '');
  if (trimmed.startsWith('job/')) return `/${trimmed}`;
  return trimmed
    .split('/')
    .filter(Boolean)
    .map((seg) => `/job/${encodeURIComponent(seg)}`)
    .join('');
}

export interface JenkinsBuild {
  number: number;
  url: string;
  building: boolean;
  result: string | null;
  artifacts: Array<{ fileName: string; relativePath: string }>;
}

export class JenkinsClient {
  readonly http: ConnectorHttp;
  readonly job: string;

  constructor(settings: Pick<ConnectorSettings, 'baseUrl' | 'token' | 'caCertPath' | 'insecureTls' | 'timeoutMs'> & { user: string; job: string }) {
    const basic = Buffer.from(`${settings.user}:${settings.token}`).toString('base64');
    this.http = new ConnectorHttp({
      system: 'Jenkins',
      baseUrl: settings.baseUrl,
      authHeader: `Basic ${basic}`,
      secrets: [settings.token, basic],
      caCertPath: settings.caCertPath,
      insecureTls: settings.insecureTls,
      timeoutMs: settings.timeoutMs,
    });
    this.job = settings.job;
  }

  static fromConfig(cwd: string = process.cwd(), env: NodeJS.ProcessEnv = process.env): JenkinsClient {
    const s = resolveConnectorSettings('jenkins', cwd, env);
    return new JenkinsClient({ ...s, user: s.user!, job: s.job! });
  }

  /** Read-only probe: the job's description (REQ-CONN-005). */
  async testConnection(): Promise<{ ok: true; job: string }> {
    const body = await this.http.getJson<any>(`${jenkinsJobPath(this.job)}/api/json`);
    return { ok: true, job: String(body?.fullName ?? body?.name ?? this.job) };
  }

  /** Trigger the job; returns the queue item URL from `Location` (REQ-CONN-003.A1). */
  async triggerBuild(params: Record<string, string> = {}): Promise<string> {
    const hasParams = Object.keys(params).length > 0;
    const res = await this.http.request(
      'POST',
      `${jenkinsJobPath(this.job)}/${hasParams ? 'buildWithParameters' : 'build'}`,
      hasParams ? { form: params } : {},
    );
    const loc = res.headers['location'];
    if (!loc) throw new ConnectorError('protocol', 'Jenkins accepted the trigger but returned no queue location.');
    return loc;
  }

  private static apiUrl(url: string): string {
    return `${url.replace(/\/+$/, '')}/api/json`;
  }

  async getBuildAt(url: string): Promise<JenkinsBuild> {
    const b = await this.http.getJson<any>(JenkinsClient.apiUrl(url));
    return toBuild(b, url);
  }

  async lastBuild(): Promise<JenkinsBuild> {
    const b = await this.http.getJson<any>(`${jenkinsJobPath(this.job)}/lastBuild/api/json`);
    return toBuild(b, typeof b?.url === 'string' ? b.url : `${this.http.baseUrl}${jenkinsJobPath(this.job)}/lastBuild/`);
  }

  /**
   * Follow a queue item to its build and poll the build until it settles.
   * A cancelled item or a poll past `timeoutMs` is a `timeout`/`http` error
   * the caller turns into a skipped lane (REQ-CONN-003.A3).
   */
  async waitForBuild(queueUrl: string, opts: { pollMs?: number; timeoutMs?: number; sleep?: (ms: number) => Promise<void> } = {}): Promise<JenkinsBuild> {
    const pollMs = opts.pollMs ?? 2000;
    const deadline = Date.now() + (opts.timeoutMs ?? 30 * 60_000);
    const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    let buildUrl: string | null = null;
    while (!buildUrl) {
      const item = await this.http.getJson<any>(JenkinsClient.apiUrl(queueUrl));
      if (item?.cancelled) throw new ConnectorError('http', 'the Jenkins queue item was cancelled before it started.');
      if (item?.executable?.url) {
        buildUrl = String(item.executable.url);
        break;
      }
      if (Date.now() > deadline) throw new ConnectorError('timeout', 'the Jenkins build did not leave the queue within the time limit.');
      await sleep(pollMs);
    }
    for (;;) {
      const build = await this.getBuildAt(buildUrl);
      if (!build.building && build.result) return build;
      if (Date.now() > deadline) throw new ConnectorError('timeout', `Jenkins build #${build.number} did not finish within the time limit.`);
      await sleep(pollMs);
    }
  }

  async downloadArtifact(build: JenkinsBuild, relativePath: string): Promise<string> {
    const target = `${build.url.replace(/\/+$/, '')}/artifact/${relativePath.split('/').map(encodeURIComponent).join('/')}`;
    const res = await this.http.request('GET', target, { headers: { Accept: '*/*' } });
    return res.text;
  }
}

function toBuild(b: any, url: string): JenkinsBuild {
  return {
    number: Number(b?.number ?? 0),
    url: typeof b?.url === 'string' ? b.url : url,
    building: b?.building === true,
    result: typeof b?.result === 'string' ? b.result : null,
    artifacts: (Array.isArray(b?.artifacts) ? b.artifacts : [])
      .filter((a: any) => typeof a?.relativePath === 'string')
      .map((a: any) => ({ fileName: String(a.fileName ?? path.basename(a.relativePath)), relativePath: String(a.relativePath) })),
  };
}

export interface JenkinsVerificationOptions {
  client: JenkinsClient;
  params?: Record<string, string>;
  reportPatterns?: string[];
  /** Where reports are written, under their relative paths. */
  destDir: string;
  pollMs?: number;
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /** Ingest one downloaded report (the CLI passes `verifyFromReport`). */
  ingest?: (file: string) => { promoted: number; demoted: number } | void;
}

/**
 * Trigger → wait → download reports → ingest (REQ-CONN-003.A1–A4). SUCCESS is
 * `passed`; FAILURE / UNSTABLE are `failed` with their reports still ingested
 * (failing tests turn links `broken`); anything that leaves the result
 * unknown is `skipped` with the reason — never a pass.
 */
export async function runJenkinsVerification(opts: JenkinsVerificationOptions): Promise<LaneResult> {
  const lane = 'jenkins';
  let build: JenkinsBuild;
  try {
    const queue = await opts.client.triggerBuild(opts.params ?? {});
    build = await opts.client.waitForBuild(queue, { pollMs: opts.pollMs, timeoutMs: opts.timeoutMs, sleep: opts.sleep });
  } catch (err) {
    return skippedLane(lane, err);
  }
  const details: Record<string, unknown> = { build: build.number, result: build.result, url: build.url };
  if (build.result === 'ABORTED' || build.result === 'NOT_BUILT') {
    return { lane, status: 'skipped', reason: `Jenkins build #${build.number} ended ${build.result}; nothing is known about the tests.`, details };
  }
  const patterns = opts.reportPatterns && opts.reportPatterns.length > 0 ? opts.reportPatterns : DEFAULT_REPORT_PATTERNS;
  const isMatch = picomatch(patterns, { dot: true });
  const reports = build.artifacts.filter((a) => isMatch(a.relativePath));
  if (reports.length === 0) {
    return { lane, status: 'skipped', reason: `no test reports archived by Jenkins build #${build.number}`, details };
  }
  const written: string[] = [];
  let promoted = 0;
  let demoted = 0;
  try {
    for (const a of reports) {
      const body = await opts.client.downloadArtifact(build, a.relativePath);
      const dest = path.resolve(opts.destDir, a.relativePath);
      if (!dest.startsWith(path.resolve(opts.destDir) + path.sep)) continue; // never write outside destDir
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, body);
      written.push(dest);
    }
  } catch (err) {
    return { ...skippedLane(lane, err), details };
  }
  details.reports = written;
  if (opts.ingest) {
    for (const file of written) {
      try {
        const r = opts.ingest(file);
        if (r) {
          promoted += r.promoted;
          demoted += r.demoted;
        }
      } catch (err) {
        return { lane, status: 'skipped', reason: `report ${path.basename(file)} could not be ingested: ${err instanceof Error ? err.message : String(err)}`, details };
      }
    }
    details.promoted = promoted;
    details.demoted = demoted;
  }
  if (build.result === 'SUCCESS') return { lane, status: 'passed', details };
  return { lane, status: 'failed', reason: `Jenkins build #${build.number} ended ${build.result}`, details };
}
