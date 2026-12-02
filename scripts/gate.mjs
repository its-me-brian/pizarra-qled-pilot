#!/usr/bin/env node
// Gate v0.3: mecánico, contrato + revisión independiente + modo CI.
import { execFileSync, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ROOT, BOARD, matches, parseContract, validateContract } from "./board.mjs";

const CWD = process.cwd();
const opt = (name, fallback = undefined) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
};
const skipBoard = process.argv.includes("--no-board") || process.argv.includes("--ci");
const ciMode = process.argv.includes("--ci");
const only = opt("only", null);

function git(args, cwd = CWD) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
}

// En CI el checkout es limpio (sin .board): la tarea y el contrato salen de
// trailers del commit que dejó `board ship` (`Task:` / `Contract:`).
function trailerValue(name) {
  try {
    const msg = git(["log", "-1", "--format=%B"]);
    const m = msg.match(new RegExp(`^${name}:\\s*(.+)$`, "m"));
    return m ? m[1].trim() : null;
  } catch { return null; }
}

const taskId = opt("task", process.env.BOARD_TASK ?? (ciMode ? trailerValue("Task") ?? "local" : "local"));
const contractPath = opt("contract") ?? (ciMode ? trailerValue("Contract") : null);
const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");
// Base del diff: `main` local (board/worktree) u `origin/main` (CI detached HEAD).
function baseRef() {
  for (const ref of ["main", "origin/main"]) {
    try { git(["rev-parse", "--verify", "--quiet", ref]); return ref; } catch {}
  }
  return "HEAD";
}
function diffHash() {
  const base = baseRef();
  const tip = base === "HEAD" ? "HEAD" : git(["merge-base", "HEAD", base]);
  return sha256(git(["diff", "--unified=0", `${tip}...HEAD`, "--", "."]));
}

function loadTask() {
  if (contractPath) {
    const c = parseContract(fs.readFileSync(path.resolve(contractPath), "utf8"));
    validateContract(c);
    return { id: c.id, slug: c.id, contract: c, source: "cli-contract" };
  }
  const statePath = path.join(BOARD, "state.json");
  if (!fs.existsSync(statePath)) return null;
  try {
    const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
    return state.tasks.find((t) => t.id === taskId || t.slug === taskId) ?? null;
  } catch { return null; }
}

const task = loadTask();
const contract = task?.contract ?? null;
const scopeOnly = only ?? null;

function changedFiles() {
  const base = baseRef();
  const tracked = git(["diff", "--name-only", `${base}...HEAD`, "--", "."]).split("\n").filter(Boolean);
  const unstaged = git(["diff", "--name-only", "--", "."]).split("\n").filter(Boolean);
  const staged = git(["diff", "--name-only", "--cached", "--", "."]).split("\n").filter(Boolean);
  const untracked = git(["ls-files", "--others", "--exclude-standard"]).split("\n").filter(Boolean);
  return [...new Set([...tracked, ...unstaged, ...staged, ...untracked])];
}

// Solo archivos trackeados: una spec nueva (creada por la tarea) no es "modificar".
function changedTrackedFiles() {
  const base = baseRef();
  const tracked = git(["diff", "--name-only", `${base}...HEAD`, "--", "."]).split("\n").filter(Boolean);
  const unstaged = git(["diff", "--name-only", "--", "."]).split("\n").filter(Boolean);
  const staged = git(["diff", "--name-only", "--cached", "--", "."]).split("\n").filter(Boolean);
  return [...new Set([...tracked, ...unstaged, ...staged])];
}

// PizarraQLED congela la suite unitaria existente en scripts/*.test.mjs.
// El E2E (tests/e2e/**) lo crea la propia tarea, por eso no se congela.
function stepSpecs() {
  const frozen = changedTrackedFiles().filter((f) => /^scripts\/.*\.test\.mjs$/.test(f));
  if (frozen.length) throw new Error(`specs congeladas modificadas: ${frozen.join(", ")}`);
  return "specs intactas";
}

// PizarraQLED tiene src/ plano (sin src/features/): no hay fronteras por feature
// que verificar todavía. El paso queda listo para cuando exista esa estructura.
function stepBoundaries() {
  return "sin fronteras de features";
}

function stepContractScope() {
  if (!contract) {
    if (ciMode) throw new Error("CI sin contrato: falta trailer `Contract: <path>` en el HEAD o --contract");
    return "sin contrato (modo legacy)";
  }
  const files = changedFiles();
  const outOfScope = files.filter((f) => !contract.scope.some((p) => matches(p, f)));
  const forbidden = files.filter((f) => (contract.forbidden ?? []).some((p) => matches(p, f)));
  const max = Number(contract.max_files_changed ?? 999);
  const problems = [];
  if (outOfScope.length) problems.push(`fuera de scope:\n  ${outOfScope.join("\n  ")}`);
  if (forbidden.length) problems.push(`archivos prohibidos:\n  ${forbidden.join("\n  ")}`);
  if (files.length > max) problems.push(`demasiados archivos: ${files.length} > max_files_changed ${max}`);
  if (problems.length) throw new Error(problems.join("\n"));
  return `${files.length} archivo/s dentro del contrato`;
}

function stepUnit() {
  const files = git(["ls-files", "scripts/*.test.mjs"]).split("\n").filter((f) => f.trim());
  if (!files.length) return "sin unit tests";
  try {
    execFileSync(process.execPath, ["--test", ...files], { cwd: CWD, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" });
    return `verde (${files.length})`;
  } catch (error) {
    const out = `${error.stdout ?? ""}${error.stderr ?? ""}`.trim().split("\n").slice(-25).join("\n");
    throw new Error(out);
  }
}

// PizarraQLED: el E2E es Playwright contra la app servida. El webServer lo
// define playwright.config.*; si no hay tests/e2e, el paso se omite.
async function stepE2E() {
  const specsDir = path.join(CWD, "tests", "e2e");
  if (!fs.existsSync(specsDir)) return "sin e2e";
  const specs = fs.readdirSync(specsDir).filter((f) => /\.(spec|test)\.mjs$/.test(f));
  if (!specs.length) return "sin e2e";
  const args = ["playwright", "test"];
  if (only) args.push(path.join("tests", "e2e", only));
  try {
    execFileSync("npx", args, { cwd: CWD, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8", shell: true });
    return `e2e verde (${specs.length})`;
  } catch (error) {
    const out = `${error.stdout ?? ""}${error.stderr ?? ""}`.trim().split("\n").slice(-25).join("\n");
    throw new Error(out);
  }
}

function stepDoneCheck() {
  const checks = contract?.done_check ?? [];
  if (!checks.length) return "sin done_check";
  for (const cmd of checks) {
    // Vía shell para que los globs (`scripts/*.test.mjs`) y npx se resuelvan
    // igual que los corre una persona. validateContract ya prohíbe | ; & < > `.
    const r = spawnSync(cmd, { cwd: CWD, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], shell: true });
    if (r.status !== 0) {
      const out = `${r.stdout ?? ""}${r.stderr ?? ""}`.trim().split("\n").slice(-20).join("\n");
      throw new Error(`done_check falló: ${cmd}\n${out}`);
    }
  }
  return `${checks.length} done_check OK`;
}

function stepBoard() {
  if (skipBoard) return "omitido (--no-board)";
  const statePath = path.join(BOARD, "state.json");
  if (!fs.existsSync(statePath)) throw new Error("no hay tablero");
  const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
  const closed = new Set(["done", "done_with_concerns"]);
  const pending = (state.tasks ?? []).filter((t) => !closed.has(t.status));
  if (!state.tasks?.length) throw new Error("tablero vacío");
  if (pending.length) throw new Error(`pendientes: ${pending.map((t) => `${t.id}:${t.status}`).join(", ")}`);
  return `${state.tasks.length} tareas cerradas`;
}

function stepReview() {
  // En CI la independencia la impone GitHub (required review + CODEOWNERS +
  // dismiss stale approvals). El gate local sí verifica el registro del board.
  if (ciMode) return "delegada a GitHub (required review + CODEOWNERS)";
  const reviewPath = path.join(BOARD, "reviews", `${taskId}.json`);
  const legacy = path.join(BOARD, "review.json");
  const risk = contract?.risk ?? "low";
  const hasCriticalPath = changedFiles().some((f) => /scripts\/(gate|board)\.mjs|\.test\.mjs$|tests\/e2e\//.test(f));
  const required = risk !== "low" || hasCriticalPath;

  if (!fs.existsSync(reviewPath)) {
    if (fs.existsSync(legacy)) return "review legacy (no estructurada) — aceptada sólo en lab";
    if (required) throw new Error(`review independiente requerida para ${taskId} (risk=${risk}, ci=${ciMode}, criticalPath=${hasCriticalPath})`);
    return "no requerida (low risk, local)";
  }

  const data = JSON.parse(fs.readFileSync(reviewPath, "utf8"));
  const r = data.latest ?? data.reviews?.at(-1);
  if (!r) throw new Error("review sin registros");
  const head = git(["rev-parse", "HEAD"]);
  const dh = diffHash();
  const problems = [];
  if (r.task_id !== taskId && r.task_id !== task?.slug) problems.push("task_id no coincide");
  if (r.head_sha !== head) problems.push(`sha stale: review=${String(r.head_sha).slice(0,8)} head=${head.slice(0,8)}`);
  if (r.diff_hash !== dh) problems.push(`diff_hash stale: review=${String(r.diff_hash).slice(0,12)} actual=${dh.slice(0,12)}`);
  if (!r.reviewer_identity) problems.push("falta reviewer_identity");
  if (r.reviewer_identity === r.author_identity) problems.push("reviewer == author");
  if (r.verdict !== "approve") problems.push(`verdict=${r.verdict}`);
  if (r.critical) problems.push("hallazgos críticos sin resolver");
  if (task?.lastAuthor && r.reviewer_identity === task.lastAuthor) problems.push("reviewer coincide con lastAuthor de la tarea");
  if (problems.length) throw new Error(`review inválida:\n  ${problems.join("\n  ")}`);
  return `aprobada por ${r.reviewer_identity} sobre ${head.slice(0,8)}`;
}

function stepRisk() {
  const riskPath = [path.join(CWD, ".harness-risk.json"), path.join(ROOT, ".harness-risk.json")].find(fs.existsSync);
  if (!riskPath) return "sin política";
  const policy = JSON.parse(fs.readFileSync(riskPath, "utf8"));
  const hits = [];
  for (const file of changedFiles()) {
    for (const rule of policy.rules ?? []) {
      if (new RegExp(rule.path, "i").test(file)) hits.push(`${rule.class}: ${file}`);
    }
  }
  if (!hits.length) return "sin rutas críticas";
  // v0.3: la revisión estructurada la cubre stepReview; legacy review.json sólo como compat lab.
  const reviewOk = fs.existsSync(path.join(BOARD, "reviews", `${taskId}.json`)) || fs.existsSync(path.join(BOARD, "review.json"));
  if (!reviewOk) {
    if (ciMode) return `${hits.length} rutas críticas (revisión delegada a GitHub)`;
    throw new Error(`rutas críticas sin revisión:\n  ${[...new Set(hits)].join("\n  ")}`);
  }
  return `${hits.length} rutas críticas declaradas`;
}

const steps = [
  ["specs congeladas", stepSpecs],
  ["contrato/scope", stepContractScope],
  ["fronteras features", stepBoundaries],
  ["unit", stepUnit],
  ["e2e producto real", () => stepE2E()],
  ["done_check contrato", stepDoneCheck],
  ["review independiente", stepReview],
  ["tablero", stepBoard],
  ["riesgo", stepRisk],
];

console.log(scopeOnly ? `scope: feature ${scopeOnly}` : "scope: todas las features");
if (contract) console.log(`contrato: ${task.id} ${task.slug} · risk=${contract.risk} · max=${contract.max_files_changed}`);

const results = [];
for (const [name, run] of steps) {
  const started = Date.now();
  try {
    const detail = await run();
    results.push({ name, ok: true, detail, ms: Date.now() - started });
    console.log(`✔ ${name.padEnd(22)} ${detail}`);
  } catch (error) {
    const msg = String(error.message ?? error);
    results.push({ name, ok: false, detail: msg, ms: Date.now() - started });
    console.log(`✘ ${name.padEnd(22)} ${msg.split("\n")[0]}`);
    for (const line of msg.split("\n").slice(1)) console.log(`  ${line}`);
  }
}

const failed = results.filter((r) => !r.ok).length;
const ok = failed === 0;
let head = "NO_GIT";
try { head = git(["rev-parse", "--short", "HEAD"]); } catch {}

fs.mkdirSync(path.join(BOARD, "evidence"), { recursive: true });
const evidencePath = path.join(BOARD, "evidence", `${taskId}-${Date.now()}.json`);
fs.writeFileSync(evidencePath, JSON.stringify({
  task: taskId,
  slug: task?.slug ?? null,
  ok,
  head,
  diff_hash: diffHash(),
  ci: ciMode,
  cwd: CWD,
  at: new Date().toISOString(),
  contract: contract ? { id: task.id, slug: task.slug, risk: contract.risk } : null,
  results,
}, null, 2));

console.log("".padEnd(72, "-"));
console.log(`${ok ? "GATE VERDE" : `GATE ROJO (${failed})`} · evidencia: ${path.relative(ROOT, evidencePath)}`);
process.exit(ok ? 0 : 1);
