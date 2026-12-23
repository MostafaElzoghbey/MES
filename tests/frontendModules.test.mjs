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

function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:\\])\/\/.*$/gm, "$1");
}

function parseStaticImports(src) {
  const cleaned = stripComments(src);
  const imports = [];

  // 1. Imports with a `from "..."` clause: default, named, namespace, or combinations.
  const fromImportRe = /\bimport\s+([\s\S]*?)\s+from\s*["']([^"']+)["']/g;
  for (const m of cleaned.matchAll(fromImportRe)) {
    const clause = m[1].trim();
    const specifier = m[2];
    const requestedExports = [];

    if (clause.startsWith("type ")) continue;

    // Named imports `{ a, b as c }`
    const namedMatch = clause.match(/\{([\s\S]*?)\}/);
    if (namedMatch) {
      for (const spec of namedMatch[1].split(",")) {
        const importedName = spec.trim().split(/\s+as\s+/)[0]?.trim();
        if (importedName) requestedExports.push(importedName);
      }
    }

    // Default import (`foo` before `{`, `*`, or end of clause)
    const withoutBraces = clause.replace(/\{[\s\S]*?\}/, "").trim();
    if (withoutBraces && !withoutBraces.startsWith("*")) {
      const defaultIdent = withoutBraces.split(",")[0]?.trim();
      if (/^[A-Za-z0-9_$]+$/.test(defaultIdent)) {
        requestedExports.push("default");
      }
    }

    imports.push({ specifier, requestedExports });
  }

  // 2. Side-effect imports: `import "./module.js"`
  const sideEffectRe = /(?:^|[;\n])\s*import\s*["']([^"']+)["']/g;
  for (const m of cleaned.matchAll(sideEffectRe)) {
    imports.push({ specifier: m[1], requestedExports: [] });
  }

  return imports;
}

test("all static ES module imports across frontend/js and index.html importmap resolve to valid exports", () => {
  const jsFiles = listJsFiles(FRONTEND_JS);
  const exportCache = new Map();
  const problems = [];

  for (const filePath of jsFiles) {
    const src = fs.readFileSync(filePath, "utf8");
    for (const { specifier, requestedExports } of parseStaticImports(src)) {
      if (!specifier.startsWith(".")) continue;
      const targetPath = path.resolve(path.dirname(filePath), specifier);
      if (!fs.existsSync(targetPath)) {
        problems.push(`Missing file: ${path.relative(ROOT, filePath)} imports "${specifier}"`);
        continue;
      }
      if (requestedExports.length === 0) continue;
      const targetExports = parseModuleExports(targetPath, exportCache);
      for (const importedName of requestedExports) {
        if (!targetExports.has(importedName)) {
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
