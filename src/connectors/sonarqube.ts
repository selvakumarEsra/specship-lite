/**
 * SonarQube connector (CONN-DOC, REQ-CONN-004).
 *
 * Reads the branch quality gate and the branch's new issues by severity. A
 * failed gate fails the scanner lane; a gate SonarQube has not computed, an
 * unknown project or an unreachable server is `skipped` — never `passed`.
 */

import { ConnectorHttp } from './http';
import { resolveConnectorSettings, type ConnectorSettings } from './config';
import { ConnectorError, skippedLane, type LaneResult } from './types';

export const SEVERITIES = ['BLOCKER', 'CRITICAL', 'MAJOR', 'MINOR', 'INFO'] as const;

export interface SonarGate {
  status: string;
  conditions: Array<{ metric: string; status: string; actual: string; threshold: string; comparator: string }>;
}

export class SonarQubeClient {
  readonly http: ConnectorHttp;
  readonly projectKey: string;

  constructor(settings: Pick<ConnectorSettings, 'baseUrl' | 'token' | 'caCertPath' | 'insecureTls' | 'timeoutMs'> & { projectKey: string }) {
    this.http = new ConnectorHttp({
      system: 'SonarQube',
      baseUrl: settings.baseUrl,
      authHeader: `Bearer ${settings.token}`,
      secrets: [settings.token],
      caCertPath: settings.caCertPath,
      insecureTls: settings.insecureTls,
      timeoutMs: settings.timeoutMs,
    });
    this.projectKey = settings.projectKey;
  }

  static fromConfig(cwd: string = process.cwd(), env: NodeJS.ProcessEnv = process.env): SonarQubeClient {
    const s = resolveConnectorSettings('sonarqube', cwd, env);
    return new SonarQubeClient({ ...s, projectKey: s.projectKey! });
  }

  /** Read-only probe: token validity, then the project (REQ-CONN-005). */
  async testConnection(): Promise<{ ok: true; project: string }> {
    const v = await this.http.getJson<any>('/api/authentication/validate');
    if (v?.valid === false) {
      throw new ConnectorError('auth', 'SonarQube reports the token as not valid.');
    }
    const p = await this.http.getJson<any>(`/api/components/show?component=${encodeURIComponent(this.projectKey)}`);
    return { ok: true, project: String(p?.component?.key ?? this.projectKey) };
  }

  async qualityGate(branch?: string): Promise<SonarGate> {
    const q = new URLSearchParams({ projectKey: this.projectKey });
    if (branch) q.set('branch', branch);
    const body = await this.http.getJson<any>(`/api/qualitygates/project_status?${q.toString()}`);
    const ps = body?.projectStatus ?? {};
    return {
      status: String(ps.status ?? 'NONE'),
      conditions: (Array.isArray(ps.conditions) ? ps.conditions : []).map((c: any) => ({
        metric: String(c?.metricKey ?? ''),
        status: String(c?.status ?? ''),
        actual: String(c?.actualValue ?? ''),
        threshold: String(c?.errorThreshold ?? ''),
        comparator: String(c?.comparator ?? ''),
      })),
    };
  }

  /** New issues on the branch, counted by severity (REQ-CONN-004.A2). */
  async newIssuesBySeverity(branch?: string): Promise<Record<string, number>> {
    const q = new URLSearchParams({
      componentKeys: this.projectKey,
      inNewCodePeriod: 'true',
      resolved: 'false',
      facets: 'severities',
      ps: '1',
    });
    if (branch) q.set('branch', branch);
    const body = await this.http.getJson<any>(`/api/issues/search?${q.toString()}`);
    const counts: Record<string, number> = Object.fromEntries(SEVERITIES.map((s) => [s, 0]));
    const facet = (Array.isArray(body?.facets) ? body.facets : []).find((f: any) => f?.property === 'severities');
    for (const v of Array.isArray(facet?.values) ? facet.values : []) {
      if (typeof v?.val === 'string' && v.val in counts) counts[v.val] = Number(v.count ?? 0);
    }
    return counts;
  }
}

/** The scanner lane (REQ-CONN-004.A1–A3). */
export async function sonarLane(client: SonarQubeClient, branch?: string): Promise<LaneResult> {
  const lane = 'scanner';
  try {
    const gate = await client.qualityGate(branch);
    const issues = await client.newIssuesBySeverity(branch);
    const details = { gate: gate.status, newIssues: issues, branch: branch ?? null };
    if (gate.status === 'OK') return { lane, status: 'passed', details };
    if (gate.status === 'ERROR') {
      const failing = gate.conditions
        .filter((c) => c.status === 'ERROR')
        .map((c) => `${c.metric} ${c.actual} (threshold ${c.comparator === 'LT' ? '<' : '>'} ${c.threshold})`);
      return { lane, status: 'failed', reason: `quality gate failed: ${failing.join('; ') || 'no condition named'}`, details };
    }
    return { lane, status: 'skipped', reason: `SonarQube has no quality gate result for this ${branch ? `branch (${branch})` : 'project'} (status ${gate.status})`, details };
  } catch (err) {
    return skippedLane(lane, err);
  }
}
