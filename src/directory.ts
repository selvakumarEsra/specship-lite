/**
 * Directory Management
 *
 * Manages the .specship/ directory structure for SpecShip data.
 *
 * Layout: `<projectRoot>/.specship/` holds the SQLite index, lock file,
 * daemon PID, workflow artifacts, logs, and project-level workflow
 * definitions. The directory lives **inside the project** by design so
 * that team-shared assets — notably `.specship/workflows/*.yaml` — are
 * checked in alongside the code they govern. Per-machine files (the DB,
 * the lock, the daemon socket, log output) are gitignored by the
 * `.gitignore` written into the folder on init.
 */

import * as fs from 'fs';
import * as path from 'path';

/**
 * SpecShip directory name
 */
export const SPECSHIP_DIR = '.specship';

/**
 * Get the .specship directory path for a project. All callers that
 * compose subdirectories (artifacts, logs, lock files, daemon PID)
 * should funnel through here so the layout has one source of truth.
 */
export function getSpecShipDir(projectRoot: string): string {
  return path.join(projectRoot, SPECSHIP_DIR);
}

/**
 * Check if a project has been initialized with SpecShip.
 * Requires both .specship/ directory AND specship.db to exist.
 */
export function isInitialized(projectRoot: string): boolean {
  const specshipDir = getSpecShipDir(projectRoot);
  if (!fs.existsSync(specshipDir) || !fs.statSync(specshipDir).isDirectory()) {
    return false;
  }
  // Must have specship.db, not just .specship folder
  const dbPath = path.join(specshipDir, 'specship.db');
  return fs.existsSync(dbPath);
}

/**
 * Find the nearest parent directory containing .specship/
 *
 * Walks up from the given path to find a SpecShip-initialized project,
 * similar to how git finds .git/ directories.
 *
 * @param startPath - Directory to start searching from
 * @returns The project root containing .specship/, or null if not found
 */
export function findNearestSpecShipRoot(startPath: string): string | null {
  let current = path.resolve(startPath);
  const root = path.parse(current).root;

  while (current !== root) {
    if (isInitialized(current)) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) break; // Reached filesystem root
    current = parent;
  }

  // Check root as well
  if (isInitialized(current)) {
    return current;
  }

  // REQ-GATE-010: a linked git worktree outside the project (the build's
  // worktrees live under ~/.specship/worktrees/) uses its main checkout's index.
  const main = mainCheckoutOfWorktree(startPath);
  return main && isInitialized(main) ? main : null;
}

/**
 * The main checkout of the linked git worktree containing `startPath`, read
 * from the worktree's `.git` file (`gitdir: <main>/.git/worktrees/<name>`) and
 * its `commondir`. Files only — no git process. Null when not in one.
 */
export function mainCheckoutOfWorktree(startPath: string): string | null {
  let current = path.resolve(startPath);
  for (;;) {
    const dotGit = path.join(current, '.git');
    let st: fs.Stats | null = null;
    try {
      st = fs.statSync(dotGit);
    } catch {
      st = null;
    }
    if (st?.isDirectory()) return null; // a plain checkout, already searched
    if (st?.isFile()) {
      try {
        const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(dotGit, 'utf8'));
        if (!m) return null;
        const gitdir = path.resolve(current, m[1]!.trim());
        const commonFile = path.join(gitdir, 'commondir');
        const common = fs.existsSync(commonFile)
          ? path.resolve(gitdir, fs.readFileSync(commonFile, 'utf8').trim())
          : path.dirname(path.dirname(gitdir));
        if (path.basename(common) !== '.git' || !fs.statSync(common).isDirectory()) return null;
        return path.dirname(common);
      } catch {
        return null;
      }
    }
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

/**
 * Create the .specship directory structure
 * Note: Only throws if specship.db already exists, not just if .specship/ exists.
 */
export function createDirectory(projectRoot: string): void {
  const specshipDir = getSpecShipDir(projectRoot);
  const dbPath = path.join(specshipDir, 'specship.db');

  // Only throw if SpecShip is actually initialized (db exists)
  // .specship/ folder alone is fine
  if (fs.existsSync(dbPath)) {
    throw new Error(`SpecShip already initialized in ${projectRoot}`);
  }

  // Create main directory (if it doesn't exist)
  fs.mkdirSync(specshipDir, { recursive: true });

  // Create .gitignore inside .specship (if it doesn't exist)
  const gitignorePath = path.join(specshipDir, '.gitignore');
  if (!fs.existsSync(gitignorePath)) {
    const gitignoreContent = `# SpecShip data files — local to each machine, not for committing.
# Ignore everything in .specship/ except this file itself, so transient
# files (the database, daemon.pid, sockets, logs) never show up in git.
# Team-shared content (workflows/*.yaml) should be explicitly !-allowed
# below if you want it tracked.
*
!.gitignore
!workflows/
!workflows/**
`;

    fs.writeFileSync(gitignorePath, gitignoreContent, 'utf-8');
  }
}

/**
 * Remove the .specship directory
 */
export function removeDirectory(projectRoot: string): void {
  const specshipDir = getSpecShipDir(projectRoot);

  if (!fs.existsSync(specshipDir)) {
    return;
  }

  // Verify .specship is a real directory, not a symlink pointing elsewhere
  const lstat = fs.lstatSync(specshipDir);
  if (lstat.isSymbolicLink()) {
    // Only remove the symlink itself, never follow it for recursive delete
    fs.unlinkSync(specshipDir);
    return;
  }

  if (!lstat.isDirectory()) {
    // Not a directory - remove the single file
    fs.unlinkSync(specshipDir);
    return;
  }

  // Recursively remove directory
  fs.rmSync(specshipDir, { recursive: true, force: true });
}

/**
 * Check if the .specship directory has valid structure
 */
export function validateDirectory(projectRoot: string): {
  valid: boolean;
  errors: string[];
} {
  const errors: string[] = [];
  const specshipDir = getSpecShipDir(projectRoot);

  if (!fs.existsSync(specshipDir)) {
    errors.push('SpecShip directory does not exist');
    return { valid: false, errors };
  }

  if (!fs.statSync(specshipDir).isDirectory()) {
    errors.push('.specship exists but is not a directory');
    return { valid: false, errors };
  }

  // Auto-repair missing .gitignore (non-critical file)
  const gitignorePath = path.join(specshipDir, '.gitignore');
  if (!fs.existsSync(gitignorePath)) {
    try {
      const gitignoreContent = `# SpecShip data files — local to each machine, not for committing.\n# Ignore everything in .specship/ except this file itself, so transient\n# files (the database, daemon.pid, sockets, logs) never show up in git.\n*\n!.gitignore\n`;
      fs.writeFileSync(gitignorePath, gitignoreContent, 'utf-8');
    } catch {
      // Non-fatal: warn but don't block
      errors.push('.gitignore missing in .specship directory and could not be created');
    }
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}
