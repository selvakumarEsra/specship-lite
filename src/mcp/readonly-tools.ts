/**
 * SpecShip's read-only MCP tools — the ones that never change the graph or any
 * file. Shared by the `--trust` policy (REQ-GEMINI-009) and the agy driver's
 * per-step allow rule (REQ-AGY-002.A4). Bare server tool names.
 */
export const ReadOnlySpecShipTools: readonly string[] = Object.freeze([
  'specship_explore',
  'specship_search',
  'specship_node',
  'specship_callers',
  'specship_callees',
  'specship_impact',
  'specship_files',
  'specship_status',
  'specship_health',
  'specship_spec',
  'specship_drifted',
]);
