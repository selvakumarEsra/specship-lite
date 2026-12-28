/**
 * Checks before a service starts, the plan file, and saving detected plans
 * into the configuration (SVC-DOC, REQ-SVC-020, REQ-SVC-021).
 *
 * - checkService: the program, a Java runtime, installed dependencies, the
 *   port, and a Maven module's sibling modules in the local repository.
 * - writePlanFile: `.specship/services-plan.json`, replaced at each check.
 * - saveDefinitions: detected plans into `services.define`, machine-neutral,
 *   never changing an id already declared. Only the developer's terminal
 *   runs it: specship.config.json is a guard file.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { ServicePlan } from './detect';
import type { ServiceDefinition } from './policy';
import { findProgram, preflightPort, runningRecord } from './manager';

export type PlanStatus = 'ready' | 'problems' | 'running';

export interface CheckedService {
  id: string;
  kind: string;
  role: string;
  /** POSIX path relative to the root; '.' is the root itself. */
  folder: string;
  /** The program found, or null when it was not. */
  program: string | null;
  command: string[];
  port: number;
  health: string;
  dependsOn: string[];
  source: string;
  status: PlanStatus;
  problems: string[];
}

const posixRel = (from: string, to: string): string => path.relative(from, to).split(path.sep).join('/') || '.';
const isInside = (p: string, dir: string): boolean => {
  const rel = path.relative(dir, p);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};
const isFile = (p: string): boolean => { try { return fs.statSync(p).isFile(); } catch { return false; } };
const isDir = (p: string): boolean => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };

// ---------------------------------------------------------------- Maven siblings

const stripComments = (s: string): string => s.replace(/<!--[\s\S]*?-->/g, '');
const readPom = (dir: string): string | null => {
  try { return stripComments(fs.readFileSync(path.join(dir, 'pom.xml'), 'utf-8')); } catch { return null; }
};
const dropBlocks = (s: string, tags: string[]): string =>
  tags.reduce((t, tag) => t.replace(new RegExp(`<${tag}(\\s[^>]*)?>[\\s\\S]*?</${tag}>`, 'g'), ''), s);
const tagValue = (s: string, tag: string): string | null => new RegExp(`<${tag}>\\s*([^<]+?)\\s*</${tag}>`).exec(s)?.[1] ?? null;

interface PomCoords { groupId: string | null; artifactId: string | null; version: string | null; props: Record<string, string> }

function coords(pom: string): PomCoords {
  const parent = /<parent>([\s\S]*?)<\/parent>/.exec(pom)?.[1] ?? '';
  const own = dropBlocks(pom, ['parent', 'dependencyManagement', 'dependencies', 'build', 'profiles', 'reporting', 'modules', 'properties', 'distributionManagement', 'repositories', 'pluginRepositories']);
  const props: Record<string, string> = {};
  const block = /<properties>([\s\S]*?)<\/properties>/.exec(pom)?.[1] ?? '';
  for (const m of block.matchAll(/<([A-Za-z0-9_.-]+)>\s*([^<]*?)\s*<\/\1>/g)) props[m[1]!] = m[2]!;
  return {
    groupId: tagValue(own, 'groupId') ?? tagValue(parent, 'groupId'),
    artifactId: tagValue(own, 'artifactId'),
    version: tagValue(own, 'version') ?? tagValue(parent, 'version'),
    props,
  };
}

/** `${x}` references replaced from `props`; null when one stays unresolved. */
function resolveRefs(v: string | null, props: Record<string, string>): string | null {
  if (v === null) return null;
  let out = v;
  for (let i = 0; i < 5 && out.includes('${'); i++) out = out.replace(/\$\{([^}]+)\}/g, (all, k: string) => props[k] ?? all);
  return out.includes('${') ? null : out;
}

/** The modules an aggregator lists, as absolute folders, nested aggregators included. */
function moduleFolders(dir: string, depth = 0): string[] {
  const pom = readPom(dir);
  if (!pom || depth > 3) return [];
  const out: string[] = [];
  for (const m of pom.matchAll(/<module>\s*([^<]+?)\s*<\/module>/g)) {
    const sub = path.resolve(dir, m[1]!);
    if (!isFile(path.join(sub, 'pom.xml'))) continue;
    out.push(sub, ...moduleFolders(sub, depth + 1));
  }
  return out;
}

/** The local Maven repository: -Dmaven.repo.local, then settings.xml, then ~/.m2/repository. */
export function mavenLocalRepo(env: NodeJS.ProcessEnv = process.env, projectDir?: string): string {
  const home = env.HOME || env.USERPROFILE || os.homedir();
  const fromOpts = (s: string | undefined): string | null => (s ? /-Dmaven\.repo\.local=("([^"]+)"|(\S+))/.exec(s) : null)?.slice(2).find(Boolean) ?? null;
  const config = projectDir ? (() => { try { return fs.readFileSync(path.join(projectDir, '.mvn', 'maven.config'), 'utf-8'); } catch { return ''; } })() : '';
  const opt = fromOpts(env.MAVEN_OPTS) ?? fromOpts(config);
  if (opt) return path.resolve(opt);
  try {
    const settings = stripComments(fs.readFileSync(path.join(home, '.m2', 'settings.xml'), 'utf-8'));
    const local = tagValue(settings, 'localRepository');
    if (local) return path.resolve(local.replace(/\$\{user\.home\}/g, home).replace(/\$\{env\.HOME\}/g, home));
  } catch { /* no settings */ }
  return path.join(home, '.m2', 'repository');
}

/**
 * The sibling modules a Maven module depends on that are missing from the
 * local repository (REQ-SVC-020.A1), with the parent project to install from;
 * null when the module is not inside a multi-module project or nothing is
 * missing. A version that cannot be worked out is not checked.
 */
export function missingMavenSiblings(folder: string, root: string, repo: string): { parent: string; missing: string[] } | null {
  const own = readPom(folder);
  if (!own) return null;
  let parent: string | null = null;
  for (let dir = path.dirname(folder); isInside(dir, root) || dir === root; dir = path.dirname(dir)) {
    const pom = readPom(dir);
    if (pom && /<modules>/.test(pom) && moduleFolders(dir).some((m) => path.resolve(m) === path.resolve(folder))) { parent = dir; break; }
    if (dir === path.dirname(dir) || path.resolve(dir) === path.resolve(root)) break;
  }
  if (!parent) return null;
  const parentCoords = coords(readPom(parent)!);
  const baseProps = { ...parentCoords.props, 'project.version': parentCoords.version ?? '', 'project.parent.version': parentCoords.version ?? '', 'project.groupId': parentCoords.groupId ?? '', 'project.parent.groupId': parentCoords.groupId ?? '' };
  const siblings = new Map<string, { groupId: string | null; version: string | null }>();
  for (const dir of moduleFolders(parent)) {
    if (path.resolve(dir) === path.resolve(folder)) continue;
    const c = coords(readPom(dir) ?? '');
    if (!c.artifactId) continue;
    const props = { ...baseProps, ...c.props, 'project.version': c.version ?? baseProps['project.version'] };
    siblings.set(c.artifactId, { groupId: resolveRefs(c.groupId, props), version: resolveRefs(c.version, props) });
  }
  const me = coords(own);
  const myProps = { ...baseProps, ...me.props, 'project.groupId': me.groupId ?? baseProps['project.groupId'], 'project.version': me.version ?? baseProps['project.version'] };
  const deps = dropBlocks(own, ['dependencyManagement', 'build', 'profiles']);
  const missing: string[] = [];
  for (const m of deps.matchAll(/<dependency>([\s\S]*?)<\/dependency>/g)) {
    const artifactId = tagValue(m[1]!, 'artifactId');
    const sib = artifactId ? siblings.get(artifactId) : undefined;
    if (!artifactId || !sib) continue;
    const groupId = resolveRefs(tagValue(m[1]!, 'groupId'), myProps) ?? sib.groupId;
    if (!groupId || (sib.groupId && groupId !== sib.groupId)) continue;
    const version = resolveRefs(tagValue(m[1]!, 'version'), myProps) ?? sib.version;
    if (!version) continue;
    const pom = path.join(repo, ...groupId.split('.'), artifactId, version, `${artifactId}-${version}.pom`);
    if (!isFile(pom)) missing.push(artifactId);
  }
  return missing.length ? { parent, missing } : null;
}

// ---------------------------------------------------------------- checks (REQ-SVC-020)

const JAVA_KINDS = ['spring-boot-maven', 'quarkus-maven', 'spring-boot-gradle', 'quarkus-gradle'];

/** Check one planned service on this machine (REQ-SVC-020). */
export async function checkService(plan: ServicePlan, root: string, env: NodeJS.ProcessEnv = process.env): Promise<CheckedService> {
  const problems: string[] = [];
  const runEnv = { ...env, ...plan.env };
  const program = findProgram(plan.command, plan.folder, runEnv);
  if (plan.problem) problems.push(plan.problem);
  else if (!program) problems.push(`The program "${plan.command}" is not installed or not on PATH.`);

  if (JAVA_KINDS.includes(plan.kind)) {
    const javaHome = Object.entries(runEnv).find(([k]) => k.toUpperCase() === 'JAVA_HOME')?.[1];
    if (javaHome) {
      if (!findProgram(path.join(javaHome, 'bin', 'java'), plan.folder, runEnv)) problems.push(`JAVA_HOME is ${javaHome}, which has no bin/java; point it at a JDK.`);
    } else if (!findProgram('java', plan.folder, runEnv)) {
      problems.push('No Java runtime: set JAVA_HOME to a JDK or put java on PATH.');
    }
  }
  if (plan.kind === 'node' && plan.args[0] === 'run') {
    let found = false;
    for (let dir = plan.folder; ; dir = path.dirname(dir)) {
      if (isDir(path.join(dir, 'node_modules'))) { found = true; break; }
      if (path.resolve(dir) === path.resolve(root) || dir === path.dirname(dir)) break;
    }
    if (!found) problems.push(`Dependencies are not installed: run npm install in ${plan.folder}.`);
  }
  if (plan.kind === 'spring-boot-maven' || plan.kind === 'quarkus-maven') {
    const m = missingMavenSiblings(plan.folder, root, mavenLocalRepo(runEnv, root));
    if (m) {
      problems.push(
        `It depends on sibling module${m.missing.length > 1 ? 's' : ''} ${m.missing.join(', ')}, not yet in the local Maven repository: ` +
        `run mvn install -DskipTests in ${m.parent} first (specship_yolo_mvn_run can).`,
      );
    }
  }

  let status: PlanStatus;
  if (await runningRecord(root, plan.id)) status = 'running';
  else {
    const busy = await preflightPort(plan.port);
    if (busy) problems.push(busy.replace(/^Refused: /, '').replace(/ SpecShip never stops.*$/, ''));
    status = problems.length ? 'problems' : 'ready';
  }
  return {
    id: plan.id, kind: plan.kind, role: plan.role, folder: posixRel(root, plan.folder), program,
    command: [plan.command, ...plan.args], port: plan.port, health: plan.health, dependsOn: plan.dependsOn,
    source: plan.source, status, problems,
  };
}

export const planFile = (root: string): string => path.join(root, '.specship', 'services-plan.json');

/** Write `.specship/services-plan.json`, replacing the previous one. */
export function writePlanFile(root: string, folder: string, services: CheckedService[], startOrder: string[] | string): string {
  const file = planFile(root);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({
    checkedAt: new Date().toISOString(),
    folder: posixRel(root, folder),
    startOrder,
    services,
  }, null, 2) + '\n');
  return file;
}

/** One line per service for a terminal. */
export function describeChecks(services: CheckedService[]): string[] {
  return services.map((s) => {
    const head = `${s.id} (${s.kind}, port ${s.port}, ${s.folder}): ${s.status}`;
    return s.problems.length ? `${head}\n${s.problems.map((p) => `  - ${p}`).join('\n')}` : head;
  });
}

// ---------------------------------------------------------------- save (REQ-SVC-021)

const WRAPPER = /^(mvnw|gradlew)(\.cmd|\.bat)?$/i;

/** A plan as a `services.define` entry with no path specific to one machine. */
export function portableDefinition(plan: ServicePlan, root: string): ServiceDefinition {
  let program = plan.command;
  if (program === process.execPath) program = 'node';
  else if (path.isAbsolute(program)) {
    if (isInside(program, root)) {
      const base = path.basename(program);
      const rel = posixRel(plan.folder, WRAPPER.test(base) ? path.join(path.dirname(program), base.replace(/\.(cmd|bat)$/i, '')) : program);
      program = rel.startsWith('.') ? rel : `./${rel}`;
    } else {
      program = path.basename(program).replace(/\.(exe|cmd|bat)$/i, '');
    }
  }
  const args = plan.args.map((a) => (path.isAbsolute(a) && isInside(a, root) ? posixRel(plan.folder, a) : a));
  const def: ServiceDefinition = { folder: posixRel(root, plan.folder), command: [program, ...args], port: plan.port, health: plan.health };
  const env = Object.fromEntries(Object.entries(plan.env).filter(([k]) => k !== 'PORT' && k !== 'HOST'));
  if (Object.keys(env).length) def.env = env;
  if (plan.dependsOn.length) def.dependsOn = plan.dependsOn;
  return def;
}

export type SaveOutcome = { ok: true; file: string; added: string[]; kept: string[] } | { ok: false; reason: string };

/** Add each detected plan to `services.define` in `root`'s specship.config.json (REQ-SVC-021). */
export function saveDefinitions(root: string, plans: ServicePlan[]): SaveOutcome {
  const file = path.join(root, 'specship.config.json');
  let config: Record<string, unknown> = {};
  if (fs.existsSync(file)) {
    try {
      const v = JSON.parse(fs.readFileSync(file, 'utf-8'));
      if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('not an object');
      config = v;
    } catch (e) {
      return { ok: false, reason: `${file} is not valid JSON (${(e as Error).message}); fix it first. Nothing was written.` };
    }
  }
  const services = (config.services ?? {}) as Record<string, unknown>;
  if (typeof services !== 'object' || Array.isArray(services)) return { ok: false, reason: `"services" in ${file} is not an object. Nothing was written.` };
  const define = (services.define ?? {}) as Record<string, unknown>;
  if (typeof define !== 'object' || Array.isArray(define)) return { ok: false, reason: `"services.define" in ${file} is not an object. Nothing was written.` };
  const added: string[] = [];
  const kept: string[] = [];
  for (const plan of plans) {
    if (Object.prototype.hasOwnProperty.call(define, plan.id)) { kept.push(plan.id); continue; }
    if (plan.source !== 'detected') continue;
    define[plan.id] = portableDefinition(plan, root);
    added.push(plan.id);
  }
  if (added.length) {
    config.services = { ...services, define };
    fs.writeFileSync(file, JSON.stringify(config, null, 2) + '\n');
  }
  return { ok: true, file, added, kept };
}
