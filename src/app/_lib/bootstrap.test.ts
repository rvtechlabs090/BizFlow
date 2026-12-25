import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "..");
function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = path.join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx)$/.test(n) && !/\.test\.tsx?$/.test(n) ? [p] : [];
  });
}

describe("bootstrap wiring", () => {
  it("every app file that loads a request context imports bootstrap (module enrichers registered)", () => {
    const offenders = walk(root).filter((f) => {
      const src = readFileSync(f, "utf8");
      if (!/\bloadRequestContext\(/.test(src)) return false;
      return !/import\s+["'](\.\/|(\.\.\/)+|@\/app\/)(_lib\/)?bootstrap["']/.test(src);
    });
    expect(offenders.map((f) => path.relative(root, f))).toEqual([]);
  });

  it("the event processors (script and internal route) register event handlers; bootstrap does too", () => {
    const repo = path.resolve(root, "..", "..");
    const files = [
      path.join(repo, "scripts", "process-events.ts"),
      path.join(root, "api", "internal", "events", "route.ts"),
    ];
    for (const f of files) {
      const src = readFileSync(f, "utf8");
      expect(src, f).toMatch(/eventBootstrap/);
      expect(src, f).toMatch(/registerEventHandlers\(\)/);
    }
    expect(readFileSync(path.join(root, "_lib", "bootstrap.ts"), "utf8")).toMatch(/registerEventHandlers\(\)/);
  });
});
