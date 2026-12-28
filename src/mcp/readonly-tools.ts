/**
 * SpecShip's read-only MCP tools — the ones that never change the graph or any
 * file. Shared by the `--trust` policy (REQ-GEMINI-009) and the agy driver's
 * per-step allow rule (REQ-AGY-002.A4). Bare server tool names.
 */
/** The yolo git tools that only read (GIT-DOC, REQ-GIT-010.A3). */
export const YoloGitReadTools: readonly string[] = Object.freeze([
  'specship_yolo_git_status',
  'specship_yolo_git_diff',
  'specship_yolo_git_log',
  'specship_yolo_git_show',
  'specship_yolo_git_blame',
  'specship_yolo_git_raw',
]);

/**
 * The yolo git tools that write. Not read-only, but both trust policies allow
 * them (REQ-GIT-010) because each enforces its own gate (REQ-GIT-004..008).
 */
export const YoloGitWriteTools: readonly string[] = Object.freeze([
  'specship_yolo_git_add',
  'specship_yolo_git_commit',
  'specship_yolo_git_smart_commit',
  'specship_yolo_git_push',
]);

/** The yolo build tools that only read (BUILD-DOC, REQ-BUILD-015.A2). */
export const YoloBuildReadTools: readonly string[] = Object.freeze([
  'specship_yolo_npm_scripts',
  'specship_yolo_npm_view',
  'specship_yolo_npm_config_get',
  'specship_yolo_npm_explain',
  'specship_yolo_npm_ls',
  'specship_yolo_npm_outdated',
  'specship_yolo_npm_audit',
]);

/**
 * The yolo build tools that run project code. Not read-only, but both trust
 * policies allow them (REQ-BUILD-015): decided 2026-12-28, see BUILD-DOC.
 */
export const YoloBuildRunTools: readonly string[] = Object.freeze([
  'specship_yolo_node_run',
  'specship_yolo_npx_run',
  'specship_yolo_npm_run',
  'specship_yolo_npm_test',
  'specship_yolo_mvn_run',
]);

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
  ...YoloGitReadTools,
  ...YoloBuildReadTools,
]);
