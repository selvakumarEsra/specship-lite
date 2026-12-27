/**
 * Transcript adapter registry (REQ-AGENTSWITCH-004) — one adapter per agent,
 * Claude Code first (the default host). Mirrors `src/workflows/agents/index.ts`.
 */
import { claudeTranscriptAdapter } from './claude';
import { geminiTranscriptAdapter } from './gemini';
import type { TranscriptAdapter } from './types';

const ADAPTERS: readonly TranscriptAdapter[] = [claudeTranscriptAdapter, geminiTranscriptAdapter];

/** Every transcript adapter. */
export function transcriptAdapters(): readonly TranscriptAdapter[] {
  return ADAPTERS;
}

export { claudeTranscriptAdapter, decodeProjectSlug, listClaudeTranscriptFiles } from './claude';
export { geminiTranscriptAdapter, normalizeGeminiToolName, parseGeminiSession, geminiProjectHash, GEMINI_TOOL_NAMES } from './gemini';
export { normalizeToolName } from './types';
export type { DiscoveredProject, TranscriptAdapter, JsonlTranscriptAdapter, DocumentTranscriptAdapter, ParsedSession, ParsedPrompt, ParsedToolCall, TranscriptFile, ListContext } from './types';
