import test from 'node:test';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

function sh(cmd, args, cwd, env = {}) {
  return execFileSync(cmd, args, { cwd, encoding: 'utf8', env: { ...process.env, ...env } }).trim();
}
function git(args, cwd) { return sh('git', args, cwd); }

function write(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function copyBoardScripts(repo) {
  const src = path.resolve('scripts');
  const dst = path.join(repo, 'scripts');
  fs.mkdirSync(dst, { recursive: true });
  for (const name of ['board.mjs', 'gate.mjs']) {
    fs.copyFileSync(path.join(src, name), path.join(dst, name));
  }
}

function initRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pql-board-pr-'));
  const origin = path.join(root, 'origin.git');
  const repo = path.join(root, 'repo');
  fs.mkdirSync(origin, { recursive: true });
  git(['init', '--bare', '--initial-branch=main'], origin);
  git(['clone', origin, repo], root);
  git(['config', 'user.email', 'test@example.com'], repo);
  git(['config', 'user.name', 'Test'], repo);
  write(path.join(repo, 'README.md'), '# temp\n');
  write(path.join(repo, 'contratos', 'integrate-pr.yaml'), [
    'id: integrate-pr',
    'scope:',
    '  - scripts/board.mjs',
    '  - tests/integration/**',
    'forbidden:',
    '  - src/**',
    'depends_on:',
    '  - T1',
    'risk: high',
    'max_files_changed: 4',
    'timeout_minutes: 45',
    'done_check:',
    '  - node --test tests/integration/board-pr.test.mjs',
    'evidence:',
    '  - test-output',
    ''
  ].join('\n'));
  copyBoardScripts(repo);
  git(['add', '-A'], repo);
  git(['commit', '-m', 'init'], repo);
  git(['push', '-u', 'origin', 'main'], repo);
  return { root, origin, repo };
}

function writeFakeGh(root) {
  const binDir = path.join(root, 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  const log = path.join(root, 'gh-log.jsonl');
  const stateFile = path.join(root, 'gh-state.json');
  fs.writeFileSync(stateFile, JSON.stringify({ prs: [] }, null, 2));

  const isWin = process.platform === 'win32';
  const cmdPath = path.join(binDir, isWin ? 'gh.cmd' : 'gh');
  const jsPath = path.join(binDir, 'gh-fake.cjs').replace(/\\/g, '/');
  const script = `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const log = process.env.GH_LOG;
const stateFile = process.env.GH_STATE;
const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
const append = (entry) => fs.appendFileSync(log, JSON.stringify(entry) + '\\n');
const bodyIdx = args.indexOf('--body-file');
const body = bodyIdx >= 0 && args[bodyIdx + 1] && fs.existsSync(args[bodyIdx + 1])
  ? fs.readFileSync(args[bodyIdx + 1], 'utf8')
  : null;
append({ args, body });
const has = (flag) => args.includes(flag);
const val = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };
if (args[0] === 'pr' && args[1] === 'list') {
  const head = val('--head');
  const base = val('--base');
  const stateFilter = (val('--state') || 'open').toUpperCase();
  let prs = state.prs.filter(pr => (!head || pr.headRefName === head) && (!base || pr.baseRefName === base));
  if (stateFilter !== 'ALL') prs = prs.filter(pr => pr.state === stateFilter);
  process.stdout.write(JSON.stringify(prs));
  process.exit(0);
}
if (args[0] === 'pr' && args[1] === 'create') {
  const head = val('--head');
  const base = val('--base');
  const exists = state.prs.find(pr => pr.headRefName === head && pr.baseRefName === base && pr.state === 'OPEN');
  if (exists) { process.stderr.write('already exists'); process.exit(1); }
  const number = state.prs.length + 1;
  const pr = {
    number,
    url: 'https://example.test/pr/' + number,
    headRefName: head,
    baseRefName: base,
    state: 'OPEN',
    headRefOid: process.env.GH_PR_HEAD || '',
    mergeCommit: null,
  };
  state.prs.push(pr);
  fs.writeFileSync(stateFile, JSON.stringify(state, null, 2));
  process.stdout.write(pr.url + '\\n');
  process.exit(0);
}
if (args[0] === 'pr' && args[1] === 'view') {
  const sel = args[2];
  const pr = state.prs.find(p => String(p.number) === String(sel) || p.url === sel);
  if (!pr) { process.stderr.write('not found'); process.exit(1); }
  process.stdout.write(JSON.stringify(pr));
  process.exit(0);
}
if (args[0] === 'pr' && args[1] === 'merge') {
  process.stderr.write('merge disabled in test');
  process.exit(1);
}
process.stderr.write('unsupported gh args: ' + args.join(' '));
process.exit(1);
`;

  fs.writeFileSync(path.join(binDir, 'gh-fake.cjs'), script);
  if (isWin) {
    fs.writeFileSync(cmdPath, `@echo off\r\n"${process.execPath}" "${jsPath}" %*\r\n`);
  } else {
    const shPath = path.join(binDir, 'gh');
    fs.writeFileSync(shPath, `#!/bin/sh\n"${process.execPath}" "${jsPath}" "$@"\n`);
    fs.chmodSync(shPath, 0o755);
  }
  return { binDir, log, stateFile, cmdPath };
}

function readLog(logPath) {
  if (!fs.existsSync(logPath)) return [];
  return fs.readFileSync(logPath, 'utf8').trim().split(/\n/).filter(Boolean).map(l => JSON.parse(l));
}

function setGhState(stateFile, patch) {
  const current = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  const next = { ...current, ...patch };
  fs.writeFileSync(stateFile, JSON.stringify(next, null, 2));
  return next;
}

function getGhState(stateFile) {
  return JSON.parse(fs.readFileSync(stateFile, 'utf8'));
}

function board(repo, args, env = {}) {
  const res = spawnSync(process.execPath, ['scripts/board.mjs', ...args], {
    cwd: repo,
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
  return res;
}

function boardOk(repo, args, env = {}) {
  const res = board(repo, args, env);
  assert.equal(res.status, 0, `board ${args.join(' ')} fallÃ³:\n${res.stdout}\n${res.stderr}`);
  return res;
}

function loadState(repo) {
  return JSON.parse(fs.readFileSync(path.join(repo, '.board', 'state.json'), 'utf8'));
}

function saveState(repo, state) {
  fs.writeFileSync(path.join(repo, '.board', 'state.json'), JSON.stringify(state, null, 2));
}

function writeGreenEvidence(repo, taskId, head, diffHash) {
  const dir = path.join(repo, '.board', 'evidence');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${taskId}-1.json`), JSON.stringify({
    ok: true, task: taskId, head: head.slice(0, 7), diff_hash: diffHash, at: new Date().toISOString(),
  }));
}

function writeApprovedReview(repo, taskId, head, diffHash) {
  const dir = path.join(repo, '.board', 'reviews');
  fs.mkdirSync(dir, { recursive: true });
  const record = {
    task_id: taskId,
    head_sha: head,
    diff_hash: diffHash,
    reviewer_identity: 'reviewer-bot',
    author_identity: 'author-a',
    verdict: 'approve',
    findings: 'ok',
    critical: false,
    reviewed_at: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(dir, `${taskId}.json`), JSON.stringify({ task_id: taskId, reviews: [record], latest: record }, null, 2));
}

function reviewFile(repo) {
  return path.join(repo, '.board', 'reviews', 'T2.json');
}

function setLatestReview(repo, patch) {
  const file = reviewFile(repo);
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  data.latest = { ...data.latest, ...patch };
  data.reviews[data.reviews.length - 1] = data.latest;
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
}

function setupTask(repo, opts = {}) {
  boardOk(repo, ['new', 'Integrate PR', '--contract=contratos/integrate-pr.yaml']);
  const state = loadState(repo);
  const task = state.tasks[0];
  task.id = 'T2';
  task.slug = 'integrate-pr';
  task.feature = 'board';
  task.status = 'done';
  task.branch = 'task/T2';
  task.worktree = path.join(repo, '.worktrees', 'T2');
  task.lastAuthor = 'author-a';
  task.contract_path = 'contratos/integrate-pr.yaml';
  saveState(repo, state);

  fs.mkdirSync(path.dirname(task.worktree), { recursive: true });
  git(['worktree', 'add', '-b', task.branch, task.worktree, 'main'], repo);
  write(path.join(task.worktree, 'scripts', 'board.mjs'), fs.readFileSync(path.join(repo, 'scripts', 'board.mjs'), 'utf8') + '\n// task change\n');
  git(['add', '-A'], task.worktree);
  git(['commit', '-m', 'feat(board): integrate-pr', '-m', 'Task: T2', '-m', 'Contract: contratos/integrate-pr.yaml'], task.worktree);

  const head = git(['rev-parse', 'HEAD'], task.worktree);
  const base = git(['merge-base', 'HEAD', 'main'], task.worktree);
  const diff = git(['diff', '--unified=0', `${base}...HEAD`, '--', '.'], task.worktree);
  const diffHash = crypto.createHash('sha256').update(diff).digest('hex');

  const state2 = loadState(repo);
  const t2 = state2.tasks[0];
  t2.headSha = head;
  t2.shipSha = head.slice(0, 7);
  t2.diffHash = diffHash;
  t2.status = opts.status ?? 'done';
  t2.prNumber = opts.prNumber ?? null;
  t2.prUrl = opts.prUrl ?? null;
  t2.prHeadSha = opts.prHeadSha ?? null;
  saveState(repo, state2);

  if (opts.green !== false) writeGreenEvidence(repo, 'T2', head, diffHash);
  if (opts.review !== false) writeApprovedReview(repo, 'T2', head, diffHash);
  return { taskId: 'T2', head, diffHash, worktree: task.worktree, branch: task.branch };
}

function envFor(ghFake) {
  return {
    GH_BIN: ghFake.cmdPath,
    GH_LOG: ghFake.log,
    GH_STATE: ghFake.stateFile,
  };
}

test('integrate crea PR, guarda metadata y deja la tarea in_review (sin merge local)', () => {
  const { root, repo, origin } = initRepo();
  const fake = writeFakeGh(root);
  const t = setupTask(repo);
  const env = { ...envFor(fake), GH_PR_HEAD: t.head };

  const res = boardOk(repo, ['integrate', 'T2'], env);
  assert.match(res.stdout, /in_review/);
  assert.match(res.stdout, /https:\/\/example\.test\/pr\/1/);

  const state = loadState(repo);
  const task = state.tasks.find(x => x.id === 'T2');
  assert.equal(task.status, 'in_review');
  assert.equal(task.prNumber, 1);
  assert.equal(task.prUrl, 'https://example.test/pr/1');
  assert.equal(task.prHeadSha, t.head);
  assert.equal(task.headSha, t.head);

  // rama pusheada al remoto, sin merge local ni integration/*
  const remoteHead = git(['rev-parse', 'refs/heads/task/T2'], origin);
  assert.equal(remoteHead, t.head);
  const mainHead = git(['rev-parse', 'refs/heads/main'], origin);
  const localMain = git(['rev-parse', 'main'], repo);
  assert.equal(localMain, mainHead);
  const branches = git(['branch', '--list'], repo);
  assert.doesNotMatch(branches, /integration\//);

  const log = readLog(fake.log);
  assert.ok(log.some(e => e.args[0] === 'pr' && e.args[1] === 'list'));
  assert.ok(log.some(e => e.args[0] === 'pr' && e.args[1] === 'create'));
  assert.equal(log.some(e => e.args[0] === 'pr' && e.args[1] === 'merge'), false);
});

test('integrate reutiliza PR existente (idempotente, no duplica)', () => {
  const { root, repo } = initRepo();
  const fake = writeFakeGh(root);
  const t = setupTask(repo);
  const env = { ...envFor(fake), GH_PR_HEAD: t.head };

  boardOk(repo, ['integrate', 'T2'], env);
  const res2 = boardOk(repo, ['integrate', 'T2'], env);
  assert.match(res2.stdout, /in_review/);

  const ghState = getGhState(fake.stateFile);
  assert.equal(ghState.prs.length, 1);
  const log = readLog(fake.log);
  const creates = log.filter(e => e.args[0] === 'pr' && e.args[1] === 'create');
  assert.equal(creates.length, 1);
});

test('integrate falla si no hay gate verde / review aprobada / head o diff cambiaron', () => {
  const { root, repo } = initRepo();
  const fake = writeFakeGh(root);
  const envBase = envFor(fake);

  {
    const t = setupTask(repo, { green: false });
    const res = board(repo, ['integrate', 'T2'], { ...envBase, GH_PR_HEAD: t.head });
    assert.notEqual(res.status, 0);
    assert.match(res.stderr + res.stdout, /evidencia de gate verde/);
  }
});

test('integrate falla si falta review aprobada', () => {
  const { root, repo } = initRepo();
  const fake = writeFakeGh(root);
  const t = setupTask(repo, { review: false });
  const res = board(repo, ['integrate', 'T2'], { ...envFor(fake), GH_PR_HEAD: t.head });
  assert.notEqual(res.status, 0);
  assert.match(res.stderr + res.stdout, /review aprobada/);
});

test('integrate falla si head/diff no coinciden con el ship', () => {
  const { root, repo } = initRepo();
  const fake = writeFakeGh(root);
  const t = setupTask(repo);
  // mutar worktree despuÃ©s del ship
  write(path.join(t.worktree, 'scripts', 'board.mjs'), fs.readFileSync(path.join(t.worktree, 'scripts', 'board.mjs'), 'utf8') + '\n// drift\n');
  git(['add', '-A'], t.worktree);
  git(['commit', '-m', 'drift'], t.worktree);

  const res = board(repo, ['integrate', 'T2'], { ...envFor(fake), GH_PR_HEAD: t.head });
  assert.notEqual(res.status, 0);
  assert.match(res.stderr + res.stdout, /cambi.* desde el ship/);
  const state = loadState(repo);
  assert.equal(state.tasks[0].status, 'done');
  assert.equal(getGhState(fake.stateFile).prs.length, 0);
});

test('integrate falla si el PR existente apunta a otro head', () => {
  const { root, repo } = initRepo();
  const fake = writeFakeGh(root);
  const t = setupTask(repo);
  // PR preexistente con head distinto
  setGhState(fake.stateFile, { prs: [{ number: 9, url: 'https://example.test/pr/9', headRefName: 'task/T2', baseRefName: 'main', state: 'OPEN', headRefOid: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef', mergeCommit: null }] });
  const res = board(repo, ['integrate', 'T2'], { ...envFor(fake), GH_PR_HEAD: t.head });
  assert.notEqual(res.status, 0);
  assert.match(res.stderr + res.stdout, /apunta a otro head/);
  const state = loadState(repo);
  assert.equal(state.tasks[0].status, 'done');
});

test('done antes de PR mantiene comportamiento previo (marca done con evidencia)', () => {
  const { repo } = initRepo();
  const t = setupTask(repo, { status: 'done' });
  // no PR asociado
  const res = boardOk(repo, ['done', 'T2']);
  assert.match(res.stdout, /done .*evidencia verificada/);
  const state = loadState(repo);
  assert.equal(state.tasks[0].status, 'done');
});

test('done con PR MERGED + head correcto + merge commit en origin/main => integrated', () => {
  const { root, repo, origin } = initRepo();
  const fake = writeFakeGh(root);
  const t = setupTask(repo);
  const env = { ...envFor(fake), GH_PR_HEAD: t.head };
  boardOk(repo, ['integrate', 'T2'], env);

  // simular merge manual en origin/main
  const mergeRepo = path.join(root, 'merge-clone');
  git(['clone', origin, mergeRepo], root);
  git(['config', 'user.email', 'test@example.com'], mergeRepo);
  git(['config', 'user.name', 'Test'], mergeRepo);
  git(['checkout', 'main'], mergeRepo);
  git(['merge', '--no-ff', 'origin/task/T2', '-m', 'merge pr 1'], mergeRepo);
  git(['push', 'origin', 'main'], mergeRepo);
  const mergeOid = git(['rev-parse', 'HEAD'], mergeRepo);

  const ghState = getGhState(fake.stateFile);
  ghState.prs[0].state = 'MERGED';
  ghState.prs[0].mergeCommit = { oid: mergeOid };
  ghState.prs[0].headRefOid = t.head;
  setGhState(fake.stateFile, ghState);

  const res = boardOk(repo, ['done', 'T2'], env);
  assert.match(res.stdout, /integrated/);
  assert.match(res.stdout, new RegExp(mergeOid.slice(0, 8)));

  const state = loadState(repo);
  const task = state.tasks.find(x => x.id === 'T2');
  assert.equal(task.status, 'integrated');
  assert.equal(task.mergeCommit, mergeOid);
});

test('done rechaza PR abierto/no mergeado y no cambia estado', () => {
  const { root, repo } = initRepo();
  const fake = writeFakeGh(root);
  const t = setupTask(repo);
  const env = { ...envFor(fake), GH_PR_HEAD: t.head };
  boardOk(repo, ['integrate', 'T2'], env);

  const res = board(repo, ['done', 'T2'], env);
  assert.notEqual(res.status, 0);
  assert.match(res.stderr + res.stdout, /no est.+ mergeado/);
  const state = loadState(repo);
  assert.equal(state.tasks[0].status, 'in_review');
});

test('done rechaza PR cerrado no mergeado y no cambia estado', () => {
  const { root, repo } = initRepo();
  const fake = writeFakeGh(root);
  const t = setupTask(repo);
  const env = { ...envFor(fake), GH_PR_HEAD: t.head };
  boardOk(repo, ['integrate', 'T2'], env);

  const ghState = getGhState(fake.stateFile);
  ghState.prs[0].state = 'CLOSED';
  ghState.prs[0].headRefOid = t.head;
  setGhState(fake.stateFile, ghState);

  const res = board(repo, ['done', 'T2'], env);
  assert.notEqual(res.status, 0);
  assert.match(res.stderr + res.stdout, /no est.+ mergeado/);
  const state = loadState(repo);
  assert.equal(state.tasks[0].status, 'in_review');
});

test('done rechaza si el head del PR cambiÃ³ y no cambia estado', () => {
  const { root, repo } = initRepo();
  const fake = writeFakeGh(root);
  const t = setupTask(repo);
  const env = { ...envFor(fake), GH_PR_HEAD: t.head };
  boardOk(repo, ['integrate', 'T2'], env);

  const ghState = getGhState(fake.stateFile);
  ghState.prs[0].state = 'MERGED';
  ghState.prs[0].headRefOid = '1111111111111111111111111111111111111111';
  ghState.prs[0].mergeCommit = { oid: '2222222222222222222222222222222222222222' };
  setGhState(fake.stateFile, ghState);

  const res = board(repo, ['done', 'T2'], env);
  assert.notEqual(res.status, 0);
  assert.match(res.stderr + res.stdout, /cambi.+ de head/);
  const state = loadState(repo);
  assert.equal(state.tasks[0].status, 'in_review');
  assert.equal(state.tasks[0].mergeCommit, undefined);
});

test('done rechaza merge commit que no esta en origin/main', () => {
  const { root, repo, origin } = initRepo();
  const fake = writeFakeGh(root);
  const t = setupTask(repo);
  const env = { ...envFor(fake), GH_PR_HEAD: t.head };
  boardOk(repo, ['integrate', 'T2'], env);

  // merge commit existe pero solo en otra rama local, no en origin/main
  const mergeRepo = path.join(root, 'merge-clone');
  git(['clone', origin, mergeRepo], root);
  git(['config', 'user.email', 'test@example.com'], mergeRepo);
  git(['config', 'user.name', 'Test'], mergeRepo);
  git(['checkout', '-b', 'temp-merge'], mergeRepo);
  git(['merge', '--no-ff', 'origin/task/T2', '-m', 'merge pr 1'], mergeRepo);
  const mergeOid = git(['rev-parse', 'HEAD'], mergeRepo);
  // NO push a origin/main

  const ghState = getGhState(fake.stateFile);
  ghState.prs[0].state = 'MERGED';
  ghState.prs[0].mergeCommit = { oid: mergeOid };
  ghState.prs[0].headRefOid = t.head;
  setGhState(fake.stateFile, ghState);

  const res = board(repo, ['done', 'T2'], env);
  assert.notEqual(res.status, 0);
  assert.match(res.stderr + res.stdout, /no est.+ en origin\/main/);
  const state = loadState(repo);
  assert.equal(state.tasks[0].status, 'in_review');
});


test('ship emite trailer Contract derivado del contrato si falta contract_path', () => {
  const { repo } = initRepo();
  const t = setupTask(repo);
  const state = loadState(repo);
  const task = state.tasks[0];
  task.contract_path = null;
  task.feature = 'board';
  task.status = 'claimed';
  task.headSha = null;
  task.shipSha = null;
  task.diffHash = null;
  saveState(repo, state);

  write(path.join(t.worktree, 'scripts', 'board.mjs'), fs.readFileSync(path.join(t.worktree, 'scripts', 'board.mjs'), 'utf8') + '\n// ship trailer\n');
  const res = boardOk(repo, ['ship', 'T2']);
  assert.match(res.stdout, /shipped/);

  const msg = git(['log', '-1', '--format=%B'], t.worktree);
  assert.match(msg, /^Task: T2$/m);
  assert.match(msg, /^Contract: contratos\/integrate-pr\.yaml$/m);

  const after = loadState(repo).tasks[0];
  assert.equal(after.contract_path, 'contratos/integrate-pr.yaml');
  assert.equal(after.headSha, git(['rev-parse', 'HEAD'], t.worktree));
});

test('integrate falla si la evidencia verde es de otro head/diff', () => {
  const { root, repo } = initRepo();
  const fake = writeFakeGh(root);
  const t = setupTask(repo, { green: false });
  writeGreenEvidence(repo, 'T2', 'deadbee', t.diffHash);
  const res = board(repo, ['integrate', 'T2'], { ...envFor(fake), GH_PR_HEAD: t.head });
  assert.notEqual(res.status, 0);
  assert.match(res.stderr + res.stdout, /evidencia de gate verde para el head\/diff actual/);
  assert.equal(loadState(repo).tasks[0].status, 'done');
  assert.equal(getGhState(fake.stateFile).prs.length, 0);
});

test('done con PR rechaza evidencia de otro head/diff', () => {
  const { root, repo, origin } = initRepo();
  const fake = writeFakeGh(root);
  const t = setupTask(repo);
  const env = { ...envFor(fake), GH_PR_HEAD: t.head };
  boardOk(repo, ['integrate', 'T2'], env);

  const mergeRepo = path.join(root, 'merge-clone');
  git(['clone', origin, mergeRepo], root);
  git(['config', 'user.email', 'test@example.com'], mergeRepo);
  git(['config', 'user.name', 'Test'], mergeRepo);
  git(['checkout', 'main'], mergeRepo);
  git(['merge', '--no-ff', 'origin/task/T2', '-m', 'merge pr 1'], mergeRepo);
  git(['push', 'origin', 'main'], mergeRepo);
  const mergeOid = git(['rev-parse', 'HEAD'], mergeRepo);

  const ghState = getGhState(fake.stateFile);
  ghState.prs[0].state = 'MERGED';
  ghState.prs[0].headRefOid = t.head;
  ghState.prs[0].mergeCommit = { oid: mergeOid };
  setGhState(fake.stateFile, ghState);

  writeGreenEvidence(repo, 'T2', 'deadbee', t.diffHash);
  const res = board(repo, ['done', 'T2'], env);
  assert.notEqual(res.status, 0);
  assert.match(res.stderr + res.stdout, /evidencia de gate verde para el head\/diff actual/);
  const state = loadState(repo);
  assert.equal(state.tasks[0].status, 'in_review');
});

test('integrate funciona con GH_BIN en ruta con espacios y preserva argumentos (Windows .cmd)', { skip: process.platform !== 'win32' }, () => {
  const { root, repo } = initRepo();
  const fake = writeFakeGh(root);
  // Copia el fake gh a una ruta con espacios para reproducir el defecto.
  const spacedBin = path.join(root, 'Program Files (fake)', 'gh bin');
  fs.mkdirSync(spacedBin, { recursive: true });
  for (const f of fs.readdirSync(fake.binDir)) {
    fs.copyFileSync(path.join(fake.binDir, f), path.join(spacedBin, f));
  }
  const cmdPath = path.join(spacedBin, 'gh.cmd');
  const jsPath = path.join(spacedBin, 'gh-fake.cjs').replace(/\\/g, '/');
  fs.writeFileSync(cmdPath, `@echo off\r\n"${process.execPath}" "${jsPath}" %*\r\n`);

  const t = setupTask(repo);
  // usa el log/state del fake original
  const env = { ...envFor(fake), GH_BIN: cmdPath, GH_PR_HEAD: t.head };
  const res = boardOk(repo, ['integrate', 'T2'], env);
  assert.match(res.stdout, /in_review/);

  const entries = readLog(fake.log);
  const create = entries.find(e => e.args[0] === 'pr' && e.args[1] === 'create');
  assert.ok(create, 'no se registr├│ gh pr create');
  const a = create.args;
  assert.equal(a[a.indexOf('--head') + 1], 'task/T2');
  assert.equal(a[a.indexOf('--base') + 1], 'main');
  assert.equal(a[a.indexOf('--title') + 1], 'feat(board): integrate-pr');
  const bodyFile = a[a.indexOf('--body-file') + 1];
  assert.ok(bodyFile, 'falta --body-file');
  assert.equal(create.body, `Task: T2\nContract: contratos/integrate-pr.yaml\nHead: ${t.head}`);
});

test('integrate rechaza review auto-aprobada (reviewer == author) aunque head/diff coincidan', () => {
  const { root, repo } = initRepo();
  const fake = writeFakeGh(root);
  const t = setupTask(repo);
  setLatestReview(repo, { reviewer_identity: 'author-a', author_identity: 'author-a' });
  const res = board(repo, ['integrate', 'T2'], { ...envFor(fake), GH_PR_HEAD: t.head });
  assert.notEqual(res.status, 0, 'integrate aceptó reviewer == author');
  assert.match(res.stderr + res.stdout, /review aprobada|independiente|reviewer/i);
  assert.equal(getGhState(fake.stateFile).prs.length, 0);
});

test('integrate rechaza review sin reviewer_identity', () => {
  const { root, repo } = initRepo();
  const fake = writeFakeGh(root);
  const t = setupTask(repo);
  setLatestReview(repo, { reviewer_identity: '' });
  const res = board(repo, ['integrate', 'T2'], { ...envFor(fake), GH_PR_HEAD: t.head });
  assert.notEqual(res.status, 0, 'integrate aceptó review sin reviewer_identity');
  assert.match(res.stderr + res.stdout, /review aprobada|reviewer/i);
  assert.equal(getGhState(fake.stateFile).prs.length, 0);
});

test('done pre-PR rechaza evidencia verde de otro head', () => {
  const { repo } = initRepo();
  const t = setupTask(repo, { green: false });
  const state = loadState(repo);
  state.tasks[0].status = 'running';
  saveState(repo, state);
  writeGreenEvidence(repo, 'T2', 'deadbee', t.diffHash);
  const res = board(repo, ['done', 'T2']);
  assert.notEqual(res.status, 0, 'done aceptó evidencia de otro head');
  assert.match(res.stderr + res.stdout, /evidencia de gate verde para el head\/diff actual/);
  assert.equal(loadState(repo).tasks[0].status, 'running');
});

test('done pre-PR rechaza evidencia incompleta (sin head/diff_hash)', () => {
  const { repo } = initRepo();
  setupTask(repo, { green: false });
  const state = loadState(repo);
  state.tasks[0].status = 'running';
  saveState(repo, state);
  const dir = path.join(repo, '.board', 'evidence');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'T2-incomplete.json'), JSON.stringify({ ok: true, task: 'T2', at: new Date().toISOString() }));
  const res = board(repo, ['done', 'T2']);
  assert.notEqual(res.status, 0, 'done aceptó evidencia incompleta');
  assert.match(res.stderr + res.stdout, /evidencia de gate verde para el head\/diff actual/);
  assert.equal(loadState(repo).tasks[0].status, 'running');
});

test('done pre-PR rechaza tarea sin headSha/diffHash aunque exista evidencia ok', () => {
  const { repo } = initRepo();
  setupTask(repo, { green: false });
  const state = loadState(repo);
  state.tasks[0].status = 'running';
  state.tasks[0].headSha = null;
  state.tasks[0].diffHash = null;
  saveState(repo, state);
  const dir = path.join(repo, '.board', 'evidence');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'T2-nohead.json'), JSON.stringify({ ok: true, task: 'T2', at: new Date().toISOString() }));
  const res = board(repo, ['done', 'T2']);
  assert.notEqual(res.status, 0, 'done aceptó evidencia sin head/diff en tarea');
  assert.match(res.stderr + res.stdout, /evidencia de gate verde para el head\/diff actual/);
  assert.equal(loadState(repo).tasks[0].status, 'running');
});

test('done pre-PR rechaza tarea con headSha pero sin diffHash', () => {
  const { repo } = initRepo();
  const t = setupTask(repo, { green: false });
  const state = loadState(repo);
  state.tasks[0].status = 'running';
  state.tasks[0].headSha = t.head;
  state.tasks[0].diffHash = null;
  saveState(repo, state);
  writeGreenEvidence(repo, 'T2', t.head, 'some-diff');
  const res = board(repo, ['done', 'T2']);
  assert.notEqual(res.status, 0, 'done aceptó evidencia cuando falta diffHash de tarea');
  assert.match(res.stderr + res.stdout, /evidencia de gate verde para el head\/diff actual/);
  assert.equal(loadState(repo).tasks[0].status, 'running');
});
