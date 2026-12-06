#!/usr/bin/env node
// Tablero + dispatcher mínimo.
// Vive siempre en el checkout principal: los worktrees NO tienen su propio .board.
import { execFileSync, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export function repoRoot() {
  try {
    const common = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return path.dirname(common);
  } catch {
    try {
      const common = execFileSync("git", ["rev-parse", "--git-common-dir"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
      return path.resolve(process.cwd(), path.dirname(common));
    } catch {
      return process.cwd();
    }
  }
}

export const ROOT = repoRoot();
export const BOARD = path.join(ROOT, ".board");
const STATE = path.join(BOARD, "state.json");
const EVENTS = path.join(BOARD, "events.jsonl");
const TODO = path.join(BOARD, "todo.md");
const BASE_PORT = 3100;
const ALLOWED_COMMANDS = new Set(["node", "npm", "pnpm", "npx"]);
const STATUSES = ["todo", "claimed", "running", "blocked", "needs_context", "done_with_concerns", "done", "integrated"];
const CLOSED = new Set(["done", "done_with_concerns", "integrated"]);

const unquote = (s) => s.replace(/^["']|["']$/g, "");

// Parser de un subconjunto de YAML: claves escalares y listas con "- ".
export function parseContract(text) {
  const out = {};
  let list = null;
  for (const raw of String(text).replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const line = raw.replace(/\s+#.*$/, "").trimEnd();
    const trimmed = line.trim();
    // Ignora líneas vacías y comentarios YAML (incluidos los que empiezan con #).
    if (!trimmed || trimmed.startsWith("#")) continue;
    const keyMatch = line.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
    if (keyMatch) {
      const [, key, rest] = keyMatch;
      if (rest.trim() === "" || rest.trim() === "[]") {
        out[key] = [];
        list = rest.trim() === "" ? key : null;
      } else {
        out[key] = unquote(rest.trim());
        list = null;
      }
      continue;
    }
    const item = line.match(/^\s+-\s+(.*)$/);
    if (item && list) {
      out[list].push(unquote(item[1].trim()));
      continue;
    }
    throw new Error(`contrato YAML: línea no soportada → ${raw}`);
  }
  return out;
}

export function validateContract(c) {
  const errors = [];
  for (const key of ["id", "scope", "forbidden", "depends_on", "risk", "max_files_changed", "timeout_minutes", "done_check", "evidence"]) {
    if (c[key] === undefined) errors.push(`falta ${key}`);
  }
  if (!Array.isArray(c.scope) || !c.scope.length) errors.push("scope debe ser una lista no vacía");
  if (!Array.isArray(c.depends_on)) errors.push("depends_on debe ser lista");
  if (!Array.isArray(c.done_check) || !c.done_check.length) errors.push("done_check debe ser una lista no vacía");
  if (!["low", "medium", "high"].includes(c.risk)) errors.push("risk debe ser low|medium|high");
  if (!Number.isFinite(Number(c.max_files_changed)) || Number(c.max_files_changed) < 1) errors.push("max_files_changed inválido");
  if (!Number.isFinite(Number(c.timeout_minutes)) || Number(c.timeout_minutes) < 1) errors.push("timeout_minutes inválido");
  for (const cmd of c.done_check ?? []) {
    const first = String(cmd).trim().split(/\s+/)[0];
    if (!ALLOWED_COMMANDS.has(first)) errors.push(`done_check no permitido: ${cmd}`);
    if (/[|;&<>`]/.test(cmd)) errors.push(`done_check contiene metacaracteres de shell: ${cmd}`);
    if (/scripts[/\\]gate\.mjs/.test(cmd) && !/--no-board/.test(cmd)) errors.push("done_check con gate requiere --no-board (evita recursión)");
  }
  if (errors.length) throw new Error(errors.join("; "));
  return true;
}

// Glob mínimo: ** → cualquier cosa, * → sin separador.
export function matches(pattern, file) {
  const normalized = String(file).replace(/\\/g, "/");
  const escaped = pattern
    .replace(/\\/g, "/")
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "\u0000")
    .replace(/\*/g, "[^/]*")
    .replace(/\?/g, "[^/]")
    .replace(/\u0000/g, ".*");
  return new RegExp(`^${escaped}$`).test(normalized);
}

function overlaps(a, b) {
  const norm = (p) => p.replace(/\\/g, "/");
  const prefix = (p) => {
    const parts = norm(p).split("/");
    const out = [];
    for (const part of parts) {
      if (/[*?]/.test(part)) break;
      out.push(part);
    }
    return out.join("/");
  };
  const pa = prefix(a);
  const pb = prefix(b);
  if (!pa || !pb) return true; // patrón demasiado amplio, asumir solape
  return pa === pb || pa.startsWith(pb + "/") || pb.startsWith(pa + "/");
}

function load() {
  try {
    return JSON.parse(fs.readFileSync(STATE, "utf8"));
  } catch {
    return { tasks: [] };
  }
}

function save(state) {
  fs.mkdirSync(BOARD, { recursive: true });
  fs.writeFileSync(STATE, JSON.stringify(state, null, 2));
  fs.writeFileSync(TODO, renderTodo(state));
}

function event(task, actor, kind, msg) {
  fs.mkdirSync(BOARD, { recursive: true });
  fs.appendFileSync(
    EVENTS,
    JSON.stringify({ ts: new Date().toISOString(), task, actor, kind, msg }) + "\n",
  );
}

const pad = (s, n) => String(s ?? "").padEnd(n).slice(0, n);
const ICON = { todo: "·", claimed: "▶", running: "▶", blocked: "!", needs_context: "?", done_with_concerns: "~", done: "✔" };

function renderTodo(state) {
  const rows = state.tasks.map(
    (t) => `| ${t.id} | ${t.slug ?? "-"} | ${t.owner} | ${t.risk} | ${t.status} | ${t.port} |`,
  );
  return [
    "# Tablero",
    "",
    `Actualizado: ${new Date().toISOString()}`,
    "",
    "| ID | Slug | Owner | Riesgo | Estado | Puerto |",
    "| -- | ---- | ----- | ------ | ------ | ------ |",
    ...rows,
    "",
  ].join("\n");
}

function view(state) {
  const counts = state.tasks.reduce((acc, t) => ({ ...acc, [t.status]: (acc[t.status] ?? 0) + 1 }), {});
  const lines = state.tasks.map(
    (t) =>
      `${ICON[t.status] ?? "?"} ${pad(t.id, 4)} ${pad(t.status, 18)} ${pad(t.risk ?? "-", 6)} :${pad(t.port, 5)} ${t.slug ?? t.title}` +
      (t.note ? `\n      ↳ ${t.note}` : ""),
  );
  return [
    `BOARD  ${state.tasks.length} tareas  ${Object.entries(counts).map(([k, v]) => `${k}=${v}`).join(" ")}`,
    "".padEnd(72, "-"),
    ...lines,
  ].join("\n");
}

function find(state, id) {
  const found = state.tasks.find(
    (t) => t.id.toUpperCase() === String(id ?? "").toUpperCase() || t.slug === String(id ?? ""),
  );
  if (!found) {
    console.error(`no existe la tarea ${id}. Usá: node scripts/board.mjs view`);
    process.exit(1);
  }
  return found;
}

function git(args, cwd = ROOT) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function sha256(s) { return crypto.createHash("sha256").update(s).digest("hex"); }
function diffHash(cwd = ROOT) {
  let base = "HEAD";
  try { git(["rev-parse", "--verify", "main"], cwd); base = git(["merge-base", "HEAD", "main"], cwd); } catch {}
  const diff = git(["diff", "--unified=0", `${base}...HEAD`, "--", "."], cwd);
  return sha256(diff);
}

// PizarraQLED no tiene DB por tarea: el runtime aislado es solo puerto + worktree.
function writeRuntimeManifest(task) {
  const dir = path.join(BOARD, "runtime");
  fs.mkdirSync(dir, { recursive: true });
  const envPath = path.join(dir, `${task.id}.env`);
  const manifestPath = path.join(dir, `${task.id}.json`);
  const env = [
    `PORT=${task.port}`,
    `TASK_ID=${task.id}`,
    `TASK_SLUG=${task.slug}`,
    `RUNTIME_MANIFEST=${manifestPath.replace(/\\/g, "/")}`,
    "",
  ].join("\n");
  fs.writeFileSync(envPath, env);
  const manifest = {
    task_id: task.id, slug: task.slug, worktree: task.worktree, branch: task.branch,
    port: task.port, env_path: envPath,
    config_hash: sha256(env), created_at: new Date().toISOString(),
  };
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  return manifest;
}

function cleanRuntime(taskId) {
  const dir = path.join(BOARD, "runtime");
  for (const ext of [".json", ".env"]) {
    const p = path.join(dir, `${taskId}${ext}`);
    if (fs.existsSync(p)) fs.rmSync(p, { force: true });
  }
}

function allEvidence(taskId) {
  if (!fs.existsSync(path.join(BOARD, "evidence"))) return [];
  return fs
    .readdirSync(path.join(BOARD, "evidence"))
    .filter((f) => f.startsWith(`${taskId}-`) && f.endsWith(".json"))
    .map((f) => {
      try {
        return JSON.parse(fs.readFileSync(path.join(BOARD, "evidence", f), "utf8"));
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

function greenEvidence(taskId) {
  return allEvidence(taskId).find((e) => e.ok === true) ?? null;
}

// Evidencia atada al ship actual: mismo head corto y mismo diff_hash.
function greenEvidenceFor(task) {
  if (!task?.headSha || !task?.diffHash) return null;
  return allEvidence(task.id).find((e) =>
    e.ok === true &&
    e.head === task.headSha.slice(0, 7) &&
    e.diff_hash === task.diffHash
  ) ?? null;
}

function latestReview(taskId) {
  const file = path.join(BOARD, "reviews", `${taskId}.json`);
  if (!fs.existsSync(file)) return null;
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    return data.latest ?? null;
  } catch {
    return null;
  }
}

function approvedReviewFor(task) {
  const review = latestReview(task.id);
  if (!review) return null;
  if (review.verdict !== "approve") return null;
  if (review.critical) return null;
  if (task.headSha && review.head_sha !== task.headSha) return null;
  if (task.diffHash && review.diff_hash !== task.diffHash) return null;
  const reviewer = String(review.reviewer_identity ?? "").trim();
  const author = String(review.author_identity ?? "").trim();
  const lastAuthor = String(task.lastAuthor ?? "").trim();
  if (!reviewer) return null;
  if (author && reviewer === author) return null;
  if (lastAuthor && reviewer === lastAuthor) return null;
  return review;
}

function winCmdQuote(arg) {
  const s = String(arg ?? "");
  if (s === "") return '""';
  if (!/[\s"^&|<>()%!]/.test(s)) return s;
  return `"${s.replace(/"/g, '""')}"`;
}

function gh(args, cwd = ROOT) {
  const bin = process.env.GH_BIN ?? "gh";
  const opts = { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] };
  if (process.platform === "win32" && /\.(cmd|bat)$/i.test(bin)) {
    const line = [bin, ...args].map(winCmdQuote).join(" ");
    return execFileSync(line, { ...opts, shell: true }).trim();
  }
  return execFileSync(bin, args, opts).trim();
}

function ghJson(args, cwd = ROOT) {
  const out = gh(args, cwd);
  return out ? JSON.parse(out) : null;
}

function main() {
  const args = process.argv.slice(2);
  const command = args[0];
  const opt = (name, fallback = undefined) => {
    const hit = args.find((a) => a.startsWith(`--${name}=`));
    return hit ? hit.slice(name.length + 3) : fallback;
  };
  const flag = (name) => args.includes(`--${name}`);
  const positional = args.slice(1).filter((a) => !a.startsWith("--"));
  const actor = opt("actor", process.env.BOARD_ACTOR ?? "orchestrator");
  const state = load();

  switch (command) {
    case "new": {
      const title = positional[0];
      const contractPath = opt("contract");
      let contract = null;
      if (contractPath) {
        const file = path.resolve(process.cwd(), contractPath);
        contract = parseContract(fs.readFileSync(file, "utf8"));
        validateContract(contract);
      }
      if (!title && !contract) {
        console.error('uso: board.mjs new "titulo" --contract=contratos/x.yaml');
        process.exit(1);
      }
      const id = `T${state.tasks.length + 1}`;
      const task = {
        id,
        slug: contract?.id ?? id.toLowerCase(),
        title: title ?? contract?.id,
        owner: opt("owner", "implementer"),
        feature: opt("feature", contract?.scope?.[0]?.replace(/\/?\*\*.*$/, "").split("/").pop() ?? "?"),
        risk: contract?.risk ?? "low",
        contract,
        contract_path: contractPath ? contractPath.replace(/\\/g, "/") : null,
        status: "todo",
        port: BASE_PORT + state.tasks.length + 1,
        branch: `task/${id}`,
        worktree: path.join(ROOT, ".worktrees", id),
        depends_on: contract?.depends_on ?? [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        note: "",
      };
      state.tasks.push(task);
      save(state);
      event(id, actor, "created", `${task.slug} · riesgo ${task.risk}`);
      console.log(`${id} (${task.slug}) creada · puerto ${task.port} · riesgo ${task.risk}`);
      break;
    }

    case "plan": {
      const ready = state.tasks.filter(
        (t) => !CLOSED.has(t.status) && (t.depends_on ?? []).every((dep) => {
          const d = state.tasks.find((x) => x.id === dep || x.slug === dep);
          return d && CLOSED.has(d.status);
        }),
      );
      const blocked = state.tasks.filter((t) => !CLOSED.has(t.status) && !ready.includes(t));
      const max = Number(opt("max", 2));
      const batches = [];
      for (const t of ready) {
        if (!t.contract) continue;
        const batch = batches.find(
          (b) => b.every((other) =>
            (t.contract.scope ?? []).every((a) =>
              (other.contract.scope ?? []).every((b) => !overlaps(a, b)))),
        );
        if (batch && batch.length < max) batch.push(t);
        else batches.push([t]);
      }
      const out = {
        ready: ready.map((t) => t.id),
        blocked: blocked.map((t) => ({ id: t.id, depends_on: t.depends_on })),
        batches: batches.map((b) => b.map((t) => t.id)),
      };
      if (flag("json")) console.log(JSON.stringify(out, null, 2));
      else {
        console.log(`LISTAS: ${out.ready.join(", ") || "ninguna"}`);
        console.log(`BLOQUEADAS por dependencias: ${out.blocked.map((b) => `${b.id}←${b.depends_on.join("+")}`).join(", ") || "ninguna"}`);
        console.log(`LOTES paralelos (máx ${max}):`);
        for (const b of out.batches) console.log(`  ${b.join(" + ")}`);
      }
      break;
    }

    case "claim": {
      const task = find(state, positional[0]);
      const unresolved = (task.depends_on ?? []).filter((dep) => {
        const d = state.tasks.find((x) => x.id === dep || x.slug === dep);
        return !d || !CLOSED.has(d.status);
      });
      if (unresolved.length) {
        console.error(`${task.id} tiene dependencias sin cerrar: ${unresolved.join(", ")}`);
        process.exit(2);
      }
      if (task.risk === "high" && !flag("approved")) {
        console.error(`${task.id} es riesgo alto: requiere --approved de una persona`);
        process.exit(2);
      }
      if (!fs.existsSync(task.worktree)) {
        execFileSync("git", ["worktree", "add", "-b", task.branch, task.worktree, "HEAD"], {
          cwd: ROOT,
          stdio: ["ignore", "pipe", "inherit"],
        });
      }
      task.status = "claimed";
      task.owner = opt("actor", task.owner);
      task.updatedAt = new Date().toISOString();
      const runtime = writeRuntimeManifest(task);
      task.runtime = { env_path: runtime.env_path, port: runtime.port, config_hash: runtime.config_hash };
      save(state);
      event(task.id, actor, "claimed", `worktree ${path.relative(ROOT, task.worktree)}`);
      console.log(
        [
          `${task.id} reclamada · ${task.slug}`,
          `  worktree : ${task.worktree}`,
          `  branch   : ${task.branch}`,
          `  PORT     : ${task.port}`,
          `  ENV      : ${path.relative(ROOT, runtime.env_path)}`,
          `  scope    : ${(task.contract?.scope ?? []).join(", ")}`,
          "  cerrar   : gate verde + evidencia con --task=<ID>",
        ].join("\n"),
      );
      break;
    }

    case "status": {
      const task = find(state, positional[0]);
      const desired = positional[1];
      if (desired && STATUSES.includes(desired)) task.status = desired;
      else if (task.status === "claimed") task.status = "running";
      task.note = positional.slice(desired && STATUSES.includes(desired) ? 2 : 1).join(" ");
      task.updatedAt = new Date().toISOString();
      save(state);
      event(task.id, actor, "status", task.note);
      console.log(`${task.id} ${task.status} · ${task.note}`);
      break;
    }

    case "block":
    case "concern":
    case "needs-context": {
      const task = find(state, positional[0]);
      const map = { block: "blocked", concern: "done_with_concerns", "needs-context": "needs_context" };
      task.status = map[command];
      task.note = positional.slice(1).join(" ") || "sin motivo";
      task.updatedAt = new Date().toISOString();
      save(state);
      event(task.id, actor, command, task.note);
      console.log(`${task.id} ${task.status} · ${task.note}`);
      break;
    }

    case "done": {
      const task = find(state, positional[0]);
      const hasPr = Boolean(task.prNumber || task.prUrl);
      const evidence = greenEvidenceFor(task);
      if (!evidence) {
        console.error(`${task.id} no tiene evidencia de gate verde para el head/diff actual. Corré: node scripts/gate.mjs --task=${task.id}`);
        process.exit(2);
      }

      if (hasPr) {
        const selector = task.prNumber ? String(task.prNumber) : String(task.prUrl);
        const pr = ghJson([
          "pr", "view", selector,
          "--json", "number,url,state,headRefOid,mergeCommit",
        ], ROOT);
        if (!pr) {
          console.error(`${task.id} no se pudo leer el PR ${selector}`);
          process.exit(2);
        }
        if (pr.headRefOid && task.headSha && pr.headRefOid !== task.headSha) {
          console.error(`${task.id} el PR cambió de head (${String(pr.headRefOid).slice(0, 8)} != ${task.headSha.slice(0, 8)}); la review/evidencia ya no aplica`);
          process.exit(2);
        }
        if (pr.state !== "MERGED") {
          console.error(`${task.id} el PR no está mergeado (state=${pr.state ?? "desconocido"}). Hacé merge manual y reintentá.`);
          process.exit(2);
        }
        const mergeOid = pr.mergeCommit?.oid;
        if (!mergeOid) {
          console.error(`${task.id} GitHub no reporta mergeCommit; no se puede verificar el merge`);
          process.exit(2);
        }
        git(["fetch", "origin", "main"], ROOT);
        const merged = spawnSync("git", ["merge-base", "--is-ancestor", mergeOid, "origin/main"], {
          cwd: ROOT,
          stdio: "ignore",
        });
        if (merged.status !== 0) {
          console.error(`${task.id} el merge commit ${mergeOid.slice(0, 8)} no está en origin/main`);
          process.exit(2);
        }
        task.status = "integrated";
        task.mergeCommit = mergeOid;
        task.note = positional.slice(1).join(" ") || `integrada vía PR #${pr.number ?? selector}`;
        task.updatedAt = new Date().toISOString();
        save(state);
        event(task.id, actor, "integrated", task.note);
        console.log(`${task.id} integrated · PR #${pr.number ?? selector} · merge=${mergeOid.slice(0, 8)}`);
        break;
      }

      task.status = "done";
      task.note = positional.slice(1).join(" ") || task.note;
      task.updatedAt = new Date().toISOString();
      save(state);
      event(task.id, actor, "done", task.note);
      console.log(`${task.id} done · evidencia verificada`);
      break;
    }

    case "ship": {
      const task = find(state, positional[0]);
      if (!fs.existsSync(task.worktree)) {
        console.error(`${task.id} no tiene worktree`);
        process.exit(1);
      }
      const dirty = git(["status", "--porcelain"], task.worktree);
      if (!dirty) {
        console.log(`${task.id} sin cambios pendientes`);
        break;
      }
      execFileSync("git", ["add", "-A"], { cwd: task.worktree });
      // Trailers: CI resuelve el contrato y la tarea desde el mensaje del commit.
      // `contract_path` puede faltar en tareas viejas: se deriva del id del contrato.
      const contractPath = task.contract_path ?? (task.contract?.id ? `contratos/${task.contract.id}.yaml` : null);
      if (contractPath) task.contract_path = contractPath;
      const trailerLines = [`Task: ${task.id}`];
      if (contractPath) trailerLines.push(`Contract: ${contractPath}`);
      const message = `feat(${task.feature}): ${task.slug}\n\n${trailerLines.join("\n")}`;
      execFileSync("git", ["commit", "-q", "-m", message], { cwd: task.worktree });
      task.shipSha = git(["rev-parse", "--short", "HEAD"], task.worktree);
      task.headSha = git(["rev-parse", "HEAD"], task.worktree);
      task.diffHash = diffHash(task.worktree);
      task.lastAuthor = actor;
      task.updatedAt = new Date().toISOString();
      save(state);
      event(task.id, actor, "ship", `${dirty.split("\n").length} archivo/s → ${task.branch}@${task.shipSha} diff=${task.diffHash.slice(0,12)}`);
      console.log(`${task.id} shipped · ${task.branch}@${task.shipSha}`);
      break;
    }

    case "review": {
      const task = find(state, positional[0]);
      const reviewer = opt("reviewer", actor);
      const verdict = opt("verdict", "approve"); // approve|reject
      const findings = positional.slice(1).join(" ");
      const head = task.headSha ?? (() => { try { return git(["rev-parse", "HEAD"], task.worktree); } catch { return git(["rev-parse", "HEAD"]); } })();
      const dh = task.diffHash ?? (() => { try { return diffHash(task.worktree); } catch { return diffHash(ROOT); } })();
      const author = task.lastAuthor ?? "unknown";
      const critical = /CRITICAL|HIGH/i.test(findings);

      if (reviewer === author) { console.error(`REVIEW RECHAZADA: reviewer == author (${reviewer})`); process.exit(2); }
      if (verdict === "approve" && critical) { console.error("REVIEW RECHAZADA: verdict approve con finding crítico/high"); process.exit(2); }

      const record = {
        task_id: task.id, head_sha: head, diff_hash: dh,
        reviewer_identity: reviewer, author_identity: author,
        verdict, findings, critical,
        reviewed_at: new Date().toISOString(),
      };
      const dir = path.join(BOARD, "reviews");
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `${task.id}.json`);
      const prev = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : { task_id: task.id, reviews: [] };
      prev.reviews.push(record);
      prev.latest = record;
      fs.writeFileSync(file, JSON.stringify(prev, null, 2));
      event(task.id, reviewer, "review", `${verdict} sha=${head.slice(0,8)} diff=${dh.slice(0,12)}${critical ? " CRITICAL" : ""}`);
      console.log(`review ${verdict} · ${task.id} · reviewer=${reviewer} · sha=${head.slice(0,8)}`);
      break;
    }

    case "integrate": {
      const ids = String(positional[0] ?? "").split(",").filter(Boolean);
      const tasks = ids.map((id) => find(state, id));
      for (const t of tasks) {
        if (t.status === "integrated") {
          console.log(`${t.id} ya está integrada`);
          continue;
        }
        if (!CLOSED.has(t.status) && t.status !== "in_review") {
          console.error(`${t.id} no está lista para integrar (${t.status})`);
          process.exit(2);
        }
        if (!t.shipSha || !t.headSha || !t.diffHash) {
          console.error(`${t.id} no tiene ship/head/diff registrados. Corré ship primero.`);
          process.exit(2);
        }
        const cwd = fs.existsSync(t.worktree) ? t.worktree : ROOT;
        const head = git(["rev-parse", "HEAD"], cwd);
        const dh = diffHash(cwd);
        if (head !== t.headSha || dh !== t.diffHash) {
          console.error(`${t.id} cambió desde el ship: head ${head.slice(0, 8)}!=${t.headSha.slice(0, 8)} o diff ${dh.slice(0, 12)}!=${t.diffHash.slice(0, 12)}`);
          process.exit(2);
        }
        if (!greenEvidenceFor(t)) {
          console.error(`${t.id} no tiene evidencia de gate verde para el head/diff actual. Corré: node scripts/gate.mjs --task=${t.id}`);
          process.exit(2);
        }
        const review = approvedReviewFor(t);
        if (!review) {
          console.error(`${t.id} no tiene review aprobada para el head/diff actual`);
          process.exit(2);
        }

        git(["push", "-u", "origin", t.branch], cwd);

        const existing = ghJson([
          "pr", "list",
          "--head", t.branch,
          "--base", "main",
          "--state", "all",
          "--json", "number,url,headRefOid,state",
          "--limit", "10",
        ], ROOT);
        const existingList = Array.isArray(existing) ? existing : (existing ? [existing] : []);
        let pr = existingList.find((p) => p.state === "OPEN") ?? existingList[0] ?? null;
        if (!pr) {
          const body = `Task: ${t.id}\nContract: ${t.contract_path ?? ""}\nHead: ${t.headSha}`;
          const bodyFile = path.join(BOARD, "tmp", `pr-body-${t.id}.txt`);
          fs.mkdirSync(path.dirname(bodyFile), { recursive: true });
          fs.writeFileSync(bodyFile, body);
          let createdUrl;
          try {
            createdUrl = gh([
              "pr", "create",
              "--base", "main",
              "--head", t.branch,
              "--title", `feat(${t.feature}): ${t.slug}`,
              "--body-file", bodyFile,
            ], ROOT);
          } finally {
            try { fs.unlinkSync(bodyFile); } catch {}
          }
          const created = ghJson([
            "pr", "list",
            "--head", t.branch,
            "--base", "main",
            "--state", "open",
            "--json", "number,url,headRefOid,state",
            "--limit", "1",
          ], ROOT);
          pr = Array.isArray(created) ? created[0] : null;
          if (!pr && createdUrl) {
            pr = { url: createdUrl, headRefOid: t.headSha, state: "OPEN", number: null };
          }
        }

        if (!pr?.url && !pr?.number) {
          console.error(`${t.id} no se pudo crear ni localizar un PR para ${t.branch}`);
          process.exit(2);
        }
        if (pr.headRefOid && pr.headRefOid !== t.headSha) {
          console.error(`${t.id} el PR apunta a otro head (${String(pr.headRefOid).slice(0, 8)} != ${t.headSha.slice(0, 8)})`);
          process.exit(2);
        }

        t.status = "in_review";
        t.prNumber = pr.number ?? t.prNumber ?? null;
        t.prUrl = pr.url ?? t.prUrl ?? null;
        t.prHeadSha = pr.headRefOid ?? t.headSha;
        t.note = `PR abierto · ${t.prUrl ?? t.prNumber ?? t.branch}`;
        t.updatedAt = new Date().toISOString();
        save(state);
        event(t.id, actor, "pr-opened", t.note);
        console.log(`${t.id} in_review · ${t.prUrl ?? t.prNumber}`);
      }
      break;
    }

    case "reap": {
      let changed = 0;
      for (const t of state.tasks) {
        if (!["claimed", "running"].includes(t.status)) continue;
        const limit = Number(t.contract?.timeout_minutes ?? 25);
        const age = (Date.now() - Date.parse(t.updatedAt ?? t.createdAt)) / 60000;
        if (age > limit) {
          t.status = "blocked";
          t.note = `timeout: ${Math.round(age)} min > ${limit} min`;
          t.updatedAt = new Date().toISOString();
          cleanRuntime(t.id);
          event(t.id, "dispatcher", "timeout", t.note);
          changed++;
        }
      }
      save(state);
      console.log(`reap: ${changed} tarea/s marcadas blocked por timeout; runtime limpiado`);
      break;
    }

    case "view": {
      console.log(flag("json") ? JSON.stringify(state, null, 2) : view(state));
      break;
    }

    case "events": {
      const tail = Number(opt("tail", 20));
      const lines = fs.existsSync(EVENTS) ? fs.readFileSync(EVENTS, "utf8").trim().split("\n") : [];
      for (const line of lines.slice(-tail)) {
        const e = JSON.parse(line);
        console.log(`${e.ts.slice(11, 19)}  ${pad(e.task, 14)} ${pad(e.actor, 12)} ${pad(e.kind, 18)} ${e.msg}`);
      }
      break;
    }

    case "check": {
      const pending = state.tasks.filter((t) => !CLOSED.has(t.status));
      if (!state.tasks.length) {
        console.error("tablero vacío");
        process.exit(2);
      }
      if (pending.length) {
        console.error(`pendientes: ${pending.map((t) => `${t.id}(${t.status})`).join(", ")}`);
        process.exit(2);
      }
      console.log("tablero cerrado");
      break;
    }

    default:
      console.log(
        [
          "board.mjs — tablero + dispatcher mínimo",
          "",
          '  new "titulo" --contract=contratos/x.yaml    crea tarea con contrato',
          "  plan [--max=2] [--json]                      dependencias + lotes independientes",
          "  claim T1 [--approved]                        worktree + rama + puerto",
          '  status T1 "mensaje"                          estado en vivo',
          '  block|concern|needs-context T1 "motivo"      estados explícitos',
          "  done T1                                      exige evidencia verde",
          "  ship T1                                      commitea en su rama",
          "  integrate T1,T2                              rama temporal + suite combinada",
          "  reap                                         timeout → blocked",
          "  view [--json] | events [--tail=20] | check",
          "",
          `raíz detectada: ${ROOT}`,
        ].join("\n"),
      );
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) main();
