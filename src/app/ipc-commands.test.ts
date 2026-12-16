import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Every command the frontend invokes has to be registered in Rust. A command
 * that is missing only fails at run time, when the first invoke reaches it:
 * tsc, clippy and cargo test all stay green. This is the check that catches
 * it at build time.
 */
const ROOT = join(__dirname, "..", "..");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === "ui" || name === "ai-elements") continue;
      walk(full, out);
    } else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name))
      out.push(full);
  }
  return out;
}

const INVOKED = /\binvoke(?:<[^>]*>)?\(\s*["']([a-z_0-9]+)["']/g;

describe("Tauri commands", () => {
  it("every command the frontend invokes is registered in lib.rs", () => {
    const lib = readFileSync(join(ROOT, "src-tauri", "src", "lib.rs"), "utf8");
    const block = lib.slice(
      lib.indexOf("tauri::generate_handler![") +
        "tauri::generate_handler![".length,
    );
    const registered = new Set(
      block
        .slice(0, block.indexOf("]"))
        .split(",")
        .map((entry) => entry.trim().split("::").pop() ?? "")
        .filter((name) => /^[a-z_0-9]+$/.test(name)),
    );
    expect(registered.size).toBeGreaterThan(50);
    const used = new Set<string>();
    for (const file of walk(join(ROOT, "src"))) {
      for (const m of readFileSync(file, "utf8").matchAll(INVOKED))
        used.add(m[1]);
    }
    expect(used.size).toBeGreaterThan(50);
    const missing = [...used].filter((name) => !registered.has(name)).sort();
    expect(missing).toEqual([]);
  });
});
