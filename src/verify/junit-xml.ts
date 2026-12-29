/**
 * JUnit XML report parsing (REQ-STACK-002) — Surefire/Failsafe for Maven,
 * `pytest --junitxml`, and any other runner that writes the format.
 *
 * SpecShip-lite takes no XML dependency (REQ-LITE-001), and a JUnit report uses
 * a small, flat subset of XML: `<testsuites>`, `<testsuite>`, `<testcase>` and
 * the `<failure>`/`<error>`/`<skipped>` children. This reader tokenizes exactly
 * that subset and ignores everything else (properties, system-out, …).
 */
import type { ReportedTestCase } from './report-ingest';
import { TestReportParseError } from './report-ingest';
import type { ProjectFiles } from './report-files';

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

/** Decode the five predefined XML entities and numeric character references. */
export function decodeXmlEntities(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (whole, ref: string) => {
    if (ref.startsWith('#x')) return String.fromCodePoint(parseInt(ref.slice(2), 16));
    if (ref.startsWith('#')) return String.fromCodePoint(parseInt(ref.slice(1), 10));
    return ENTITIES[ref] ?? whole;
  });
}

function parseAttrs(src: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([A-Za-z_:][\w:.-]*)\s*=\s*("([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) out[m[1]!] = decodeXmlEntities(m[3] ?? m[4] ?? '');
  return out;
}

/** Does this text look like a JUnit XML report (vs JSON / a go stream)? */
export function looksLikeJunitXml(raw: string): boolean {
  const t = raw.replace(/^﻿/, '').trimStart();
  return t.startsWith('<') && /<testsuites?\b/.test(t);
}

interface OpenCase {
  attrs: Record<string, string>;
  status: ReportedTestCase['status'];
  failureMessage?: string;
  failureKind?: 'failure' | 'error';
  /** Collecting the body text of a failure/error element. */
  inFailure: boolean;
  failureBody: string;
}

/**
 * Parse one JUnit XML document. `origin` names the file in error messages.
 * A document with no `<testsuite>`/`<testsuites>` root is a parse error, so a
 * truncated or foreign XML file never reads as "no tests".
 */
export function parseJunitXmlReport(raw: string, files: ProjectFiles, origin = 'report'): ReportedTestCase[] {
  const text = raw.replace(/^﻿/, '');
  if (text.trim().length === 0) throw new TestReportParseError(`${origin}: report file is empty`);
  if (!looksLikeJunitXml(text)) {
    throw new TestReportParseError(`${origin}: not a JUnit XML report (no <testsuite> or <testsuites> element)`);
  }

  const cases: ReportedTestCase[] = [];
  let open: OpenCase | null = null;
  let depth = 0; // open testsuite(s) elements
  let sawSuite = false;
  const tagRe = /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE[\s\S]*?>|<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[^>]*?)?)(\/?)>|([^<]+)/g;
  let m: RegExpExecArray | null;

  const close = (c: OpenCase): void => {
    const name = c.attrs.name ?? '';
    if (!name) return;
    const classname = c.attrs.classname ?? '';
    const fileAttr = c.attrs.file ? c.attrs.file.replace(/\\/g, '/').replace(/^\.\//, '') : '';
    const file = fileAttr || (classname ? files.fileForClassname(classname) : null) || classname || '';
    cases.push({
      file,
      title: name,
      fullName: classname ? `${classname}.${name}` : name,
      status: c.status,
      ...(c.failureMessage ? { failureMessage: c.failureMessage } : {}),
      ...(c.failureKind ? { failureKind: c.failureKind } : {}),
    });
  };

  while ((m = tagRe.exec(text)) !== null) {
    const [, cdata, slash, tag, attrSrc, selfClose, chars] = m;
    if (cdata !== undefined || chars !== undefined) {
      if (open?.inFailure) open.failureBody += cdata ?? decodeXmlEntities(chars ?? '');
      continue;
    }
    if (!tag) continue; // comment, PI, doctype
    const local = tag.includes(':') ? tag.split(':').pop()! : tag;
    if (local === 'testsuites' || local === 'testsuite') {
      sawSuite = true;
      if (slash) depth = Math.max(0, depth - 1);
      else if (!selfClose) depth++;
      continue;
    }
    if (local === 'testcase') {
      if (slash) {
        if (open) close(open);
        open = null;
      } else {
        if (open) close(open); // tolerate a missing close tag
        open = { attrs: parseAttrs(attrSrc ?? ''), status: 'passed', inFailure: false, failureBody: '' };
        if (selfClose) {
          close(open);
          open = null;
        }
      }
      continue;
    }
    if (!open) continue;
    if (local === 'failure' || local === 'error') {
      if (slash) {
        open.inFailure = false;
        if (!open.failureMessage) open.failureMessage = open.failureBody.trim() || undefined;
        else if (open.failureBody.trim()) open.failureMessage += `\n${open.failureBody.trim()}`;
        continue;
      }
      open.status = 'failed';
      if (!open.failureKind) open.failureKind = local;
      const a = parseAttrs(attrSrc ?? '');
      open.failureMessage = a.message || a.type || undefined;
      open.failureBody = '';
      open.inFailure = !selfClose;
      continue;
    }
    if (local === 'skipped') {
      if (!slash && open.status !== 'failed') open.status = 'skipped';
      continue;
    }
  }
  if (open) close(open);
  if (!sawSuite) throw new TestReportParseError(`${origin}: not a JUnit XML report`);
  return cases;
}
