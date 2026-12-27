/**
 * Resolving a test report's case to the test FILE a `tests` link points at
 * (STACK-RUN-DOC). JUnit XML from Surefire names a class, and `go test -json`
 * names a package — neither names a file, so the project's test sources are
 * indexed once per ingest and the name is resolved against them.
 */
import * as fs from 'fs';
import * as path from 'path';

const SKIP_DIRS = new Set([
  'node_modules', '.git', '.specship', 'dist', 'build', 'target', 'out',
  '.venv', 'venv', '__pycache__', '.gradle', '.idea', 'vendor', '.tox',
]);
const MAX_FILES = 200_000;

/** Lazily-built list of project-relative POSIX file paths. */
export class ProjectFiles {
  private files: string[] | null = null;

  constructor(private readonly root: string) {}

  list(): string[] {
    if (this.files) return this.files;
    const out: string[] = [];
    const walk = (dir: string): void => {
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        if (out.length >= MAX_FILES) return;
        if (e.isDirectory()) {
          if (!SKIP_DIRS.has(e.name) && !e.name.startsWith('.')) walk(path.join(dir, e.name));
        } else if (e.isFile()) {
          out.push(path.relative(this.root, path.join(dir, e.name)).replace(/\\/g, '/'));
        }
      }
    };
    walk(this.root);
    this.files = out.sort();
    return this.files;
  }

  read(rel: string): string {
    try {
      return fs.readFileSync(path.join(this.root, rel), 'utf-8');
    } catch {
      return '';
    }
  }

  /**
   * The test source for a JUnit `classname`. Java/Kotlin: `com.acme.BillingTest`
   * (or a nested `com.acme.BillingTest$Charges`) → `…/com/acme/BillingTest.java`.
   * pytest: `tests.test_billing` or `tests.test_billing.TestCharge` →
   * `tests/test_billing.py`. Null when nothing in the project matches.
   */
  fileForClassname(classname: string): string | null {
    const outer = classname.split('$')[0]!;
    const parts = outer.split('.').filter(Boolean);
    if (parts.length === 0) return null;
    const files = this.list();
    const endsWith = (suffix: string): string | null => {
      const hits = files.filter((f) => f === suffix || f.endsWith(`/${suffix}`));
      // Prefer the shortest path — the most direct match.
      return hits.sort((a, b) => a.length - b.length)[0] ?? null;
    };
    const joined = parts.join('/');
    for (const ext of ['java', 'kt', 'groovy', 'scala', 'py']) {
      const hit = endsWith(`${joined}.${ext}`);
      if (hit) return hit;
    }
    // pytest class inside a module: drop the class segment.
    if (parts.length > 1) {
      const hit = endsWith(`${parts.slice(0, -1).join('/')}.py`);
      if (hit) return hit;
    }
    return null;
  }

  /** The Go module path from the root `go.mod`, if any. */
  private goModule(): string | null {
    const mod = this.read('go.mod');
    const m = /^module\s+(\S+)/m.exec(mod);
    return m ? m[1]! : null;
  }

  /**
   * The `_test.go` file in `pkg` (an import path) that declares `testName`
   * (a top-level test, without any `/subtest` suffix). Null when not found.
   */
  fileForGoTest(pkg: string, testName: string): string | null {
    const files = this.list().filter((f) => f.endsWith('_test.go'));
    const mod = this.goModule();
    let dirs: string[];
    if (mod && (pkg === mod || pkg.startsWith(`${mod}/`))) {
      dirs = [pkg === mod ? '' : pkg.slice(mod.length + 1)];
    } else {
      // No go.mod match: any directory that is a suffix of the import path.
      const all = [...new Set(files.map((f) => path.posix.dirname(f)).map((d) => (d === '.' ? '' : d)))];
      dirs = all.filter((d) => d === '' || pkg === d || pkg.endsWith(`/${d}`)).sort((a, b) => b.length - a.length);
    }
    const decl = new RegExp(`^func\\s+${testName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\(`, 'm');
    for (const dir of dirs) {
      for (const f of files) {
        const fdir = path.posix.dirname(f) === '.' ? '' : path.posix.dirname(f);
        if (fdir !== dir) continue;
        if (decl.test(this.read(f))) return f;
      }
    }
    return null;
  }
}
