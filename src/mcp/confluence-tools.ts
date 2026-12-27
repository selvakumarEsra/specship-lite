/**
 * Confluence MCP tools (CONFL-DOC, REQ-CONFL-005). Listed only when the
 * Confluence integration is enabled (`specship install --with-confluence` →
 * `SPECSHIP_INTEGRATIONS=confluence`).
 *
 * `specship_confluence_preview` is read-only: it returns the publish plan and
 * its fingerprint. `specship_confluence_publish` writes only with
 * `confirm: true` and the fingerprint of the plan as it stands now; the guard
 * denies it in the interactive session (G10), so in practice it runs from a
 * headless stage. No output carries the token.
 */

import type { ToolDefinition, ToolResult } from './tools';
import {
  ConfluenceClient,
  openPublishContext,
  publishConfluenceDocument,
  type PublishContext,
} from '../connectors/confluence';

function textResult(text: string): ToolResult {
  return { content: [{ type: 'text', text }] };
}
function errorResult(message: string): ToolResult {
  return { content: [{ type: 'text', text: message }], isError: true };
}

const documentProperty = {
  type: 'string',
  description: 'The spec document to publish: its document id (e.g. "CONFL-DOC") or its file under specs/ (e.g. "specs/payments.md").',
};

export const confluenceToolDefinitions: ToolDefinition[] = [
  {
    name: 'specship_confluence_preview',
    description:
      'Preview publishing an approved spec document to Confluence Data Center: which pages (the spec page with its ' +
      'traceability table, and the flow diagram page) would be created, updated or left unchanged, plus the plan ' +
      'fingerprint a confirmed publish needs. Read-only — never writes. An unapproved document is refused.',
    inputSchema: {
      type: 'object',
      properties: { document: documentProperty },
      required: ['document'],
    },
  },
  {
    name: 'specship_confluence_publish',
    description:
      'Publish an approved spec document to Confluence Data Center. Writes only when called with confirm: true and ' +
      'the plan_fingerprint returned by specship_confluence_preview for the plan the user confirmed; otherwise it ' +
      'writes nothing. Show the preview to the user and ask first.',
    inputSchema: {
      type: 'object',
      properties: {
        document: documentProperty,
        confirm: { type: 'boolean', description: 'true only after the user confirmed the previewed plan.' },
        plan_fingerprint: { type: 'string', description: 'The fingerprint from specship_confluence_preview.' },
      },
      required: ['document'],
    },
  },
];

export interface ConfluenceToolDeps {
  projectRoot: string;
  /** Test seams; production opens the configured client and the project store. */
  client?: ConfluenceClient;
  context?: PublishContext & { close?(): void };
}

async function withDeps(deps: ConfluenceToolDeps, run: (client: ConfluenceClient, ctx: PublishContext) => Promise<ToolResult>): Promise<ToolResult> {
  let client: ConfluenceClient;
  try {
    client = deps.client ?? ConfluenceClient.fromConfig(deps.projectRoot);
  } catch (err) {
    return errorResult(`Confluence is not configured: ${err instanceof Error ? err.message : String(err)}`);
  }
  let ctx: PublishContext & { close?(): void };
  try {
    ctx = deps.context ?? (await openPublishContext(deps.projectRoot));
  } catch (err) {
    return errorResult(err instanceof Error ? err.message : String(err));
  }
  try {
    return await run(client, ctx);
  } finally {
    if (!deps.context) ctx.close?.();
  }
}

export async function handleSpecshipConfluencePreview(args: Record<string, unknown>, deps: ConfluenceToolDeps): Promise<ToolResult> {
  const document = typeof args.document === 'string' ? args.document.trim() : '';
  if (!document) return errorResult('Pass `document`: a spec document id or a file under specs/.');
  return withDeps(deps, async (client, context) => {
    const outcome = await publishConfluenceDocument({ projectRoot: deps.projectRoot, document, client, context, dryRun: true, confirm: () => false });
    if (outcome.status !== 'planned') return errorResult(outcome.lines.join('\n'));
    return textResult(
      [...outcome.lines, '', `To publish, show this plan to the user; once they confirm, call specship_confluence_publish with confirm: true and plan_fingerprint: "${outcome.plan!.fingerprint}".`].join('\n'),
    );
  });
}

export async function handleSpecshipConfluencePublish(args: Record<string, unknown>, deps: ConfluenceToolDeps): Promise<ToolResult> {
  const document = typeof args.document === 'string' ? args.document.trim() : '';
  if (!document) return errorResult('Pass `document`: a spec document id or a file under specs/.');
  const fingerprint = typeof args.plan_fingerprint === 'string' ? args.plan_fingerprint.trim() : '';
  if (args.confirm !== true || !fingerprint) {
    return errorResult(
      'Nothing was written. A Confluence publish needs confirm: true and the plan_fingerprint from specship_confluence_preview, ' +
        'after the user has confirmed the previewed plan.',
    );
  }
  return withDeps(deps, async (client, context) => {
    const outcome = await publishConfluenceDocument({
      projectRoot: deps.projectRoot,
      document,
      client,
      context,
      expectedFingerprint: fingerprint,
      confirm: () => true,
    });
    const text = outcome.lines.join('\n');
    return outcome.status === 'published' ? textResult(text) : errorResult(text);
  });
}

