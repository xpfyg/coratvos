#!/usr/bin/env node
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..", "..");
const VITEST_BIN = path.join(REPO_ROOT, "TVWebUI", "node_modules", "vitest", "vitest.mjs");
const VITEST_CFG = path.join(HERE, "vitest.e2e.config.ts");
const PYTHON_BIN = "/opt/homebrew/opt/python@3.13/bin/python3.13";

function parseArgs(argv) {
  const opts = {
    tier: "all",
    features: [],
    live: false,
    json: false,
    list: false
  };
  for (const arg of argv) {
    if (arg.startsWith("--tier=")) {
      opts.tier = arg.slice("--tier=".length).toLowerCase();
    } else if (arg.startsWith("--feature=")) {
      opts.features = arg
        .slice("--feature=".length)
        .split(",")
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean);
    } else if (arg === "--live") {
      opts.live = true;
    } else if (arg === "--json") {
      opts.json = true;
    } else if (arg === "--list") {
      opts.list = true;
    }
  }
  return opts;
}

function getTierDirs(tierArg) {
  if (tierArg === "all") return ["tier1", "tier2", "tier3", "tier4", "tier5"];
  if (["1", "2", "3", "4", "5"].includes(tierArg)) return [`tier${tierArg}`];
  throw new Error(`Invalid --tier value "${tierArg}". Expected 1|2|3|4|5|all.`);
}

function collectTestFiles(tierDirs) {
  const vitestFiles = [];
  const nodeTestFiles = [];
  const pythonFiles = [];

  for (const tDir of tierDirs) {
    const absDir = path.join(HERE, tDir);
    if (!fs.existsSync(absDir)) continue;
    const entries = fs.readdirSync(absDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (!ent.isFile()) continue;
      const fullPath = path.join(absDir, ent.name);
      if (ent.name.endsWith(".test.ts") || ent.name.endsWith(".test.tsx")) {
        vitestFiles.push({ tier: tDir, path: fullPath, rel: path.relative(REPO_ROOT, fullPath) });
      } else if (ent.name.endsWith(".test.mjs")) {
        nodeTestFiles.push({ tier: tDir, path: fullPath, rel: path.relative(REPO_ROOT, fullPath) });
      } else if (ent.name.startsWith("test_") && ent.name.endsWith(".py")) {
        pythonFiles.push({ tier: tDir, path: fullPath, rel: path.relative(REPO_ROOT, fullPath) });
      }
    }
  }

  return { vitestFiles, nodeTestFiles, pythonFiles };
}

function extractCasesFromFile(filePath) {
  const src = fs.readFileSync(filePath, "utf8");
  const cases = [];
  if (filePath.endsWith(".py")) {
    const lines = src.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(/^\s*def\s+(test_[a-zA-Z0-9_]+)\s*\(/);
      if (!m) continue;
      const methodName = m[1];
      const metaParts = [methodName];
      for (let j = i - 1; j >= 0 && j >= i - 5; j--) {
        const trimmed = lines[j].trim();
        if (trimmed.startsWith("#")) metaParts.push(trimmed);
        else if (trimmed !== "") break;
      }
      let k = i + 1;
      while (k < lines.length && lines[k].trim() === "") k++;
      if (k < lines.length) {
        const firstBody = lines[k].trim();
        if (firstBody.startsWith('"""') || firstBody.startsWith("'''")) {
          const quote = firstBody.slice(0, 3);
          metaParts.push(firstBody);
          const restAfterOpen = firstBody.slice(3);
          if (!restAfterOpen.includes(quote)) {
            for (let d = k + 1; d < lines.length && d < k + 15; d++) {
              metaParts.push(lines[d].trim());
              if (lines[d].includes(quote)) break;
            }
          }
        } else if (firstBody.startsWith("#")) {
          metaParts.push(firstBody);
        }
      }
      cases.push({ title: methodName, matchText: metaParts.join(" ") });
    }
    return cases;
  }
  const jsRe = /^\s*(?:it|test)\(\s*(["'`])((?:\\.|(?!\1).)*)\1/gm;
  let m;
  while ((m = jsRe.exec(src)) !== null) {
    cases.push({ title: m[2], matchText: m[2] });
  }
  return cases;
}

function caseMatchesFeatures(caseItem, features) {
  if (!features || features.length === 0) return true;
  const text = typeof caseItem === "string" ? caseItem : caseItem.matchText;
  return features.some((f) => {
    const escaped = f.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`(?<![A-Z0-9])${escaped}(?![0-9])`, "i");
    return re.test(text);
  });
}

function buildFeaturePattern(features) {
  if (!features || features.length === 0) return null;
  const alts = features.map((f) => {
    const escaped = f.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return `(?<![A-Z0-9])${escaped}(?![0-9])`;
  });
  return alts.join("|");
}

function runSubprocess(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    const start = Date.now();
    const child = spawn(cmd, args, {
      cwd: opts.cwd || REPO_ROOT,
      env: opts.env || process.env,
      stdio: opts.quiet ? ["ignore", "pipe", "pipe"] : "inherit"
    });
    let stdout = "";
    let stderr = "";
    if (opts.quiet) {
      child.stdout?.on("data", (d) => {
        stdout += d.toString("utf8");
      });
      child.stderr?.on("data", (d) => {
        stderr += d.toString("utf8");
      });
    }
    child.on("error", (err) => {
      resolve({ code: 1, durationMs: Date.now() - start, stdout, stderr: `${stderr}\n${err.message}` });
    });
    child.on("close", (code) => {
      resolve({ code: code ?? 1, durationMs: Date.now() - start, stdout, stderr });
    });
  });
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const tierDirs = getTierDirs(opts.tier);
  const { vitestFiles, nodeTestFiles, pythonFiles } = collectTestFiles(tierDirs);

  const allFiles = [...vitestFiles, ...nodeTestFiles, ...pythonFiles];
  const manifest = [];
  for (const f of allFiles) {
    const matchedCases = extractCasesFromFile(f.path).filter((c) => caseMatchesFeatures(c, opts.features));
    if (opts.features.length > 0 && matchedCases.length === 0) continue;
    manifest.push({
      tier: f.tier,
      file: f.rel,
      engine: f.path.endsWith(".py") ? "python" : f.path.endsWith(".test.mjs") ? "node:test" : "vitest",
      cases: matchedCases.map((c) => c.title)
    });
  }

  if (opts.list) {
    const totalCases = manifest.reduce((acc, m) => acc + m.cases.length, 0);
    if (opts.json) {
      process.stdout.write(JSON.stringify({ totalFiles: manifest.length, totalCases, files: manifest }, null, 2) + "\n");
    } else {
      for (const item of manifest) {
        process.stdout.write(`[${item.tier}] ${item.file} (${item.engine}, ${item.cases.length} cases)\n`);
        for (const c of item.cases) {
          process.stdout.write(`  - ${c}\n`);
        }
      }
      process.stdout.write(`\nTotal: ${manifest.length} files, ${totalCases} test cases.\n`);
    }
    process.exit(0);
  }

  const matchedRelSet = new Set(manifest.map((m) => m.file));
  const selectedVitest = vitestFiles.filter((f) => matchedRelSet.has(f.rel));
  const selectedNode = nodeTestFiles.filter((f) => matchedRelSet.has(f.rel));
  const selectedPython = pythonFiles.filter((f) => matchedRelSet.has(f.rel));

  const childEnv = {
    ...process.env,
    ...(opts.live ? { RUN_LIVE_E2E: "1" } : {}),
    PYTHONUNBUFFERED: "1",
    PYTHONDONTWRITEBYTECODE: "1"
  };

  const featurePattern = buildFeaturePattern(opts.features);
  const results = [];

  if (selectedVitest.length > 0) {
    if (!fs.existsSync(VITEST_BIN)) {
      console.error(`Missing Vitest binary at ${VITEST_BIN}`);
      process.exit(1);
    }
    const args = [VITEST_BIN, "run", "--config", VITEST_CFG];
    if (featurePattern) {
      args.push("-t", featurePattern);
    }
    if (opts.json) {
      args.push("--reporter=json");
    }
    args.push(...selectedVitest.map((f) => f.rel));
    const res = await runSubprocess(process.execPath, args, { env: childEnv, quiet: opts.json });
    results.push({ engine: "vitest", files: selectedVitest.map((f) => f.rel), ...res });
  }

  if (selectedNode.length > 0) {
    const args = ["--test"];
    if (featurePattern) {
      args.push(`--test-name-pattern=${featurePattern}`);
    }
    args.push(...selectedNode.map((f) => f.rel));
    const res = await runSubprocess(process.execPath, args, { env: childEnv, quiet: opts.json });
    results.push({ engine: "node:test", files: selectedNode.map((f) => f.rel), ...res });
  }

  if (selectedPython.length > 0) {
    if (!fs.existsSync(PYTHON_BIN)) {
      console.error(`Missing Python 3.13 binary at ${PYTHON_BIN}`);
      results.push({ engine: "python", files: selectedPython.map((f) => f.rel), code: 1, durationMs: 0, stdout: "", stderr: "Missing python3.13" });
    } else {
      const pyArgs = ["-m", "unittest"];
      if (opts.features.length > 0) {
        const matchedPyMethods = manifest
          .filter((m) => m.engine === "python")
          .flatMap((m) => m.cases);
        for (const methodName of matchedPyMethods) {
          pyArgs.push("-k", methodName);
        }
      }
      pyArgs.push(...selectedPython.map((f) => f.rel));
      const res = await runSubprocess(PYTHON_BIN, pyArgs, { env: childEnv, quiet: opts.json });
      results.push({ engine: "python", files: selectedPython.map((f) => f.rel), ...res });
    }
  }

  const allPassed = results.every((r) => r.code === 0);

  if (opts.json) {
    process.stdout.write(
      JSON.stringify(
        {
          ok: allPassed,
          tier: opts.tier,
          features: opts.features,
          live: opts.live,
          suites: results.map((r) => ({
            engine: r.engine,
            files: r.files,
            exitCode: r.code,
            durationMs: r.durationMs,
            stdout: r.stdout,
            stderr: r.stderr
          }))
        },
        null,
        2
      ) + "\n"
    );
  } else {
    process.stdout.write("\n=== CoraOS E2E Summary ===\n");
    for (const r of results) {
      process.stdout.write(`- ${r.engine}: exit=${r.code} (${r.durationMs}ms, ${r.files.length} files)\n`);
    }
  }

  process.exit(allPassed ? 0 : 1);
}

main().catch((err) => {
  const wantsJson = process.argv.slice(2).includes("--json");
  const message = err instanceof Error ? err.message : String(err);
  if (wantsJson) {
    process.stdout.write(JSON.stringify({ ok: false, error: message }, null, 2) + "\n");
  } else {
    console.error(message);
  }
  process.exit(1);
});
