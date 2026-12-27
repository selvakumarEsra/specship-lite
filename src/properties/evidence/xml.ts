/**
 * A small XML element tree for the evidence readers (PEVID-DOC).
 *
 * SpecShip-lite takes no XML dependency (REQ-LITE-001). JaCoCo, Cobertura,
 * PIT and JUnit reports are plain element trees with attributes and text, so
 * this reader keeps elements, attributes and text (CDATA included) and skips
 * comments, processing instructions and DOCTYPE.
 */
import { decodeXmlEntities } from '../../verify/junit-xml';

export interface XmlElement {
  name: string;
  attrs: Record<string, string>;
  children: XmlElement[];
  /** Concatenated text and CDATA directly inside this element. */
  text: string;
}

function parseAttrs(src: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([A-Za-z_:][\w:.-]*)\s*=\s*("([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) out[m[1]!] = decodeXmlEntities(m[3] ?? m[4] ?? '');
  return out;
}

/** Parse a document; throws when no root element is found or tags do not nest. */
export function parseXml(raw: string, origin = 'report'): XmlElement {
  const text = raw.replace(/^﻿/, '');
  const root: XmlElement = { name: '#document', attrs: {}, children: [], text: '' };
  const stack: XmlElement[] = [root];
  const re =
    /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE(?:[^[>]|\[[\s\S]*?\])*>|<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[^>]*?)?)(\/?)>|([^<]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const top = stack[stack.length - 1]!;
    if (m[1] !== undefined) {
      top.text += m[1];
    } else if (m[3] !== undefined) {
      const [, , closing, name, attrs, selfClose] = m;
      if (closing) {
        if (top.name !== name) throw new Error(`${origin}: mismatched </${name}>`);
        stack.pop();
      } else {
        const el: XmlElement = { name: name!, attrs: parseAttrs(attrs ?? ''), children: [], text: '' };
        top.children.push(el);
        if (!selfClose) stack.push(el);
      }
    } else if (m[6] !== undefined) {
      top.text += decodeXmlEntities(m[6]);
    }
  }
  const first = root.children[0];
  if (!first) throw new Error(`${origin}: no XML root element`);
  return first;
}

/** Every descendant element named `name` (document order). */
export function findAll(el: XmlElement, name: string): XmlElement[] {
  const out: XmlElement[] = [];
  const walk = (e: XmlElement): void => {
    for (const c of e.children) {
      if (c.name === name) out.push(c);
      walk(c);
    }
  };
  walk(el);
  return out;
}

/** The first direct child named `name`. */
export function child(el: XmlElement, name: string): XmlElement | undefined {
  return el.children.find((c) => c.name === name);
}

/** Text of the first direct child named `name`, trimmed ('' when absent). */
export function childText(el: XmlElement, name: string): string {
  return (child(el, name)?.text ?? '').trim();
}
