/**
 * SpecShip's read-only MCP tools — the ones that never change the graph or any
 * file. Shared by the `--trust` policy (REQ-GEMINI-009) and the agy driver's
 * per-step allow rule (REQ-AGY-002.A4). Bare server tool names.
 */
/** The yolo git tools that only read (GIT-DOC, REQ-GIT-010.A3). */
export const YoloGitReadTools: readonly string[] = Object.freeze([
  'specship_yolo_git_repos',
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
  // REQ-SHELL-004..007
  'specship_yolo_git_branch',
  'specship_yolo_git_sync',
  'specship_yolo_git_stash',
  'specship_yolo_git_unstage',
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
  'specship_yolo_toolchain', // REQ-SHELL-011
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
  'specship_yolo_gradle_run', // REQ-SHELL-009
  'specship_yolo_mvn_test', // REQ-BUILD-017
  'specship_yolo_gradle_test', // REQ-BUILD-018
  'specship_yolo_npm_install', // REQ-SHELL-010
]);

/** The yolo service tools that only read (SVC-DOC, REQ-SVC-019.A2). */
export const YoloServiceReadTools: readonly string[] = Object.freeze([
  'specship_yolo_service_detect',
  'specship_yolo_service_status',
  'specship_yolo_service_logs',
  'specship_yolo_docker_status',
  'specship_yolo_docker_logs',
  'specship_yolo_bundle_size',
  'specship_yolo_port_info', // REQ-SHELL-011
]);

/**
 * The yolo service tools that start, stop, call or write. Not read-only, but
 * both trust policies allow them (REQ-SVC-019): decided 2026-12-28, see SVC-DOC.
 */
export const YoloServiceRunTools: readonly string[] = Object.freeze([
  'specship_yolo_service_start',
  'specship_yolo_service_stop',
  'specship_yolo_service_restart',
  'specship_yolo_http_request',
  'specship_yolo_proxy_check',
  'specship_yolo_docker_compose',
  'specship_yolo_visual_diff',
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
  // SpecShip CLI tools that only read (REQ-CLITOOLS-005). specship_work is
  // not here: the policy is per tool and its reset action changes the state.
  'specship_help',
  // BATCH-DOC: reads files inside the project only, credential files refused (G12).
  'specship_read',
  'specship_lint',
  'specship_ready',
  'specship_postcheck',
  'specship_check',
  'specship_coverage',
  ...YoloGitReadTools,
  ...YoloBuildReadTools,
  ...YoloServiceReadTools,
]);

/**
 * The tool that runs commands the developer declared (CMD-DOC, REQ-CMD-007).
 * Not read-only; both trust policies allow it because only the developer can
 * declare a command (specship.config.json is a guard file, and `specship
 * tools add` is refused in an agent's shell).
 */
export const YoloCommandTools: readonly string[] = Object.freeze(['specship_yolo_cmd_run']);
