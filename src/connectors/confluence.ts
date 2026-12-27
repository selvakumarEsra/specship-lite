/**
 * Confluence Data Center connector (CONFL-DOC, REQ-CONFL-001..005).
 *
 * Publishes one storage-format page per approved spec document — the document
 * rendered from its Markdown, then its traceability table — plus one page
 * holding the project's Mermaid flow diagram. Data Center REST API only
 * (`/rest/api/space`, `/rest/api/content`) with a personal access token sent
 * as Bearer through the shared guarded transport (REQ-CONN-001).
 *
 * A page is found by its exact title in the space, created when absent and
 * updated in place (version + 1) when present; a page whose version message
 * already carries the body's fingerprint is left alone. Nothing is written
 * without a confirmation, and an unapproved document is refused before any
 * request is sent.
 */

import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import * as YAML from 'yaml';
import { ConnectorHttp } from './http';
import { resolveConnectorSettings, type ConnectorSettings } from './config';
import { ConnectorError } from './types';
import { hasApproval, readWorkState } from '../guard/work-state';
import type { Spec, SpecLink } from '../types';

// ---------------------------------------------------------------------------
// Storage format rendering (REQ-CONFL-002)
// ---------------------------------------------------------------------------

/** Escape text for XHTML element content and attribute values. */
export function escapeXml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Characters XML 1.0 forbids (C0 controls other than tab, newline, return). */
function stripControl(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '');
}

/** A CDATA section that stays closed exactly once, whatever the text holds. */
export function cdata(text: string): string {
  return `<![CDATA[${text.split(']]>').join(']]]]><![CDATA[>')}]]>`;
}

/** A Confluence `code` macro around plain text. */
export function codeMacro(text: string, language?: string, title?: string): string {
  const params = [
    language ? `<ac:parameter ac:name="language">${escapeXml(language)}</ac:parameter>` : '',
    title ? `<ac:parameter ac:name="title">${escapeXml(title)}</ac:parameter>` : '',
  ].join('');
  return `<ac:structured-macro ac:name="code">${params}<ac:plain-text-body>${cdata(stripControl(text))}</ac:plain-text-body></ac:structured-macro>`;
}

const PH = '\u0000';

/**
 * Inline Markdown → storage: code spans and links become opaque placeholders
 * first, the rest is escaped, then `**strong**` and `*em*`. Emphasis content
 * never holds `*`, so no tag can open inside one and close outside it.
 */
function renderInline(raw: string): string {
  const tokens: string[] = [];
  const hold = (html: string): string => `${PH}${tokens.push(html) - 1}${PH}`;
  let text = stripControl(raw).replace(/<!--.*?-->/g, '');
  text = text.replace(/`([^`]+)`/g, (_m, code: string) => hold(`<code>${escapeXml(code)}</code>`));
  text = text.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label: string, href: string) =>
    /^(https?:\/\/|\/|#)/.test(href) ? hold(`<a href="${escapeXml(href)}">${escapeXml(label)}</a>`) : hold(escapeXml(label)),
  );
  text = escapeXml(text);
  text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  text = text.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  return text.replace(new RegExp(`${PH}(\\d+)${PH}`, 'g'), (_m, i: string) => tokens[Number(i)] ?? '');
}

function splitRow(line: string): string[] {
  let t = line.trim();
  if (t.startsWith('|')) t = t.slice(1);
  if (t.endsWith('|')) t = t.slice(0, -1);
  return t.split('|').map((c) => c.trim());
}

const TABLE_SEPARATOR = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

/** Drop a leading `---` frontmatter block. */
export function stripFrontmatter(markdown: string): string {
  const m = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(markdown);
  return m ? markdown.slice(m[0].length) : markdown;
}

/**
 * Block Markdown → Confluence storage format (REQ-CONFL-002.A1, .P1):
 * headings, paragraphs, bullet and numbered lists, pipe tables, fenced blocks
 * (as `code` macros). `<!-- id: … -->` comments are dropped.
 */
export function markdownToStorage(markdown: string): string {
  const lines = stripFrontmatter(String(markdown ?? '')).replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  let para: string[] = [];
  let list: { tag: 'ul' | 'ol'; items: string[] } | null = null;

  const flushPara = (): void => {
    if (para.length) out.push(`<p>${renderInline(para.join(' '))}</p>`);
    para = [];
  };
  const flushList = (): void => {
    if (list) out.push(`<${list.tag}>${list.items.map((i) => `<li>${renderInline(i)}</li>`).join('')}</${list.tag}>`);
    list = null;
  };
  const flush = (): void => {
    flushPara();
    flushList();
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const trimmed = line.trim();

    const fence = /^(`{3,}|~{3,})\s*([A-Za-z0-9_+-]*)/.exec(trimmed);
    if (fence) {
      flush();
      const marker = fence[1]!;
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.trim().startsWith(marker)) body.push(lines[i++]!);
      out.push(codeMacro(body.join('\n'), fence[2] || undefined));
      continue;
    }
    if (/^<!--.*-->$/.test(trimmed)) continue;
    if (trimmed === '') {
      flush();
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(trimmed);
    if (heading) {
      flush();
      const level = heading[1]!.length;
      out.push(`<h${level}>${renderInline(heading[2]!.replace(/\s+#+\s*$/, ''))}</h${level}>`);
      continue;
    }
    if (trimmed.startsWith('|') && i + 1 < lines.length && TABLE_SEPARATOR.test(lines[i + 1]!)) {
      flush();
      const header = splitRow(trimmed);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i]!.trim().startsWith('|')) rows.push(splitRow(lines[i++]!));
      i--;
      const th = header.map((c) => `<th>${renderInline(c)}</th>`).join('');
      const trs = rows.map((r) => `<tr>${header.map((_h, k) => `<td>${renderInline(r[k] ?? '')}</td>`).join('')}</tr>`).join('');
      out.push(`<table><tbody><tr>${th}</tr>${trs}</tbody></table>`);
      continue;
    }
    const bullet = /^\s*[-*+]\s+(.*)$/.exec(line);
    const numbered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (bullet || numbered) {
      flushPara();
      const tag = bullet ? 'ul' : 'ol';
      if (list && list.tag !== tag) flushList();
      if (!list) list = { tag, items: [] };
      list.items.push((bullet ?? numbered)![1]!);
      continue;
    }
    if (list && /^\s+\S/.test(line)) {
      // An indented continuation line belongs to the last item.
      const items: string[] = list.items;
      items[items.length - 1] += ` ${trimmed}`;
      continue;
    }
    flushList();
    para.push(trimmed);
  }
  flush();
  return out.join('\n');
}

// ---------------------------------------------------------------------------
// Traceability (REQ-CONFL-002.A2)
// ---------------------------------------------------------------------------

/** The read slice of the spec store the table needs. */
export interface TraceSource {
  getSpecsByFile(sourcePath: string): Spec[];
  getLinksBySpec(specId: string): SpecLink[];
}

export interface TraceRow {
  id: string;
  kind: 'requirement' | 'criterion';
  text: string;
  implementedBy: string[];
  verifiedBy: string[];
  /** Distinct link states, or `not linked`. */
  state: string;
}

function firstLine(text: string, max = 160): string {
  const line = text
    .replace(/<!--.*?-->/g, '')
    .split('\n')
    .map((l) => l.replace(/^\s*[-*]\s+/, '').trim())
    .find((l) => l.length > 0) ?? '';
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/** One row per requirement and per criterion or property of the document. */
export function buildTraceability(source: TraceSource, sourcePath: string): TraceRow[] {
  const specs = source.getSpecsByFile(sourcePath).slice().sort((a, b) => (a.startLine ?? 0) - (b.startLine ?? 0));
  const requirementIds = new Set(specs.filter((s) => s.kind === 'requirement').map((s) => s.id));
  const rows: TraceRow[] = [];
  for (const s of specs) {
    const isReq = s.kind === 'requirement';
    const isCriterion = !isReq && !!s.parentId && requirementIds.has(s.parentId);
    if (!isReq && !isCriterion) continue;
    const links = source.getLinksBySpec(s.id);
    const target = (l: SpecLink): string => `${l.targetFilePath}:${l.targetQualifiedName}`;
    const states = [...new Set(links.map((l) => l.state))].sort();
    rows.push({
      id: s.id,
      kind: isReq ? 'requirement' : 'criterion',
      text: isReq ? s.title : firstLine(s.body || s.title),
      implementedBy: [...new Set(links.filter((l) => l.kind === 'implements').map(target))].sort(),
      verifiedBy: [...new Set(links.filter((l) => l.kind === 'tests' || l.kind === 'validates').map(target))].sort(),
      state: states.length ? states.join(', ') : 'not linked',
    });
  }
  return rows;
}

export function renderTraceabilityTable(rows: TraceRow[]): string {
  const cell = (items: string[]): string => (items.length ? items.map((i) => `<code>${escapeXml(stripControl(i))}</code>`).join('<br/>') : '—');
  const header = '<tr><th>Id</th><th>Requirement or criterion</th><th>Implemented by</th><th>Verified by</th><th>Link state</th></tr>';
  const body = rows
    .map(
      (r) =>
        `<tr><td>${r.kind === 'requirement' ? `<strong>${escapeXml(r.id)}</strong>` : escapeXml(r.id)}</td>` +
        `<td>${escapeXml(stripControl(r.text))}</td><td>${cell(r.implementedBy)}</td><td>${cell(r.verifiedBy)}</td><td>${escapeXml(r.state)}</td></tr>`,
    )
    .join('');
  return `<table><tbody>${header}${body}</tbody></table>`;
}

// ---------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------

export interface PageDraft {
  /** The spec document id, or `flow-diagram`. */
  key: string;
  title: string;
  body: string;
  /** Short hash of title + body; carried in the version message. */
  fingerprint: string;
}

export function fingerprintOf(title: string, body: string): string {
  return crypto.createHash('sha256').update(`${title}\n${body}`).digest('hex').slice(0, 16);
}

export interface SpecDocument {
  id: string;
  title: string;
  sourcePath: string;
  markdown: string;
}

export function specPageTitle(doc: Pick<SpecDocument, 'id' | 'title'>): string {
  return `${doc.title} (${doc.id})`;
}

/** The page for one spec document (REQ-CONFL-002.A1/A2). No time or commit, so an unchanged spec renders the same body. */
export function buildSpecPage(doc: SpecDocument, rows: TraceRow[]): PageDraft {
  const title = specPageTitle(doc);
  const body = [
    '<ac:structured-macro ac:name="info"><ac:rich-text-body>' +
      `<p>Published by SpecShip from <code>${escapeXml(doc.sourcePath)}</code>. The spec in the repository is the contract — change it there; edits made on this page are overwritten on the next publish.</p>` +
      '</ac:rich-text-body></ac:structured-macro>',
    markdownToStorage(doc.markdown),
    '<h2>Traceability</h2>',
    rows.length ? renderTraceabilityTable(rows) : '<p>The spec store has no requirement for this document. Run <code>specship sync</code> and publish again.</p>',
  ].join('\n');
  return { key: doc.id, title, body, fingerprint: fingerprintOf(title, body) };
}

/** The Mermaid source inside a rendered flow-diagram file, or the text itself. */
export function mermaidSource(text: string): string {
  const m = /```mermaid\n([\s\S]*?)```/.exec(text);
  return (m ? m[1]! : text).replace(/\n+$/, '');
}

/** The project's flow diagram page (REQ-CONFL-002.A3). */
export function buildFlowDiagramPage(projectName: string, mermaid: string): PageDraft {
  const title = `${projectName} — flow diagram`;
  const body = [
    '<p>The application flow, derived from the code by SpecShip (entry points and the calls reachable from them). The source below is Mermaid.</p>',
    codeMacro(mermaidSource(mermaid), undefined, 'Flow diagram (Mermaid)'),
  ].join('\n');
  return { key: 'flow-diagram', title, body, fingerprint: fingerprintOf(title, body) };
}

// ---------------------------------------------------------------------------
// Approval (REQ-CONFL-003)
// ---------------------------------------------------------------------------

export interface ApprovalVerdict {
  approved: boolean;
  via?: 'frontmatter' | 'work-state';
  reason?: string;
}

export function frontmatterOf(markdown: string): Record<string, unknown> {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(markdown);
  if (!m) return {};
  try {
    const parsed = YAML.parse(m[1]!);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Approved by `status: approved` in the frontmatter, or approval 1 in the work state for one of its requirements. */
export function documentApproval(projectRoot: string, doc: SpecDocument, requirementIds: string[]): ApprovalVerdict {
  const status = frontmatterOf(doc.markdown).status;
  if (typeof status === 'string' && status.trim().toLowerCase() === 'approved') return { approved: true, via: 'frontmatter' };
  const state = readWorkState(projectRoot);
  if (state.requirement && requirementIds.includes(state.requirement) && hasApproval(state, 1)) {
    return { approved: true, via: 'work-state' };
  }
  return {
    approved: false,
    reason:
      `${doc.id} (${doc.sourcePath}) is not approved, so it was not published. Approve it first: record approval 1 with ` +
      '`specship approve` for one of its requirements, or set `status: approved` in its frontmatter once the spec has been reviewed.',
  };
}

// ---------------------------------------------------------------------------
// Client (REQ-CONFL-001, REQ-CONFL-004)
// ---------------------------------------------------------------------------

export interface ConfluencePage {
  id: string;
  title: string;
  version: number;
  message: string;
  storage?: string;
}

export class ConfluenceClient {
  readonly http: ConfluenceHttpLike;
  readonly space: string;
  readonly parentPage?: string;
  readonly baseUrl: string;

  constructor(settings: Pick<ConnectorSettings, 'baseUrl' | 'token' | 'caCertPath' | 'insecureTls' | 'timeoutMs'> & { space: string; parentPage?: string }) {
    const http = new ConnectorHttp({
      system: 'Confluence Data Center',
      baseUrl: settings.baseUrl,
      authHeader: `Bearer ${settings.token}`,
      secrets: [settings.token],
      caCertPath: settings.caCertPath,
      insecureTls: settings.insecureTls,
      timeoutMs: settings.timeoutMs,
    });
    this.http = http;
    this.baseUrl = http.baseUrl;
    this.space = settings.space;
    this.parentPage = settings.parentPage || undefined;
  }

  static fromConfig(cwd: string = process.cwd(), env: NodeJS.ProcessEnv = process.env): ConfluenceClient {
    const s = resolveConnectorSettings('confluence', cwd, env);
    return new ConfluenceClient({ ...s, space: s.space!, parentPage: s.parentPage });
  }

  /** Read-only probe: the configured space (REQ-CONFL-001.A1). */
  async testConnection(): Promise<{ ok: true; space: string; name: string }> {
    const body = await this.http.getJson<any>(`/rest/api/space/${encodeURIComponent(this.space)}`);
    return { ok: true, space: String(body?.key ?? this.space), name: String(body?.name ?? this.space) };
  }

  /** The page with exactly this title in the space, or null. */
  async findPage(title: string): Promise<ConfluencePage | null> {
    const q = new URLSearchParams({ spaceKey: this.space, title, type: 'page', expand: 'version,body.storage' });
    const body = await this.http.getJson<any>(`/rest/api/content?${q.toString()}`);
    const hit = (Array.isArray(body?.results) ? body.results : []).find((r: any) => r?.title === title);
    if (!hit) return null;
    return {
      id: String(hit.id),
      title: String(hit.title),
      version: Number(hit.version?.number ?? 1),
      message: String(hit.version?.message ?? ''),
      storage: typeof hit.body?.storage?.value === 'string' ? hit.body.storage.value : undefined,
    };
  }

  async createPage(draft: PageDraft): Promise<{ id: string; version: number }> {
    const res = await this.http.request('POST', '/rest/api/content', {
      json: {
        type: 'page',
        title: draft.title,
        space: { key: this.space },
        ...(this.parentPage ? { ancestors: [{ id: this.parentPage }] } : {}),
        version: { number: 1, message: versionMessage(draft) },
        body: { storage: { value: draft.body, representation: 'storage' } },
      },
    });
    const body = this.http.parseJson<any>(res);
    return { id: String(body?.id ?? ''), version: Number(body?.version?.number ?? 1) };
  }

  async updatePage(pageId: string, draft: PageDraft, nextVersion: number): Promise<{ id: string; version: number }> {
    const res = await this.http.request('PUT', `/rest/api/content/${encodeURIComponent(pageId)}`, {
      json: {
        id: pageId,
        type: 'page',
        title: draft.title,
        space: { key: this.space },
        version: { number: nextVersion, message: versionMessage(draft) },
        body: { storage: { value: draft.body, representation: 'storage' } },
      },
    });
    const body = this.http.parseJson<any>(res);
    return { id: String(body?.id ?? pageId), version: Number(body?.version?.number ?? nextVersion) };
  }

  pageUrl(pageId: string): string {
    return `${this.baseUrl}/pages/viewpage.action?pageId=${encodeURIComponent(pageId)}`;
  }
}

/** The slice of the transport the client uses (lets the class hold the real one). */
type ConfluenceHttpLike = ConnectorHttp;

export function versionMessage(draft: Pick<PageDraft, 'fingerprint'>): string {
  return `Published by SpecShip (specship:${draft.fingerprint})`;
}

// ---------------------------------------------------------------------------
// Plan and publish
// ---------------------------------------------------------------------------

export interface PagePlan {
  key: string;
  title: string;
  action: 'create' | 'update' | 'unchanged';
  pageId?: string;
  currentVersion?: number;
  draft: PageDraft;
}

export interface ConfluencePlan {
  document: string;
  sourcePath: string;
  space: string;
  approvedVia: 'frontmatter' | 'work-state';
  pages: PagePlan[];
  /** Hash of every page's title, action, id, version and body fingerprint. */
  fingerprint: string;
  notes: string[];
}

export class ConfluenceRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfluenceRefusal';
  }
}

/** Where the publish reads the spec store and the flow diagram. */
export interface PublishContext {
  source: TraceSource & { getSpecById(id: string): Spec | null };
  /** Mermaid source of the project's flow diagram, or null when none can be built. */
  diagram: string | null;
  projectName: string;
}

/** Resolve a document argument (a doc id or a path to a spec file) to the document. */
export function resolveSpecDocument(projectRoot: string, document: string, ctx: PublishContext): SpecDocument {
  let sourcePath: string;
  let byId: Spec | null = null;
  if (/\.(md|markdown)$/i.test(document)) {
    const abs = path.resolve(projectRoot, document);
    sourcePath = path.relative(projectRoot, abs).split(path.sep).join('/');
  } else {
    byId = ctx.source.getSpecById(document);
    if (!byId) throw new ConfluenceRefusal(`No spec "${document}" in the spec store. Name a spec document id or a file under specs/, and run "specship sync" if it is new.`);
    sourcePath = byId.sourcePath;
  }
  let markdown: string;
  try {
    markdown = fs.readFileSync(path.join(projectRoot, sourcePath), 'utf-8');
  } catch {
    throw new ConfluenceRefusal(`Cannot read the spec file ${sourcePath}.`);
  }
  const fm = frontmatterOf(markdown);
  const inFile = ctx.source.getSpecsByFile(sourcePath);
  const docSpec = inFile.find((s) => s.kind === 'document') ?? (byId && byId.kind === 'document' ? byId : undefined);
  const id = typeof fm.id === 'string' && fm.id ? fm.id : docSpec?.id ?? path.basename(sourcePath).replace(/\.[^.]+$/, '');
  const title = typeof fm.title === 'string' && fm.title ? fm.title : docSpec?.title ?? id;
  return { id, title, sourcePath, markdown };
}

/**
 * Build the plan (REQ-CONFL-003/004): refuse an unapproved document before any
 * request, then look each page up by title — create, update or unchanged.
 */
export async function planConfluencePublish(input: {
  projectRoot: string;
  document: string;
  client: ConfluenceClient;
  context: PublishContext;
  withDiagram?: boolean;
}): Promise<ConfluencePlan> {
  const { projectRoot, client, context } = input;
  const doc = resolveSpecDocument(projectRoot, input.document, context);
  const specs = context.source.getSpecsByFile(doc.sourcePath);
  const requirementIds = specs.filter((s) => s.kind === 'requirement').map((s) => s.id);
  const verdict = documentApproval(projectRoot, doc, requirementIds);
  if (!verdict.approved) throw new ConfluenceRefusal(verdict.reason!);

  const notes: string[] = [];
  const drafts: PageDraft[] = [buildSpecPage(doc, buildTraceability(context.source, doc.sourcePath))];
  if (input.withDiagram !== false) {
    if (context.diagram && context.diagram.trim()) drafts.push(buildFlowDiagramPage(context.projectName, context.diagram));
    else notes.push('No flow diagram page: the index has no execution flows to draw (run "specship sync" or "specship diagram").');
  }

  const pages: PagePlan[] = [];
  for (const draft of drafts) {
    const found = await client.findPage(draft.title);
    if (!found) pages.push({ key: draft.key, title: draft.title, action: 'create', draft });
    else {
      const same = found.message.includes(`specship:${draft.fingerprint}`) || found.storage === draft.body;
      pages.push({ key: draft.key, title: draft.title, action: same ? 'unchanged' : 'update', pageId: found.id, currentVersion: found.version, draft });
    }
  }
  const fingerprint = crypto
    .createHash('sha256')
    .update(JSON.stringify(pages.map((p) => [p.title, p.action, p.pageId ?? null, p.currentVersion ?? null, p.draft.fingerprint])))
    .digest('hex')
    .slice(0, 16);
  return { document: doc.id, sourcePath: doc.sourcePath, space: client.space, approvedVia: verdict.via!, pages, fingerprint, notes };
}

export interface PageResult {
  title: string;
  action: 'created' | 'updated' | 'unchanged' | 'conflict';
  pageId?: string;
  version?: number;
  url?: string;
  reason?: string;
}

/** Carry out one page of the plan (REQ-CONFL-004). A 409 is reported, never retried. */
export async function publishPage(client: ConfluenceClient, page: PagePlan): Promise<PageResult> {
  try {
    if (page.action === 'unchanged') {
      return { title: page.title, action: 'unchanged', pageId: page.pageId, version: page.currentVersion, url: page.pageId ? client.pageUrl(page.pageId) : undefined };
    }
    if (page.action === 'create') {
      const r = await client.createPage(page.draft);
      return { title: page.title, action: 'created', pageId: r.id, version: r.version, url: client.pageUrl(r.id) };
    }
    const r = await client.updatePage(page.pageId!, page.draft, (page.currentVersion ?? 1) + 1);
    return { title: page.title, action: 'updated', pageId: r.id, version: r.version, url: client.pageUrl(r.id) };
  } catch (err) {
    if (err instanceof ConnectorError && err.kind === 'conflict') {
      return {
        title: page.title,
        action: 'conflict',
        pageId: page.pageId,
        reason: `conflict: "${page.title}" changed in Confluence while publishing (version ${page.currentVersion ?? '?'} is stale). Publish again to rebase on the new version.`,
      };
    }
    throw err;
  }
}

export interface PublishOutcome {
  status: 'published' | 'planned' | 'declined' | 'refused' | 'skipped' | 'conflict';
  reason?: string;
  plan?: ConfluencePlan;
  pages?: PageResult[];
  lines: string[];
}

export function describePlan(plan: ConfluencePlan): string[] {
  const verb = { create: 'create', update: 'update', unchanged: 'leave unchanged' } as const;
  return [
    `Confluence space ${plan.space} — ${plan.document} (${plan.sourcePath}), approved by ${plan.approvedVia === 'frontmatter' ? 'its frontmatter status' : 'approval 1 in the work state'}:`,
    ...plan.pages.map((p) => `  - ${verb[p.action]} "${p.title}"${p.pageId ? ` (page ${p.pageId}, version ${p.currentVersion})` : ''}`),
    ...plan.notes.map((n) => `  note: ${n}`),
    `Plan fingerprint: ${plan.fingerprint}`,
  ];
}

/**
 * The whole publish (REQ-CONFL-001.A2, REQ-CONFL-005): plan, confirm, write.
 * A connector failure is `skipped` with its reason — never a success.
 */
export async function publishConfluenceDocument(opts: {
  projectRoot: string;
  document: string;
  client: ConfluenceClient;
  context: PublishContext;
  /** Asked with the plan; false = no write. */
  confirm: (plan: ConfluencePlan) => boolean | Promise<boolean>;
  dryRun?: boolean;
  /** When set, the plan's fingerprint must equal it (the MCP confirmation). */
  expectedFingerprint?: string;
  withDiagram?: boolean;
}): Promise<PublishOutcome> {
  let plan: ConfluencePlan;
  try {
    plan = await planConfluencePublish(opts);
  } catch (err) {
    if (err instanceof ConfluenceRefusal) return { status: 'refused', reason: err.message, lines: [err.message] };
    return skipped(err);
  }
  const lines = describePlan(plan);
  if (opts.dryRun) return { status: 'planned', plan, lines: [...lines, 'Dry run: nothing was written.'] };
  if (opts.expectedFingerprint !== undefined && opts.expectedFingerprint !== plan.fingerprint) {
    const reason = `The plan changed since it was previewed (fingerprint ${plan.fingerprint}, expected ${opts.expectedFingerprint}); nothing was written. Preview again and confirm the new plan.`;
    return { status: 'declined', reason, plan, lines: [...lines, reason] };
  }
  if (plan.pages.every((p) => p.action === 'unchanged')) {
    return { status: 'published', plan, pages: await Promise.all(plan.pages.map((p) => publishPage(opts.client, p))), lines: [...lines, 'Every page is already up to date; nothing was written.'] };
  }
  if (!(await opts.confirm(plan))) return { status: 'declined', reason: 'Not confirmed; nothing was written.', plan, lines: [...lines, 'Not confirmed; nothing was written.'] };

  const pages: PageResult[] = [];
  try {
    for (const p of plan.pages) pages.push(await publishPage(opts.client, p));
  } catch (err) {
    const s = skipped(err);
    return { ...s, plan, pages, lines: [...lines, ...pages.map(pageLine), ...s.lines] };
  }
  const conflict = pages.find((p) => p.action === 'conflict');
  return {
    status: conflict ? 'conflict' : 'published',
    reason: conflict?.reason,
    plan,
    pages,
    lines: [...lines, ...pages.map(pageLine)],
  };
}

function pageLine(p: PageResult): string {
  if (p.action === 'conflict') return `  ✗ ${p.reason}`;
  return `  ${p.action} "${p.title}"${p.version ? ` (version ${p.version})` : ''}${p.url ? ` — ${p.url}` : ''}`;
}

function skipped(err: unknown): PublishOutcome {
  const reason = err instanceof ConnectorError ? `${err.kind}: ${err.message}` : err instanceof Error ? err.message : String(err);
  return { status: 'skipped', reason, lines: [`Confluence publish skipped — ${reason}`] };
}

/**
 * Open the project's spec store and render the flow diagram for a publish.
 * The caller closes the store.
 */
export async function openPublishContext(projectRoot: string): Promise<PublishContext & { close(): void }> {
  const { DatabaseConnection, getDatabasePath } = await import('../db');
  const { SpecQueries } = await import('../db/spec-queries');
  const { QueryBuilder } = await import('../db/queries');
  const { collectFlows, renderMermaidFlowchart, resolveDiagramConfig } = await import('../diagram/flow-diagram');
  const dbPath = getDatabasePath(projectRoot);
  if (!fs.existsSync(dbPath)) {
    throw new ConfluenceRefusal(`No SpecShip index at ${projectRoot}. Run "specship init" and "specship sync" first.`);
  }
  const conn = DatabaseConnection.open(dbPath);
  const specQueries = new SpecQueries(conn.getDb());
  let diagram: string | null = null;
  try {
    const config = resolveDiagramConfig(projectRoot);
    const flow = collectFlows(new QueryBuilder(conn.getDb()), config.depth);
    diagram = flow.nodes.size > 0 ? renderMermaidFlowchart(flow, config) : null;
  } catch {
    diagram = null;
  }
  return {
    source: specQueries,
    diagram,
    projectName: path.basename(projectRoot),
    close: () => conn.close(),
  };
}
