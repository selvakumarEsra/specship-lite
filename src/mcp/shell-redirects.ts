/**
 * Shell commands SpecShip's tools cover, and the tool to call instead
 * (SHELL-DOC, REQ-SHELL-001). One table drives the Gemini policy rules that
 * deny those commands with a message naming the tool (REQ-SHELL-002) and the
 * section of the MCP server's instructions listing them (REQ-SHELL-003).
 *
 * Gemini CLI (checked against 0.74.1, policy/utils.js) matches a rule against
 * `"command":"<the command>` from its start. A `commandPrefix` must be
 * followed by whitespace or a quote. A `commandRegex` is compiled by re2js and
 * REFUSED when a group holding a quantifier is followed by a quantified group
 * (its nested-quantifier check), so the patterns below quantify only character
 * classes and never use `(?:`. A pattern ending in `"` matches the whole
 * command. A command is listed only when the tools cover every form an entry
 * matches, or the form is one SpecShip refuses by design (publishing,
 * pushing, discarding work).
 */

export interface ShellRedirect {
  /** Stable id, used in tests and the rendered comment. */
  id: string;
  /** Commands as typed, matched as prefixes. */
  prefixes?: string[];
  /** re2 patterns matched from the start of the command. */
  regexes?: string[];
  /** The tool that replaces the command. */
  tool: string;
  /** What to call, with example arguments; also the deny message. */
  hint: string;
  /** Shown in the instructions' table. */
  shows: string;
}

const NAME = '[A-Za-z0-9._/-]+';

export const SHELL_REDIRECTS: readonly ShellRedirect[] = Object.freeze([
  // ------------------------------------------------------------ looking at files (REQ-TOOLFIT-005)
  { id: 'files-list', prefixes: ['ls', 'dir', 'tree', 'find', 'Get-ChildItem', 'gci'], tool: 'specship_files', shows: '',
    hint: 'Call specship_files {path?, pattern?} to list the project\'s files.' },
  { id: 'files-read', prefixes: ['cat', 'type', 'head', 'tail', 'more', 'less', 'Get-Content', 'gc'], tool: 'specship_read', shows: 'cat, type, head, tail',
    hint: 'Call specship_read {files: [{path: "src/a.ts"}]} with every file you need, whole, in one call; to write a file use specship_edit.' },
  { id: 'files-search', prefixes: ['grep', 'rg', 'findstr', 'Select-String', 'sls'], tool: 'specship_god_git_raw', shows: '',
    hint: 'Call specship_god_git_raw {args: ["grep", "-n", "the text"]} to search file contents, or specship_explore {query} to find code by name or meaning.' },
  // ------------------------------------------------------------ git
  { id: 'git-status', prefixes: ['git status'], tool: 'specship_god_git_status', shows: 'git status',
    hint: 'Call specship_god_git_status {repoPath?}; for several repositories, specship_god_git_repos.' },
  { id: 'git-diff', prefixes: ['git diff'], tool: 'specship_god_git_diff', shows: 'git diff',
    hint: 'Call specship_god_git_diff {staged?, stat?, revisionRange?, filePath?, repoPath?}.' },
  { id: 'git-log', prefixes: ['git log'], tool: 'specship_god_git_log', shows: 'git log',
    hint: 'Call specship_god_git_log {maxCount?, oneline?, revisionRange?, repoPath?}.' },
  { id: 'git-show', prefixes: ['git show'], tool: 'specship_god_git_show', shows: 'git show',
    hint: 'Call specship_god_git_show {revision?, stat?, repoPath?}.' },
  { id: 'git-blame', prefixes: ['git blame'], tool: 'specship_god_git_blame', shows: 'git blame',
    hint: 'Call specship_god_git_blame {filePath, startLine?, endLine?, repoPath?}.' },
  { id: 'git-add', prefixes: ['git add'], tool: 'specship_god_git_add', shows: 'git add',
    hint: 'Call specship_god_git_add {files: ["."], repoPath?}.' },
  { id: 'git-commit', prefixes: ['git commit'], tool: 'specship_god_git_commit', shows: 'git commit',
    hint: 'Call specship_god_git_commit {message} for what is staged, or specship_god_git_smart_commit {message, files?, repoPaths?, allRepos?} to stage and commit; amending is left to the developer.' },
  { id: 'git-branch', regexes: [`git branch( (-a|-r|-v|-vv|-l|--list|--all|--show-current))?"`, `git branch ${NAME}"`],
    tool: 'specship_god_git_branch', shows: 'git branch, git switch, git checkout -b',
    hint: 'Call specship_god_git_branch {action: "list" | "create" | "switch", name?, from?, repoPath?}; deleting branches is left to the developer.' },
  { id: 'git-switch', regexes: [`git switch( -c| --create)? ${NAME}"`, `git checkout -b ${NAME}"`, `git checkout -b ${NAME} ${NAME}"`],
    tool: 'specship_god_git_branch', shows: '',
    hint: 'Call specship_god_git_branch {action: "switch", name} or {action: "create", name, from?}.' },
  { id: 'git-fetch', prefixes: ['git fetch'], tool: 'specship_god_git_sync', shows: 'git fetch, git pull',
    hint: 'Call specship_god_git_sync {action: "fetch", remote?, repoPath?, allRepos?}.' },
  { id: 'git-pull', prefixes: ['git pull'], tool: 'specship_god_git_sync', shows: '',
    hint: 'Call specship_god_git_sync {action: "pull", repoPath?, allRepos?} (fast-forward only; a diverged branch is left to the developer).' },
  { id: 'git-stash',
    prefixes: ['git stash push', 'git stash save', 'git stash list', 'git stash show', 'git stash pop', 'git stash apply'],
    regexes: ['git stash( -u| --include-untracked)?"', 'git stash( -u| --include-untracked)? (-m|--message) '],
    tool: 'specship_god_git_stash', shows: 'git stash',
    hint: 'Call specship_god_git_stash {action: "push" | "list" | "show" | "pop" | "apply", message?, includeUntracked?, index?}; dropping stashes is left to the developer.' },
  { id: 'git-unstage', prefixes: ['git restore --staged', 'git reset HEAD --', 'git reset --'], regexes: ['git reset( HEAD)?"'],
    tool: 'specship_god_git_unstage', shows: 'git restore --staged, git reset HEAD',
    hint: 'Call specship_god_git_unstage {files?, repoPath?}.' },
  { id: 'git-read',
    prefixes: [
      'git rev-parse', 'git ls-files', 'git merge-base', 'git describe', 'git shortlog', 'git cat-file', 'git grep',
      'git reflog show', 'git remote -v', 'git remote show', 'git remote get-url', 'git tag -l', 'git tag --list',
      'git tag --contains', 'git tag --points-at', 'git worktree list',
    ],
    regexes: ['git (reflog|remote|tag)"', 'git reflog -[0-9a-z-]+"'],
    tool: 'specship_god_git_raw', shows: 'git rev-parse, ls-files, grep, reflog, remote -v, tag -l, worktree list, …',
    hint: 'Call specship_god_git_raw {args: ["rev-parse", "HEAD"], repoPath?} — read-only git commands as an argument list.' },
  // ------------------------------------------------------------ builds
  // REQ-BUILD-017/018: a test run names the test tool, ahead of the general build entries.
  { id: 'maven-test', regexes: ['(\\./|\\.\\\\\\\\)?mvnw?(\\.cmd)? [^"]*test[ "]'],
    tool: 'specship_god_mvn_test', shows: 'mvn test, ./mvnw test',
    hint: 'Call specship_god_mvn_test {test?: "CalcTest" (what -Dtest= held), module?: "payments" (what -pl held), args?, projectPath?}; it returns the counts and each failure.' },
  { id: 'gradle-test', regexes: ['(\\./|\\.\\\\\\\\)?gradlew?(\\.bat)? [^"]*test[ "]'],
    tool: 'specship_god_gradle_test', shows: 'gradle test, ./gradlew test',
    hint: 'Call specship_god_gradle_test {test?: "com.acme.CalcTest" (what --tests held), module?: "app" (for :app:test), args?, projectPath?}; it returns the counts and each failure.' },
  { id: 'maven', prefixes: ['mvn', 'mvnw', 'mvnw.cmd', './mvnw', './mvnw.cmd', '.\\mvnw', '.\\mvnw.cmd'],
    tool: 'specship_god_mvn_run', shows: 'mvn, mvnw',
    hint: 'Call specship_god_mvn_run {goals: ["clean", "install"], projectPath?}; to run the app use specship_god_service_start; publishing is left to the developer.' },
  { id: 'gradle', prefixes: ['gradle', 'gradlew', 'gradlew.bat', './gradlew', '.\\gradlew', '.\\gradlew.bat'],
    tool: 'specship_god_gradle_run', shows: 'gradle, gradlew',
    hint: 'Call specship_god_gradle_run {tasks: ["build"], projectPath?}; to run the app use specship_god_service_start.' },
  { id: 'npm-run', prefixes: ['npm run', 'npm run-script'], tool: 'specship_god_npm_run', shows: 'npm run',
    hint: 'Call specship_god_npm_run {script, args?, projectPath?}; dev servers start with specship_god_service_start.' },
  { id: 'npm-start', prefixes: ['npm start'], tool: 'specship_god_service_start', shows: 'npm start',
    hint: 'Call specship_god_service_start {id?, projectPath?} — it waits until the app is ready (ids from specship_god_service_detect).' },
  { id: 'npm-test', prefixes: ['npm test', 'npm t'], tool: 'specship_god_npm_test', shows: 'npm test',
    hint: 'Call specship_god_npm_test {testPattern?, args?, projectPath?}.' },
  { id: 'npm-install', prefixes: ['npm ci'], regexes: ['npm (install|i)( --(no-audit|no-fund|legacy-peer-deps|ignore-scripts|prefer-offline))?"'],
    tool: 'specship_god_npm_install', shows: 'npm ci, npm install',
    hint: 'Call specship_god_npm_install {mode?: "ci" | "install", args?, projectPath?}; adding a package is left to the developer.' },
  { id: 'npm-read',
    prefixes: ['npm ls', 'npm list', 'npm outdated', 'npm explain', 'npm why', 'npm view', 'npm info', 'npm show', 'npm config get'],
    regexes: ['npm audit"', 'npm audit --json"', 'npm audit --audit-level=[a-z]+"'],
    tool: 'specship_god_npm_ls', shows: 'npm ls, outdated, audit, explain, view, config get',
    hint: 'Call the matching tool: specship_god_npm_ls, specship_god_npm_outdated, specship_god_npm_audit, specship_god_npm_explain, specship_god_npm_view or specship_god_npm_config_get.' },
  { id: 'npx', prefixes: ['npx'], tool: 'specship_god_npx_run', shows: 'npx',
    hint: 'Call specship_god_npx_run {args: ["tsc", "--noEmit"], projectPath?} for a binary in node_modules/.bin; dev servers start with specship_god_service_start.' },
  { id: 'node-file', regexes: [`node ${NAME}[.](js|mjs|cjs)`], tool: 'specship_god_node_run', shows: 'node <file>',
    hint: 'Call specship_god_node_run {args: ["scripts/build.mjs"], projectPath?}.' },
  // ------------------------------------------------------------ machine
  { id: 'versions',
    regexes: [
      '(java|javac) (-version|--version)"',
      '(node|npm|npx|git|python|python3|go|dotnet|docker|gradle|mvn) (-v|-V|--version|version|-version)"',
      'echo [$%](JAVA_HOME|MAVEN_HOME|M2_HOME|GRADLE_HOME|PATH)',
      '[$]env:(JAVA_HOME|MAVEN_HOME|M2_HOME|GRADLE_HOME|PATH)',
    ],
    prefixes: ['which', 'where', 'where.exe', 'Get-Command', 'gcm'],
    tool: 'specship_god_toolchain', shows: 'java -version, mvn -v, node -v, where/which, echo $JAVA_HOME',
    hint: 'Call specship_god_toolchain {tools?: ["java", "mvn"], projectPath?} — versions, paths, JAVA_HOME and PATH in one call.' },
  { id: 'ports', prefixes: ['netstat', 'lsof -i', 'Get-NetTCPConnection'], tool: 'specship_god_port_info', shows: 'netstat, lsof -i',
    hint: 'Call specship_god_port_info {port} — whether it is in use and by which process.' },
  // ------------------------------------------------------------ services
  { id: 'http-local', regexes: ['(curl|Invoke-WebRequest|Invoke-RestMethod|iwr|irm) [^"]*(localhost|127[.]0[.]0[.]1)'],
    tool: 'specship_god_http_request', shows: 'curl / Invoke-WebRequest to localhost',
    hint: 'Call specship_god_http_request {url, method?, headers?, body?}.' },
  { id: 'run-app', prefixes: ['java -jar', 'uvicorn', 'flask run'], regexes: ['python3? manage[.]py runserver'],
    tool: 'specship_god_service_start', shows: 'java -jar, uvicorn, flask run, manage.py runserver',
    hint: 'Call specship_god_service_start {id} (ids from specship_god_service_detect), or {id, command: [...], port} for your own command.' },
  { id: 'docker-ps', prefixes: ['docker ps'], tool: 'specship_god_docker_status', shows: 'docker ps, docker logs, docker compose',
    hint: 'Call specship_god_docker_status {all?}.' },
  { id: 'docker-logs', prefixes: ['docker logs'], tool: 'specship_god_docker_logs', shows: '',
    hint: 'Call specship_god_docker_logs {container, tail?}.' },
  { id: 'docker-compose',
    prefixes: ['docker compose up', 'docker compose down', 'docker compose restart', 'docker compose ps', 'docker-compose up', 'docker-compose down', 'docker-compose restart', 'docker-compose ps'],
    tool: 'specship_god_docker_compose', shows: '',
    hint: 'Call specship_god_docker_compose {action: "up" | "down" | "restart" | "status", file?, projectPath?}.' },
] as ShellRedirect[]);

/** The message a denied `git push` returns (guard G9). */
export const PUSH_DENY_MESSAGE =
  'Pushing is done by the developer in their own terminal or by the ship stage after approval, never by the agent (SpecShip guard G9). Tell the developer the branch is ready to push.';

const tomlLiteral = (s: string): string => {
  if (s.includes("'") || /[\n\r]/.test(s)) return JSON.stringify(s);
  return `'${s}'`;
};
const tomlString = (s: string): string => JSON.stringify(s);

/** The deny message for one entry. */
export const denyMessageFor = (r: ShellRedirect): string =>
  `SpecShip has a tool for this, so the shell is not used for it. ${r.hint} Do not retry this command in the shell; if the tool cannot do what is needed, ask the developer to run it.`;

/**
 * The `run_shell_command` deny rules for the table, and for `git push`, as
 * TOML (REQ-SHELL-002). One rule per pattern kind: Gemini refuses a rule with
 * both `commandPrefix` and `commandRegex`.
 */
export function renderShellRedirectRules(priority: number): string[] {
  const out: string[] = [];
  const rule = (comment: string, field: string, message: string, p = priority): void => {
    out.push(
      `# ${comment}`,
      '[[rule]]',
      'toolName = "run_shell_command"',
      field,
      'decision = "deny"',
      `priority = ${p}`,
      `denyMessage = ${tomlString(message)}`,
      `deny_message = ${tomlString(message)}`,
      '',
    );
  };
  // Above any other deny rule for `git push`, so its message is the one returned.
  rule('G9: pushing is the developer\'s or the ship stage\'s.', 'commandPrefix = "git push"', PUSH_DENY_MESSAGE, Math.min(priority + 20, 999));
  for (const r of SHELL_REDIRECTS) {
    const msg = denyMessageFor(r);
    // Version questions outrank the Maven and Gradle prefixes, so `mvn -v` names the toolchain tool.
    // Test runs outrank the general Maven and Gradle prefixes, so `mvn test` names the test tool.
    const p = r.id === 'versions' ? Math.min(priority + 10, 999) : r.id === 'maven-test' || r.id === 'gradle-test' ? Math.min(priority + 5, 999) : priority;
    if (r.prefixes?.length) rule(`${r.id} → ${r.tool}`, `commandPrefix = [${r.prefixes.map(tomlString).join(', ')}]`, msg, p);
    for (const re of r.regexes ?? []) rule(`${r.id} → ${r.tool}`, `commandRegex = ${tomlLiteral(re)}`, msg, p);
  }
  return out;
}

/** The instructions section listing the table (REQ-SHELL-003). */
export function shellInstructionsSection(): string {
  const rows = SHELL_REDIRECTS.filter((r) => r.shows).map((r) => `- ${r.shows} → \`${r.tool}\``);
  return [
    '## Shell commands — use the SpecShip tool instead',
    '',
    'These need no confirmation and work in every repository of the project. Never run the commands below through the shell:',
    '',
    ...rows,
    '- mvn spring-boot:run, gradle bootRun, npm run dev, ng serve → `specship_god_service_start`',
    '- specship sync, lint, ready, work, start, check, workflow run, properties … → `specship_sync`, `specship_lint`, `specship_ready`, `specship_work`, `specship_start`, `specship_check`, `specship_cli_run`; `specship_help` maps every command to its tool',
    '',
    'If a policy denies a shell command, call the tool its message names. If no tool covers what you need, ask the developer to run it in their terminal — never retry the same command, and never push.',
    'If a tool refuses, fix the call and call the tool again.',
  ].join('\n');
}

// ---------------------------------------------------------------- REQ-CMD-001

const escapeForGemini = (t: string): string => t.replace(/[-[\]{}()*+?.,\\^$|#"\t\n\v\f\r ]/g, '\\$&');

/**
 * Whether Gemini CLI's policy engine would match `command` against one
 * redirect pattern: the same construction as its `buildArgsPatterns`
 * (policy/utils.js, 0.74.1), on the serialized `{"command": …}` arguments.
 */
export function geminiRuleMatches(command: string, rule: { prefix?: string; regex?: string }): boolean {
  const args = `\x00"command":${JSON.stringify(command)}}`;
  try {
    if (rule.prefix !== undefined) {
      const enc = JSON.stringify(rule.prefix).slice(0, -1);
      return new RegExp(`\\x00${escapeForGemini(`"command":${enc}`)}(?:[\\s"]|\\\\")`).test(args);
    }
    return new RegExp(`\\x00"command":"(?:${rule.regex ?? '(?!)'})`).test(args);
  } catch {
    return false;
  }
}

/** The redirect entry covering one simple shell command, or null (REQ-SHELL-001). */
export function redirectFor(command: string): ShellRedirect | null {
  const c = command.trim();
  for (const r of SHELL_REDIRECTS) {
    if ((r.prefixes ?? []).some((p) => geminiRuleMatches(c, { prefix: p }))) return r;
    if ((r.regexes ?? []).some((re) => geminiRuleMatches(c, { regex: re }))) return r;
  }
  return null;
}
