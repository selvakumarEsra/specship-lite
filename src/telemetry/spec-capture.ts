/**
 * Spec lifecycle transitions and the daily inventory (DEVPORTAL-DOC,
 * REQ-DEVPORTAL-009), emitted by `specship sync`.
 *
 * Each requirement's rolled-up status (REQ-FUNNEL-007) maps onto a lifecycle
 * state: authored (no link, or links still in progress), implemented,
 * verified, drifted (any degraded link). Sync compares the states with the
 * ones it stored last time and emits one `specship.spec/1` per transition.
 *
 *   - A clone's first sync stores a baseline and emits nothing (A4).
 *   - Lifecycle event ids hash repo, requirement, transition and cycle, so
 *     every clone that observes the same transition produces the same id (A3).
 *   - `authored_at` is the author time of the first commit holding the
 *     requirement's id, else the sync time (A1).
 */

import { execFileSync } from 'child_process';
import type { SqliteDatabase } from '../db/sqlite-adapter';
import { summarizeBriefFunnel, type FunnelLookup } from '../resolution/brief-link-resolver';
import { inventoryRows } from '../mcp/spec-tools';
import { SpecQueries } from '../db/spec-queries';
import { emitEvent, configForEmit, stableEventId } from './emit';
import { getState, setState } from './outbox';
import { resolveIdentity } from './identity';

export type LifecycleState = 'authored' | 'implemented' | 'verified' | 'drifted';

interface StoredState {
  state: LifecycleState;
  /** How many times the requirement has drifted and been repaired. */
  cycle: number;
}

/** Rolled-up status → lifecycle state. */
export function lifecycleStateOf(status: string): LifecycleState {
  if (status === 'verified') return 'verified';
  if (status === 'implemented') return 'implemented';
  if (status === 'needs-attention') return 'drifted';
  return 'authored'; // authored, in-progress
}

/** A requirement's lifecycle state in the local index, or null when it is not indexed (REQ-USAGE-002). */
export function lifecycleStateFor(db: SqliteDatabase, requirement: string): LifecycleState | null {
  try {
    const row = inventoryRows(new SpecQueries(db)).find((r) => r.id === requirement);
    return row ? lifecycleStateOf(row.status) : null;
  } catch {
    return null;
  }
}

export interface Transition {
  event: 'authored' | 'implemented' | 'verified' | 'drifted' | 'repaired';
  prior: LifecycleState | 'none';
  cycle: number;
}

const RANK: Record<LifecycleState, number> = { authored: 0, implemented: 1, verified: 2, drifted: -1 };

/**
 * The events for one requirement moving from `prev` to `next` (REQ-DEVPORTAL-009.A2).
 * A jump (authored → verified) emits each step it passes; a step back without
 * drift (verified → implemented) emits nothing.
 */
export function transitionsFor(prev: StoredState | null, next: LifecycleState): { events: Transition[]; stored: StoredState } {
  const events: Transition[] = [];
  if (prev === null) {
    events.push({ event: 'authored', prior: 'none', cycle: 0 });
    let at: LifecycleState = 'authored';
    if (next === 'implemented' || next === 'verified') {
      events.push({ event: 'implemented', prior: at, cycle: 0 });
      at = 'implemented';
    }
    if (next === 'verified') events.push({ event: 'verified', prior: at, cycle: 0 });
    if (next === 'drifted') events.push({ event: 'drifted', prior: at, cycle: 0 });
    return { events, stored: { state: next, cycle: 0 } };
  }
  const { state, cycle } = prev;
  if (state === next) return { events, stored: prev };
  if (next === 'drifted') {
    events.push({ event: 'drifted', prior: state, cycle });
    return { events, stored: { state: 'drifted', cycle } };
  }
  if (state === 'drifted') {
    if (next === 'authored') return { events, stored: { state: next, cycle } }; // links removed: not a repair
    events.push({ event: 'repaired', prior: 'drifted', cycle });
    return { events, stored: { state: next, cycle: cycle + 1 } };
  }
  if (RANK[next] > RANK[state]) {
    let at = state;
    if (at === 'authored' && (next === 'implemented' || next === 'verified')) {
      events.push({ event: 'implemented', prior: at, cycle });
      at = 'implemented';
    }
    if (next === 'verified') events.push({ event: 'verified', prior: at, cycle });
  }
  return { events, stored: { state: next, cycle } };
}

/** Author time of the first commit that contains the requirement's id marker, or null. */
export function authoredAtFromGit(projectRoot: string, file: string, id: string): string | null {
  return firstCommitOf(projectRoot, file, id)?.at ?? null;
}

/** Author email of the commit that added the id marker to its file, or null when uncommitted (REQ-USAGE-004). */
export function authorFromGit(projectRoot: string, file: string, id: string): string | null {
  return firstCommitOf(projectRoot, file, id)?.author ?? null;
}

/** The first commit holding `id: <id> -->` in `file`: its author time and email. */
function firstCommitOf(projectRoot: string, file: string, id: string): { at: string; author: string | null } | null {
  try {
    const out = execFileSync('git', ['log', '--reverse', '--format=%aI%x09%ae', '-S', `id: ${id} -->`, '--', file], {
      cwd: projectRoot,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 10_000,
      windowsHide: true,
    }).trim();
    const first = out.split('\n')[0]?.trim();
    if (!first) return null;
    const [when, email] = first.split('\t');
    const t = Date.parse(when ?? '');
    if (Number.isNaN(t)) return null;
    return { at: new Date(t).toISOString(), author: email && email.length <= 256 ? email : null };
  } catch {
    return null;
  }
}

const STATE_KEY = 'spec_states';
const DOCUMENTS_KEY = 'spec_documents';
const INVENTORY_KEY = 'inventory_date';

export interface SpecCaptureResult {
  baseline: boolean;
  events: number;
  inventory: boolean;
}

/** Compare, emit, store. Never throws into sync. */
export function captureSpecLifecycle(
  db: SqliteDatabase,
  projectRoot: string,
  sq: FunnelLookup,
  now = new Date(),
  gitAuthoredAt: (file: string, id: string) => string | null = (f, id) => authoredAtFromGit(projectRoot, f, id),
  gitAuthor: (file: string, id: string) => string | null = (f, id) => authorFromGit(projectRoot, f, id),
): SpecCaptureResult {
  const result: SpecCaptureResult = { baseline: false, events: 0, inventory: false };
  try {
    const rows = inventoryRows(sq);
    const all = sq.getAllSpecs();
    const files = new Map(all.map((s) => [s.id, s.sourcePath]));
    // REQ-USAGE-004: each requirement's top-level document and criteria count.
    const byId = new Map(all.map((s) => [s.id, s]));
    const topDocument = (id: string): string | null => {
      let doc: string | null = null;
      let cur = byId.get(id);
      for (let hops = 0; cur?.parentId && hops < 20; hops++) {
        cur = byId.get(cur.parentId);
        if (cur?.kind === 'document') doc = cur.id;
      }
      return doc;
    };
    const criteriaOf = new Map<string, number>();
    for (const sp of all) if (sp.kind === 'acceptance' && sp.parentId) criteriaOf.set(sp.parentId, (criteriaOf.get(sp.parentId) ?? 0) + 1);
    const documents = all.filter((sp) => sp.kind === 'document' && !(sp.parentId && byId.get(sp.parentId)?.kind === 'document'));
    const docOf = new Map(rows.map((r) => [r.id, topDocument(r.id)]));
    const raw = getState(db, STATE_KEY);
    let stored: Record<string, StoredState> | null = null;
    try { stored = raw ? (JSON.parse(raw) as Record<string, StoredState>) : null; } catch { stored = null; }
    const next: Record<string, StoredState> = {};
    const repo = resolveIdentity(projectRoot, configForEmit(projectRoot)).repo ?? projectRoot;

    if (stored === null) {
      // First sync of this clone: record a baseline, emit no transitions (A4).
      for (const r of rows) next[r.id] = { state: lifecycleStateOf(r.status), cycle: 0 };
      result.baseline = true;
    } else {
      for (const r of rows) {
        const state = lifecycleStateOf(r.status);
        const prev = stored[r.id] ?? null;
        const { events, stored: s } = transitionsFor(prev, state);
        next[r.id] = s;
        if (events.length === 0) continue;
        const file = files.get(r.id) ?? '';
        const authoredAt = gitAuthoredAt(file, r.id) ?? now.toISOString();
        const authored = events.some((t) => t.event === 'authored');
        const author = authored ? gitAuthor(file, r.id) : null;
        for (const t of events) {
          emitEvent(db, projectRoot, {
            schema: 'specship.spec/1',
            payload: {
              requirement: r.id,
              spec_file: file.slice(0, 256),
              event: t.event,
              prior_state: t.prior,
              cycle: t.cycle,
              authored_at: authoredAt,
              document: docOf.get(r.id) ?? undefined,
              ...(t.event === 'authored' ? { criteria: criteriaOf.get(r.id) ?? 0, author } : {}),
            },
            eventId: stableEventId(repo, r.id, t.event, t.cycle),
            occurredAt: t.event === 'authored' && prev === null ? authoredAt : now.toISOString(),
          });
          result.events++;
        }
      }
    }
    setState(db, STATE_KEY, JSON.stringify(next));

    // REQ-USAGE-004: one `document_authored` the first time sync sees a document.
    let seenDocs: string[] | null = null;
    try { const v = getState(db, DOCUMENTS_KEY); seenDocs = v ? (JSON.parse(v) as string[]) : null; } catch { seenDocs = null; }
    // Older clones stored requirement states but no documents: their documents are the baseline too.
    if (seenDocs !== null || stored === null) {
      const known = new Set(seenDocs ?? []);
      for (const d of documents) {
        if (known.has(d.id)) continue;
        known.add(d.id);
        if (seenDocs === null) continue;
        const reqs = rows.filter((r) => docOf.get(r.id) === d.id);
        const file = d.sourcePath;
        const authoredAt = gitAuthoredAt(file, d.id) ?? now.toISOString();
        emitEvent(db, projectRoot, {
          schema: 'specship.spec/1',
          payload: {
            event: 'document_authored',
            document: d.id,
            spec_file: file.slice(0, 256),
            requirements: reqs.length,
            criteria: reqs.reduce((n, r) => n + (criteriaOf.get(r.id) ?? 0), 0),
            author: gitAuthor(file, d.id),
            authored_at: authoredAt,
          },
          eventId: stableEventId(repo, d.id, 'document_authored'),
          occurredAt: authoredAt,
        });
        result.events++;
      }
      setState(db, DOCUMENTS_KEY, JSON.stringify([...known]));
    } else {
      setState(db, DOCUMENTS_KEY, JSON.stringify(documents.map((d) => d.id)));
    }

    // The first sync of each UTC day: one inventory per repository (A5).
    const day = now.toISOString().slice(0, 10);
    if (getState(db, INVENTORY_KEY) !== day) {
      const count = (pred: (status: string) => boolean): number => rows.filter((r) => pred(r.status)).length;
      const developer = resolveIdentity(projectRoot, configForEmit(projectRoot)).developer ?? '';
      emitEvent(db, projectRoot, {
        schema: 'specship.inventory/1',
        payload: {
          date: day,
          requirements: rows.length,
          verified: count((s) => s === 'verified'),
          implemented: count((s) => s === 'implemented'),
          authored: count((s) => s === 'authored' || s === 'in-progress'),
          drifted: count((s) => s === 'needs-attention'),
          unlinked: count((s) => s === 'authored'),
          // REQ-USAGE-004
          documents: documents.length,
          criteria: rows.reduce((n, r) => n + (criteriaOf.get(r.id) ?? 0), 0),
          ideas: all.filter((sp) => sp.kind === 'brief').map((b) => summarizeBriefFunnel(sq, b)).filter((e) => e.state === 'idea').length,
        },
        eventId: stableEventId('inventory', repo, developer, day),
        occurredAt: now.toISOString(),
      });
      setState(db, INVENTORY_KEY, day);
      result.inventory = true;
    }
  } catch {
    /* lifecycle capture never fails a sync */
  }
  return result;
}
