import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseEnv } from "./env";

const root = process.cwd();

/** Minimal dotenv parser: KEY=value lines, optional surrounding quotes, `#` comment lines. */
function parseDotenv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (!m) continue;
    let v = m[2]!;
    if (/^(".*"|'.*')$/.test(v)) v = v.slice(1, -1);
    out[m[1]!] = v;
  }
  return out;
}

describe(".env.example", () => {
  const raw = parseDotenv(readFileSync(path.join(root, ".env.example"), "utf8"));

  it("validates against the env schema (a fresh clone can boot after `cp .env.example .env`)", () => {
    expect(() => parseEnv(raw)).not.toThrow();
  });

  it("is rejected in production with the placeholder encryption key", () => {
    expect(() => parseEnv({ ...raw, NODE_ENV: "production" })).toThrow(/placeholder key/);
  });
});

describe("documented npm scripts", () => {
  const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as {
    scripts: Record<string, string>;
  };
  const docs = ["README.md", "docs/deployment/local-development.md", "docs/modules/core.md"];

  it.each(docs)("every `npm run <script>` in %s exists in package.json", (file) => {
    const text = readFileSync(path.join(root, file), "utf8");
    const used = [...text.matchAll(/npm run ([a-z0-9:_-]+)/g)].map((m) => m[1]!);
    for (const s of used) expect(pkg.scripts, `${file}: npm run ${s}`).toHaveProperty(s);
  });
});
