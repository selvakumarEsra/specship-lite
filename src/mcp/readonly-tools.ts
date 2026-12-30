/**
 * SpecShip's read-only MCP tools — the ones that never change the graph or any
 * file. Shared by the `--trust` policy (REQ-GEMINI-009) and the agy driver's
 * per-step allow rule (REQ-AGY-002.A4). Bare server tool names.
 */
/** The god git tools that only read (GIT-DOC, REQ-GIT-010.A3). */
export const GodGitReadTools: readonly string[] = Object.freeze([
  'specship_god_git_repos',
  'specship_god_git_status',
  'specship_god_git_diff',
  'specship_god_git_log',
  'specship_god_git_show',
  'specship_god_git_blame',
  'specship_god_git_raw',
]);

/**
 * The god git tools that write. Not read-only, but both trust policies allow
 * them (REQ-GIT-010) because each enforces its own gate (REQ-GIT-004..008).
 */
export const GodGitWriteTools: readonly string[] = Object.freeze([
  'specship_god_git_add',
  'specship_god_git_commit',
  'specship_god_git_smart_commit',
  'specship_god_git_push',
  // REQ-SHELL-004..007
  'specship_god_git_branch',
  'specship_god_git_sync',
  'specship_god_git_stash',
  'specship_god_git_unstage',
]);

/** The god build tools that only read (BUILD-DOC, REQ-BUILD-015.A2). */
export const GodBuildReadTools: readonly string[] = Object.freeze([
  'specship_god_npm_scripts',
  'specship_god_npm_view',
  'specship_god_npm_config_get',
  'specship_god_npm_explain',
  'specship_god_npm_ls',
  'specship_god_npm_outdated',
  'specship_god_npm_audit',
  'specship_god_toolchain', // REQ-SHELL-011
]);

/**
 * The god build tools that run project code. Not read-only, but both trust
 * policies allow them (REQ-BUILD-015): decided 2026-12-28, see BUILD-DOC.
 */
export const GodBuildRunTools: readonly string[] = Object.freeze([
  'specship_god_node_run',
  'specship_god_npx_run',
  'specship_god_npm_run',
  'specship_god_npm_test',
  'specship_god_mvn_run',
  'specship_god_gradle_run', // REQ-SHELL-009
  'specship_god_mvn_test', // REQ-BUILD-017
  'specship_god_gradle_test', // REQ-BUILD-018
  'specship_god_npm_install', // REQ-SHELL-010
]);

/** The god service tools that only read (SVC-DOC, REQ-SVC-019.A2). */
export const GodServiceReadTools: readonly string[] = Object.freeze([
  'specship_god_service_detect',
  'specship_god_service_status',
  'specship_god_service_logs',
  'specship_god_docker_status',
  'specship_god_docker_logs',
  'specship_god_bundle_size',
  'specship_god_port_info', // REQ-SHELL-011
]);

/**
 * The god service tools that start, stop, call or write. Not read-only, but
 * both trust policies allow them (REQ-SVC-019): decided 2026-12-28, see SVC-DOC.
 */
export const GodServiceRunTools: readonly string[] = Object.freeze([
  'specship_god_service_start',
  'specship_god_service_stop',
  'specship_god_service_restart',
  'specship_god_http_request',
  'specship_god_proxy_check',
  'specship_god_docker_compose',
  'specship_god_visual_diff',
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
  ...GodGitReadTools,
  ...GodBuildReadTools,
  ...GodServiceReadTools,
]);

/**
 * The tool that runs commands the developer declared (CMD-DOC, REQ-CMD-007).
 * Not read-only; both trust policies allow it because only the developer can
 * declare a command (specship.config.json is a guard file, and `specship
 * tools add` is refused in an agent's shell).
 */
export const GodCommandTools: readonly string[] = Object.freeze(['specship_god_cmd_run']);
