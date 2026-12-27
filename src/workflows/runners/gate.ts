/**
 * GateNode runner (GATE-DOC, REQ-GATE-001): run the check; on failure send
 * the fix prompt with the failing output and re-run, up to `max_attempts`
 * fix rounds. The command's last run is authoritative — the agent's word is
 * never taken for a pass.
 */

import { BashNode, DagNode, GateNode, PromptNode } from '../schemas/workflow';
import { BashRunner, tailForError } from './bash';
import { PromptRunner } from './prompt';
import { NodeRunner, NodeRunResult, RunnerContext } from './types';

export const DEFAULT_GATE_FIX_ATTEMPTS = 2;
/** How much failing output the fix prompt carries. */
const FIX_OUTPUT_CHARS = 6000;

export class GateRunner implements NodeRunner {
  readonly kind = 'gate' as const;
  private readonly bash: NodeRunner;
  private readonly prompt: NodeRunner;

  constructor(deps: { bash?: NodeRunner; prompt?: NodeRunner } = {}) {
    this.bash = deps.bash ?? new BashRunner();
    this.prompt = deps.prompt ?? new PromptRunner();
  }

  async run(rawNode: DagNode, ctx: RunnerContext): Promise<NodeRunResult> {
    if (rawNode.kind !== 'gate') {
      return { status: 'failed', error: `GateRunner received ${rawNode.kind} node` };
    }
    const node = rawNode as GateNode;
    const maxFixes = node.max_attempts ?? DEFAULT_GATE_FIX_ATTEMPTS;
    const check: BashNode = {
      id: node.id,
      kind: 'bash',
      bash: node.run,
      ...(node.timeout ? { timeout: node.timeout } : {}),
      ...(node.env ? { env: node.env } : {}),
    };
    const transcript: string[] = [];
    let attempts = 0;
    let fixes = 0;
    for (;;) {
      attempts++;
      const res = await this.bash.run(check, ctx);
      if (res.status === 'completed') {
        const text = `${res.output.text}${res.output.text.endsWith('\n') || !res.output.text ? '' : '\n'}GATE_RESULT=pass attempts=${attempts}\n`;
        return { status: 'completed', output: { text } };
      }
      if (res.status !== 'failed') return res;
      const failure = res.output?.text ?? res.error;
      transcript.push(`--- attempt ${attempts} failed ---\n${tailForError(failure, FIX_OUTPUT_CHARS)}`);
      ctx.emitEvent?.('agent_message', { gate: node.id, attempt: attempts, result: 'fail' });
      if (!node.fix || fixes >= maxFixes) {
        const text = `${transcript.join('\n')}\nGATE_RESULT=fail attempts=${attempts}\n`;
        return { status: 'failed', error: `gate ${node.id} failed after ${attempts} run(s): ${tailForError(res.error, 1000)}`, output: { text } };
      }
      fixes++;
      const fixNode: PromptNode = {
        id: `${node.id}__fix${fixes}`,
        kind: 'prompt',
        prompt: node.fix.split('$GATE_OUTPUT').join(tailForError(failure, FIX_OUTPUT_CHARS)),
        ...(node.fix_tools ? { allowed_tools: node.fix_tools } : {}),
        ...(node.model ? { model: node.model } : {}),
      };
      const fixRes = await this.prompt.run(fixNode, ctx);
      if (fixRes.status !== 'completed') {
        const why = fixRes.status === 'failed' ? fixRes.error : fixRes.status;
        const text = `${transcript.join('\n')}\nGATE_RESULT=fail attempts=${attempts}\n`;
        return { status: 'failed', error: `gate ${node.id}: the fix prompt did not complete (${why})`, output: { text } };
      }
    }
  }
}
