import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const FRONTEND_JS = path.join(ROOT, "frontend", "js");

function listJsFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listJsFiles(full));
    } else if (entry.name.endsWith(".js")) {
      out.push(full);
    }
  }
  return out;
}

function parseModuleExports(filePath, cache) {
  if (cache.has(filePath)) return cache.get(filePath);
  const src = fs.readFileSync(filePath, "utf8");
  const exportsSet = new Set();

  for (const m of src.matchAll(/export\s+(?:async\s+)?(?:function|const|let|var|class)\s+([A-Za-z0-9_$]+)/g)) {
    exportsSet.add(m[1]);
  }
  for (const m of src.matchAll(/export\s*\{([^}]+)\}/g)) {
    for (const part of m[1].split(",")) {
      const clean = part.trim().split(/\s+as\s+/).pop()?.trim();
      if (clean) exportsSet.add(clean);
    }
  }
  if (/export\s+default\b/.test(src)) {
    exportsSet.add("default");
  }

  cache.set(filePath, exportsSet);
  return exportsSet;
}

test("all static ES module imports across frontend/js and index.html importmap resolve to valid exports", () => {
  const jsFiles = listJsFiles(FRONTEND_JS);
  const exportCache = new Map();
  const problems = [];

  for (const filePath of jsFiles) {
    const src = fs.readFileSync(filePath, "utf8");
    for (const m of src.matchAll(/import\s*\{([^}]+)\}\s*from\s*["']([^"']+)["']/g)) {
      const specifier = m[2];
      const targetPath = path.resolve(path.dirname(filePath), specifier);
      if (!fs.existsSync(targetPath)) {
        problems.push(`Missing file: ${path.relative(ROOT, filePath)} imports "${specifier}"`);
        continue;
      }
      const targetExports = parseModuleExports(targetPath, exportCache);
      for (const spec of m[1].split(",")) {
        const importedName = spec.trim().split(/\s+as\s+/)[0]?.trim();
        if (importedName && !targetExports.has(importedName)) {
          problems.push(
            `Missing export: "${importedName}" requested by ${path.relative(ROOT, filePath)} from "${specifier}"`
          );
        }
      }
    }
  }

  assert.deepEqual(problems, []);

  const indexHtml = fs.readFileSync(path.join(ROOT, "frontend", "index.html"), "utf8");
  const importMapMatch = indexHtml.match(/<script type="importmap">([\s\S]*?)<\/script>/);
  assert.ok(importMapMatch, "index.html must define importmap");
  const importMap = JSON.parse(importMapMatch[1]);
  for (const targetUrl of Object.values(importMap.imports || {})) {
    const cleanRel = String(targetUrl).split("?")[0];
    const absTarget = path.join(ROOT, "frontend", cleanRel);
    assert.ok(fs.existsSync(absTarget), `Importmap target must exist: ${cleanRel}`);
  }
});

test("every frontend JS file parses as a valid ES module (node --check)", () => {
  const problems = [];
  for (const filePath of listJsFiles(FRONTEND_JS)) {
    const res = spawnSync(process.execPath, ["--check", filePath], { encoding: "utf8" });
    if (res.status !== 0) {
      problems.push(`${path.relative(ROOT, filePath)}: ${(res.stderr || res.stdout || "").trim().split("\n")[0]}`);
    }
  }
  assert.deepEqual(problems, []);
});
