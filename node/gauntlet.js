/** Gauntlet loops: a title's headless match server, run BY THE NODE for
 *  each match the node hosts — the litepaper's "spins up on a node when a
 *  match is requested … then it dies", for titles whose simulation is a
 *  process rather than a replayable file (Pickle Brawl's court).
 *
 *  For every placement that names this node as host and whose rulesetId
 *  has a gauntlet config, the node:
 *    1. spawns the configured command on a free local port, with the match
 *       in its environment (a per-match seat secret, the seats it will admit,
 *       its public URL, the node's loopback URL for its outcome report);
 *    2. mints one join ticket per placed player (HMAC over the seat claims,
 *       the format Pickle Brawl's court verifies at its gate);
 *    3. serves the tickets and proxies WebSocket connections for the match's
 *       room on ONE gateway port — the port the node's relay tunnel fronts
 *       and advertises as wsAddr — so every match is reachable at
 *       wss://<wsAddr>/<room> without a tunnel per process;
 *    4. ends the process when the match settles on this node, or after its
 *       time to live.
 *
 *  Paths the gateway does not know go to `upstream` (a title's own relay
 *  on this machine, e.g. Agent Fighter's), so one wsAddr serves both.
 *
 *  Config, one object per rulesetId (node.env GAUNTLETS=<id>=<json path>,…):
 *    { "command": "${node}", "args": ["…/tsx/dist/cli.mjs", "services/court/src/court.ts"],
 *      "cwd": "E:/…/PickleBrawl",
 *      "env": { "PORT": "${port}", "COURT_TICKET_SECRET": "${secret}", "COURT_PUBLIC_URL": "${publicUrl}",
 *               "LITNODE_SEATS": "${seats}", "LITNODE_URL": "${nodeUrl}", "COURT_IDENTITY": "…",
 *               "API_URL": "${gateway}/svc/pickle-brawl.api" },
 *      "portRange": [7777, 7787], "readyMs": 90000, "ttlMs": 900000, "ticketTtlMs": 600000, "settledGraceMs": 3000 }
 *
 *  ${gateway} is this gateway on loopback, so a court reaches the publisher's
 *  own services (/svc/<prefix>.<name>, node/publisher-services.js) without
 *  knowing which local port each one was given.
 *
 *  Nothing here runs title code in the node process; the child is the
 *  publisher's own server, isolated exactly as far as a process is. */
import { spawn } from 'node:child_process';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, request as httpRequest } from 'node:http';
import { connect, createServer as createTcpServer } from 'node:net';
import { createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { roomCodeFor } from '../protocol/pairing.js';
import { newNonce, verifySeat, NONCE_RE } from '../protocol/challenge.js';
import { seedFor } from '../protocol/placement.js';
import { h } from '../protocol/canonical.js';
import { LOGHEAD_SCHEME, cleanHead, verifyHead } from '../protocol/loghead.js';
import { policyOf, secretNames } from './secrets.js';

export const OPERATOR_SECRETS = ['OPERATOR_KEY', 'DEPLOYER_KEY', 'PUBLISHER_KEY', 'ADMIN_KEY'];

/** What a title's process inherits from the node's environment: the OS and runtime basics a process needs to start,
 *  nothing of the operator's. Anything else a server reads is named in its config's `env` (filled per match) or
 *  listed by name in `inheritEnv` (copied as the operator set it). Was a denylist of OPERATOR_SECRETS until 0.12.0:
 *  any other variable the operator exported (AIR_*, RPC keys, tunnel tokens) reached every server (Agent Fighter
 *  hand-back, 22 Oct). Matched case-insensitively, because Windows spells them Path, SystemRoot, windir. */
export const INHERITED_ENV = ['PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'SYSTEMDRIVE', 'COMSPEC', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'OS', 'LANG', 'LC_ALL', 'TZ', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY'];
export const inheritedEnv = (source, extra = []) => {
  const allow = new Set([...INHERITED_ENV, ...extra.map((k) => String(k).toUpperCase())]);
  for (const k of OPERATOR_SECRETS) allow.delete(k);
  return Object.fromEntries(Object.entries(source).filter(([k]) => allow.has(k.toUpperCase())));
};

const ROOM_RE = /^\/(LIT-[0-9A-F]{32})(\/ticket)?\/?$/;

/** Per-match process logs: <dir>/<rulesetId>/<matchId>.log, every stdout and stderr line of a title's process,
 *  stamped and tagged out|err. The node used to keep only the last line (for its own error messages), so a court's
 *  tick-health and settlement lines from a live match were gone (Pickle Brawl follow-up, 23 Oct 2026).
 *  Bounded twice: a file stops at `maxBytes` with a note, and a title keeps its `keep` newest files. The child's
 *  environment (which holds the seat secret) is never written; only what the process itself prints. */
export const LOG_DEFAULTS = Object.freeze({ maxBytes: 4 * 1024 * 1024, keep: 100 });
const safeName = (s) => String(s).replace(/[^\w.-]/g, '_').slice(0, 128) || '_';
export function openProcessLog(dir, rulesetId, matchId, { maxBytes = LOG_DEFAULTS.maxBytes, keep = LOG_DEFAULTS.keep, header = '' } = {}) {
  const folder = join(dir, safeName(rulesetId));
  mkdirSync(folder, { recursive: true });
  const path = join(folder, `${safeName(matchId)}.log`);
  // rotation: this title keeps its `keep` newest logs, counting the one about to be written
  try {
    const old = readdirSync(folder).filter((f) => f.endsWith('.log') && join(folder, f) !== path)
      .map((f) => { try { return { f, t: statSync(join(folder, f)).mtimeMs }; } catch { return null; } }).filter(Boolean)
      .sort((a, b) => b.t - a.t);
    for (const { f } of old.slice(Math.max(0, keep - 1))) { try { unlinkSync(join(folder, f)); } catch { /* in use or gone */ } }
  } catch { /* unreadable folder: write anyway */ }
  let out = null, bytes = 0, full = false, closed = false;
  try { out = createWriteStream(path, { flags: 'a' }); out.on('error', () => { out = null; }); } catch { out = null; }
  const put = (s) => {
    if (!out || closed || full) return;
    const n = Buffer.byteLength(s);
    if (bytes + n > maxBytes) { full = true; out.write(`${new Date().toISOString()} log| truncated at ${maxBytes} bytes; the rest of this match's output is not kept\n`); return; }
    bytes += n; out.write(s);
  };
  const carry = { out: '', err: '' };
  const line = (tag, text) => put(`${new Date().toISOString()} ${tag}| ${text}\n`);
  if (header) line('log', header);
  return {
    path,
    /** A chunk from the child's `tag` stream (out | err); a partial last line waits for the next chunk. */
    write(tag, chunk) {
      const parts = (carry[tag] + String(chunk)).split(/\r?\n/);
      carry[tag] = parts.pop();
      for (const p of parts) line(tag, p);
      if (carry[tag].length > 16_384) { line(tag, carry[tag]); carry[tag] = ''; } // a stream with no newlines still gets written
    },
    close(note = '') {
      if (closed) return;
      for (const tag of ['out', 'err']) if (carry[tag]) { line(tag, carry[tag]); carry[tag] = ''; }
      if (note) line('log', note);
      closed = true; try { out?.end(); } catch { /* gone */ }
    },
    get bytes() { return bytes; },
    get truncated() { return full; },
  };
}

/** PB-compatible join ticket: base64url(claims JSON) '.' base64url(HMAC-SHA256(payload, secret)). */
export const mintTicket = (claims, secret) => { const payload = Buffer.from(JSON.stringify(claims)).toString('base64url'); return `${payload}.${createHmac('sha256', secret).update(payload).digest('base64url')}`; };
export const verifyTicket = (ticket, secret) => {
  const dot = ticket.indexOf('.');
  if (dot <= 0) return null;
  const payload = ticket.slice(0, dot);
  if (createHmac('sha256', secret).update(payload).digest('base64url') !== ticket.slice(dot + 1)) return null;
  try { return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')); } catch { return null; }
};

/** Seats for 2 (singles: one per team) or 4 (doubles: two per team) placed players, in placement order. */
export const seatsFor = (participants) => {
  const n = participants.length;
  const mode = n <= 2 ? 'singles' : 'doubles';
  const per = n <= 2 ? 1 : 2;
  return { mode, seats: participants.map((sub, i) => ({ sub, team: Math.floor(i / per) % 2, slot: i % per })) };
};

/** What is wrong with the seats a publisher names for a direct start, or null: one seat per side in singles;
 *  one or two per side in doubles (two humans with NPC partners is a doubles match); every sub and every
 *  (team, slot) once; both sides seated. */
export const directSeatsProblem = (format, seats) => {
  if (format !== 'singles' && format !== 'doubles') return 'mode must be singles or doubles';
  if (!Array.isArray(seats)) return 'seats must be an array';
  if (format === 'singles' ? seats.length !== 2 : seats.length !== 2 && seats.length !== 4) return `${format} takes ${format === 'singles' ? '2' : '2 or 4'} seats`;
  const subs = new Set(), places = new Set();
  for (const s of seats) {
    if (typeof s?.sub !== 'string' || s.sub.length < 1 || s.sub.length > 256) return 'every seat needs a sub (1-256 characters)';
    if ((s.team !== 0 && s.team !== 1) || (s.slot !== 0 && s.slot !== 1) || (format === 'singles' && s.slot !== 0)) return 'every seat needs a team (0|1) and a slot (0|1; 0 in singles)';
    if (subs.has(s.sub) || places.has(`${s.team}${s.slot}`)) return 'a sub or a (team, slot) appears twice';
    subs.add(s.sub); places.add(`${s.team}${s.slot}`);
  }
  if (!seats.some((s) => s.team === 0) || !seats.some((s) => s.team === 1)) return 'both teams need a seat';
  return null;
};

/** Load GAUNTLETS=<rulesetId>=<path>[,…] into { rulesetId: config }. */
export function loadGauntletConfigs(spec, { root = process.cwd() } = {}) {
  const out = {};
  for (const part of String(spec ?? '').split(',').map((s) => s.trim()).filter(Boolean)) {
    const eq = part.indexOf('=');
    if (eq < 0) throw new Error(`GAUNTLETS: expected <rulesetId>=<path>, got "${part}"`);
    const rid = part.slice(0, eq).trim(), file = part.slice(eq + 1).trim();
    const path = file.startsWith('/') || /^[A-Za-z]:/.test(file) ? file : `${root}/${file}`;
    if (!existsSync(path)) throw new Error(`GAUNTLETS: ${rid}: ${path} not found`);
    const cfg = JSON.parse(readFileSync(path, 'utf8'));
    if (!cfg.command) throw new Error(`GAUNTLETS: ${rid}: "command" required`);
    out[rid] = { cwd: root, env: {}, portRange: [7777, 7787], readyMs: 90_000, ttlMs: 15 * 60_000, ticketTtlMs: 10 * 60_000, settledGraceMs: 3000, args: [], ...cfg };
  }
  return out;
}

const portFree = (port) => new Promise((res) => { const s = createTcpServer(); s.once('error', () => res(false)); s.listen(port, '127.0.0.1', () => s.close(() => res(true))); });
const canConnect = (port) => new Promise((res) => { const s = connect(port, '127.0.0.1'); s.once('connect', () => { s.destroy(); res(true); }); s.once('error', () => res(false)); });

export function createGauntlets({ configs = {}, port = null, host = '0.0.0.0', upstream = null, nodeUrl, wsAddr = () => null, nodeId = null, log = () => {}, emit = () => {}, spawnImpl = spawn, services = null, logs = null, secretsPolicy = 'warn' }) {
  const policy = policyOf(secretsPolicy);
  const warned = new Set(); // rulesetIds whose secret-shaped env was already logged
  // logs: { dir, maxBytes?, keep? } — where each match's process output is kept (openProcessLog); null keeps none
  const active = new Map();   // matchId → run
  const rooms = new Map();    // room → run
  const used = new Set();
  let server = null, actualPort = null;
  const sockets = new Set();  // proxied (upgraded) sockets: server.close() does not track these

  const publicWs = (room) => { const w = wsAddr(); return `${w ?? `ws://127.0.0.1:${actualPort}`}/${room}`; };
  const fill = (v, vars) => String(v).replace(/\$\{(\w+)\}/g, (_, k) => (k in vars ? String(vars[k]) : `\${${k}}`));

  const allocPort = async ([lo, hi]) => { for (let p = lo; p <= hi; p++) if (!used.has(p) && (await portFree(p))) { used.add(p); return p; } throw new Error(`no free port in ${lo}-${hi}`); };

  /** Start a gauntlet for a placement this node hosts - or, with `direct`, for a match a publisher formed
   *  itself (startDirect: explicit seats and format, no placement). Idempotent per matchId. */
  const start = async ({ matchId, rulesetId, participants, mode: placedMode = null, beacon = null, buildHash = null, seats: named = null, format = null, direct = false, owner = null }) => {
    const cfg = configs[rulesetId];
    if (!cfg || active.has(matchId)) return active.get(matchId) ?? null;
    const room = roomCodeFor(matchId);
    const { mode, seats } = named ? { mode: format, seats: named } : seatsFor(participants);
    const secret = randomBytes(32).toString('hex');
    const run = { matchId, rulesetId, room, mode, placedMode, seats, secret, direct, owner, port: null, pid: null, state: 'starting', startedAt: Date.now(), exitCode: null, lastError: null, tickets: {}, timer: null, child: null };
    active.set(matchId, run); rooms.set(room, run);
    try {
      run.port = await allocPort(cfg.portRange);
      // The match seed is the placement's, H(beacon, matchId): the one a witness replays with, so the server
      // never picks it (node/settle.js bind). No beacon (a direct start): the seed settle uses for unplaced matches.
      const seed = beacon != null ? seedFor(beacon, matchId) : h('seed', matchId);
      // ${stateDir}: a per-title directory on this node a server may keep a key or a cache in across matches
      // (a bundle fetched by hash, node/server-bundle.js, has no checkout to keep them in). Created on first use.
      if (cfg.stateDir) mkdirSync(cfg.stateDir, { recursive: true });
      const vars = { port: run.port, secret, publicUrl: publicWs(room), seats: JSON.stringify(seats), matchId, room, nodeUrl, gateway: `http://127.0.0.1:${actualPort}`, mode, placedMode: placedMode ?? 'casual', rulesetId, node: process.execPath, seed, buildHash: buildHash ?? '', stateDir: cfg.stateDir ?? '' };
      // The node's environment never reaches a title's process beyond the allowlist (same rule as publisher
      // services); a config that needs a value names it in `env` or `inheritEnv`. Operator keys never pass.
      const inherited = inheritedEnv(process.env, cfg.inheritEnv ?? []);
      // Secrets (node/secrets.js): a value the node fills with this run's ${secret} is minted here and allowed;
      // anything else secret-shaped came from the operator's env or the config and is a publisher's secret.
      const perRun = Object.entries(cfg.env).filter(([, v]) => String(v).includes('${secret}')).map(([k]) => k);
      const found = secretNames({ ...inherited, ...cfg.env }, { except: perRun });
      if (found.length && policy === 'strict') throw new Error(`not started: its environment carries ${found.join(', ')} (SECRETS_POLICY=strict: a node holds no publisher secret)`);
      if (found.length && !warned.has(rulesetId)) { warned.add(rulesetId); log(`gauntlet ${rulesetId}: WARNING its environment carries secret-shaped names ${found.join(', ')}; Season 0 (SECRETS_POLICY=strict) will refuse to start it`); }
      const env = { ...inherited, ...Object.fromEntries(Object.entries(cfg.env).map(([k, v]) => [k, fill(v, vars)])), GAUNTLET_MATCH_ID: matchId, GAUNTLET_ROOM: room, GAUNTLET_PORT: String(run.port), GAUNTLET_SECRET: secret, GAUNTLET_SEATS: vars.seats, GAUNTLET_PUBLIC_URL: vars.publicUrl, GAUNTLET_NODE_URL: nodeUrl, GAUNTLET_MODE: mode, GAUNTLET_PLACED_MODE: vars.placedMode, GAUNTLET_SEED: seed, GAUNTLET_BUILD: vars.buildHash, GAUNTLET_RULESET: rulesetId, ...(cfg.stateDir ? { GAUNTLET_STATE_DIR: cfg.stateDir } : {}), ...(cfg.bundle ? { GAUNTLET_SERVER: cfg.bundle } : {}) };
      const child = spawnImpl(fill(cfg.command, vars), cfg.args.map((a) => fill(a, vars)), { cwd: cfg.cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      run.child = child; run.pid = child.pid ?? null;
      if (logs?.dir) {
        try { run.log = openProcessLog(logs.dir, rulesetId, matchId, { maxBytes: logs.maxBytes, keep: logs.keep, header: `${rulesetId} ${matchId} · ${direct ? 'direct' : 'placed'} ${mode} · ${seats.length} seats · port ${run.port} · pid ${run.pid ?? '?'}${cfg.bundle ? ` · server ${String(cfg.bundle).split(/[\\/]/).pop()}` : ''}` }); }
        catch (e) { log(`gauntlet ${rulesetId} ${matchId.slice(0, 12)}: no process log (${e.message})`); }
      }
      const tail = (tag) => (d) => { const line = String(d).trim().split('\n').pop(); if (line) run.lastLine = line.slice(0, 200); run.log?.write(tag, d); };
      child.stdout?.on('data', tail('out')); child.stderr?.on('data', tail('err'));
      child.on('error', (e) => { run.lastError = e.message; run.state = 'failed'; run.log?.close(`spawn error: ${e.message}`); log(`gauntlet ${rulesetId} ${matchId.slice(0, 12)}: ${e.message}`); });
      child.on('exit', (code, signal) => { run.exitCode = code; run.log?.close(`exited ${code ?? signal ?? '?'}${run.state === 'stopped' ? ' (stopped by the node)' : ''}`); if (run.state !== 'stopped') { run.state = code === 0 ? 'exited' : 'failed'; emit('gauntlet', { matchId, rulesetId, state: run.state, code }); } used.delete(run.port); rooms.delete(room); clearTimeout(run.timer); });
      const exp = Date.now() + cfg.ticketTtlMs;
      for (const s of seats) run.tickets[s.sub] = { ticket: mintTicket({ sub: s.sub, matchId, team: s.team, slot: s.slot, mode, exp, ...(s.key ? { key: s.key } : {}) }, secret), team: s.team, slot: s.slot, exp };
      const t0 = Date.now();
      while (Date.now() - t0 < cfg.readyMs && run.state === 'starting') { if (await canConnect(run.port)) break; await new Promise((r) => setTimeout(r, 250)); }
      if (run.state !== 'starting') throw new Error(run.lastError ?? `process ended before listening (${run.lastLine ?? 'no output'})`);
      if (!(await canConnect(run.port))) { child.kill(); throw new Error(`not listening on ${run.port} after ${cfg.readyMs} ms (${run.lastLine ?? 'no output'})`); }
      run.state = 'up';
      run.timer = setTimeout(() => stop(matchId, 'ttl'), cfg.ttlMs);
      run.timer.unref?.();
      log(`gauntlet ${rulesetId} ${matchId.slice(0, 12)}: up on :${run.port} as ${vars.publicUrl} (${mode}, ${seats.length} seats, pid ${run.pid})`);
      emit('gauntlet', { matchId, rulesetId, state: 'up', port: run.port, room, publicUrl: vars.publicUrl, seats: seats.length });
      return run;
    } catch (e) {
      run.state = 'failed'; run.lastError = e.message;
      log(`gauntlet ${rulesetId} ${matchId.slice(0, 12)}: failed — ${e.message}`);
      emit('gauntlet', { matchId, rulesetId, state: 'failed', error: e.message });
      if (run.port) used.delete(run.port);
      rooms.delete(room);
      return run;
    }
  };

  /**
   * A court for a match the PUBLISHER formed (a friends' lobby, a queue of its own): node/litnode.js
   * POST /gauntlet/start, called on this machine by a publisher service holding the bundle's token.
   * No placement, so no beacon (the unplaced seed) and no player keys: the run's per-match secret goes
   * back to the publisher, which mints its own players' tickets with it - each secret opens this one
   * court. Repeating a start with the same seats is answered with the same run; other seats are refused.
   * Direct runs are capped per title (maxDirect, default half the port range) so placements keep ports.
   */
  const startDirect = async ({ rulesetId, matchId, format, seats, owner }) => {
    const cfg = configs[rulesetId];
    if (!cfg) return { code: 404, error: `this node runs no gauntlet for ${rulesetId}` };
    if (!/^[0-9a-f]{64}$/.test(matchId ?? '')) return { code: 400, error: 'matchId must be 64 lowercase hex characters' };
    const problem = directSeatsProblem(format, seats);
    if (problem) return { code: 400, error: problem };
    // `key` (64 hex) passes through when the publisher's matchmaker proved it for the seat (Pickle Brawl: the AIR
    // account's PlayerProfile holds this browser key), so LITNODE_SEATS and the tickets name the same seat.
    const want = seats.map((s) => ({ sub: s.sub, team: s.team, slot: s.slot, ...(/^[0-9a-f]{64}$/.test(s.key ?? '') ? { key: s.key } : {}) }));
    const key = (list) => list.map((s) => `${s.team}${s.slot}:${s.sub}:${s.key ?? ''}`).sort().join('|');
    const existing = active.get(matchId);
    if (existing) {
      if (!existing.direct || existing.owner !== owner || existing.mode !== format || key(existing.seats) !== key(want)) return { code: 409, error: 'that matchId is already running with other seats' };
      return { run: existing };
    }
    const max = cfg.maxDirect ?? Math.max(1, Math.floor((cfg.portRange[1] - cfg.portRange[0] + 1) / 2));
    // Live runs only: a court that exited or never came up holds no port, and must not hold a slot.
    if ([...active.values()].filter((r) => r.direct && r.rulesetId === rulesetId && (r.state === 'starting' || r.state === 'up')).length >= max) return { code: 429, error: `at most ${max} direct ${rulesetId} matches at once on this node` };
    return { run: await start({ matchId, rulesetId, participants: want.map((s) => s.sub), seats: want, format, direct: true, owner }) };
  };

  const stop = (matchId, why = 'stopped') => {
    const run = active.get(matchId);
    if (!run) return false;
    clearTimeout(run.timer);
    if (run.state === 'up' || run.state === 'starting') { run.state = 'stopped'; try { run.child?.kill(); } catch { /* already gone */ } log(`gauntlet ${run.rulesetId} ${matchId.slice(0, 12)}: ${why}`); emit('gauntlet', { matchId, rulesetId: run.rulesetId, state: 'stopped', why }); }
    if (run.port) used.delete(run.port);
    rooms.delete(run.room);
    active.delete(matchId);
    return true;
  };

  // --------------------------------------------------------------- gateway
  const json = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json', 'access-control-allow-origin': '*' }); res.end(JSON.stringify(body)); };
  /** /svc/<prefix>.<name>/rest → the publisher service (node/publisher-services.js) on its local port. */
  const SVC_RE = /^\/svc\/([a-z0-9][a-z0-9-]*\.[a-z0-9][a-z0-9-]*)(\/.*)?$/;
  const proxyHttp = (req, res, port, path, targetHost = '127.0.0.1') => {
    const headers = { ...req.headers, host: `${targetHost}:${port}`, 'x-forwarded-host': req.headers.host ?? '', 'x-forwarded-proto': req.headers['x-forwarded-proto'] ?? (wsAddr()?.startsWith('wss:') ? 'https' : 'http') };
    const up = httpRequest({ host: targetHost, port, method: req.method, path, headers }, (r) => { res.writeHead(r.statusCode ?? 502, r.headers); r.pipe(res); });
    up.on('error', (e) => { if (!res.headersSent) json(res, 502, { error: `service unreachable: ${e.message}` }); else res.destroy(); });
    req.pipe(up);
  };
  const handle = (req, res) => {
    const url = new URL(req.url, 'http://x');
    // The gateway's own status. With an upstream relay behind it, '/' and '/health' are the RELAY's
    // (Agent Fighter's relay serves its whole HTTP API on this origin), so the gateway answers only
    // at /gateway; alone, it answers at all three.
    if (url.pathname === '/gateway' || (!upstream && (url.pathname === '/health' || url.pathname === '/'))) return json(res, 200, status());
    if (url.pathname === '/svc' || url.pathname === '/svc/') return json(res, 200, { services: services?.status() ?? [] });
    const sv = SVC_RE.exec(url.pathname);
    if (sv) {
      const target = services?.route(sv[1]);
      if (!target) return json(res, services?.names().includes(sv[1]) ? 503 : 404, { error: services?.names().includes(sv[1]) ? `service ${sv[1]} is not up` : `no service ${sv[1]} on this node` });
      return proxyHttp(req, res, target.port, `${sv[2] || '/'}${url.search}`);
    }
    const m = ROOM_RE.exec(url.pathname);
    // Everything else belongs to the title relay behind the gateway, HTTP included.
    if (!m && upstream) { const u = new URL(upstream); return proxyHttp(req, res, Number(u.port || 80), `${url.pathname}${url.search}`, u.hostname); }
    if (!m) return json(res, 404, { error: 'unknown room' });
    const run = rooms.get(m[1]);
    if (!run) return json(res, 404, { error: 'no gauntlet for this room (not placed here, ended, or timed out)' });
    if (m[2]) return void claimSeat(run, url).then(([code, body]) => json(res, code, body), (e) => json(res, 500, { error: e.message }));
    json(res, 200, { room: run.room, matchId: run.matchId, state: run.state, mode: run.mode, seats: run.seats.length, ws: publicWs(run.room) });
  };
  /** A seat's ticket, only to the placed player's key (protocol/challenge.js SEAT_TAG): the first ask gets a
   *  one-time nonce (401), the second carries the player's signature over it. Match ids and participants are
   *  public; before this, naming a placed player's key was enough to take their seat. */
  const SEAT_CHALLENGE_MS = 60_000;
  const claimSeat = async (run, url) => {
    // A direct run's seats belong to the publisher's players, who get their tickets from the publisher;
    // its subs are account ids, never listed here.
    if (run.direct) return [403, { error: 'this match was started by its publisher: your seat comes from it' }];
    const player = url.searchParams.get('player') ?? '';
    const t = run.tickets[player];
    if (!t) return [403, { error: 'not a placed player of this match', seats: run.seats.map((s) => s.sub) }];
    const nonce = url.searchParams.get('nonce'), sig = url.searchParams.get('sig');
    const now = Date.now();
    run.challenges ??= new Map();
    for (const [n, c] of run.challenges) if (c.exp < now) run.challenges.delete(n);
    if (!nonce || !sig) {
      if (run.challenges.size >= 64) return [429, { error: 'too many open seat challenges for this match' }];
      const fresh = newNonce();
      run.challenges.set(fresh, { player, exp: now + SEAT_CHALLENGE_MS });
      return [401, { error: 'sign the seat challenge with the player key', challenge: { matchId: run.matchId, room: run.room, player, nonce: fresh }, tag: 'seat', exp: now + SEAT_CHALLENGE_MS }];
    }
    const c = NONCE_RE.test(nonce) ? run.challenges.get(nonce) : null;
    if (!c || c.player !== player) return [403, { error: 'unknown or expired seat challenge: ask again' }];
    run.challenges.delete(nonce); // one use, whatever the outcome
    if (!/^[0-9a-f]{128}$/.test(sig) || !(await verifySeat({ matchId: run.matchId, room: run.room, player, nonce }, sig).catch(() => false))) return [403, { error: 'seat signature does not verify for this player' }];
    return [200, { ticket: t.ticket, ws: publicWs(run.room), matchId: run.matchId, rulesetId: run.rulesetId, mode: run.mode, team: t.team, slot: t.slot, exp: t.exp, state: run.state }];
  };
  /** Raw WebSocket proxy: replay the client's upgrade request to the target with the path
   *  rewritten to '/', then pipe bytes both ways. Protocol-agnostic. */
  const proxyUpgrade = (req, socket, head, target) => {
    const up = connect(target.port, target.host ?? '127.0.0.1');
    sockets.add(socket); sockets.add(up);
    up.once('connect', () => {
      const lines = [`GET ${target.path ?? '/'} HTTP/1.1`];
      for (const [k, v] of Object.entries(req.headers)) if (k !== 'host') lines.push(`${k}: ${Array.isArray(v) ? v.join(', ') : v}`);
      lines.push(`host: ${target.host ?? '127.0.0.1'}:${target.port}`, '', '');
      up.write(lines.join('\r\n'));
      if (head?.length) up.write(head);
      socket.pipe(up); up.pipe(socket);
    });
    const drop = () => { sockets.delete(socket); sockets.delete(up); try { socket.destroy(); } catch {} try { up.destroy(); } catch {} };
    up.on('error', drop); socket.on('error', drop); up.on('close', drop); socket.on('close', drop);
  };
  const onUpgrade = (req, socket, head) => {
    const sv = SVC_RE.exec(new URL(req.url, 'http://x').pathname);
    if (sv) {
      const target = services?.route(sv[1]);
      if (target) return proxyUpgrade(req, socket, head, { port: target.port, path: `${sv[2] || '/'}${new URL(req.url, 'http://x').search}` });
      socket.write('HTTP/1.1 404 Not Found\r\nconnection: close\r\n\r\n'); socket.destroy(); return;
    }
    const m = ROOM_RE.exec(new URL(req.url, 'http://x').pathname);
    const run = m ? rooms.get(m[1]) : null;
    if (run && run.state === 'up') return proxyUpgrade(req, socket, head, { port: run.port });
    if (upstream) { const u = new URL(upstream); return proxyUpgrade(req, socket, head, { host: u.hostname, port: Number(u.port || 80), path: req.url }); }
    // No upstream relay: the gateway IS this node's relay. The node verifies its relay tunnel by
    // opening a WebSocket at the root (node/litnode.js relayCheck) and advertises wsAddr only when
    // one opens, so answer that probe here, or a node hosting only gauntlet titles is never
    // reachable. Accept, then close normally (1000).
    const key = req.headers['sec-websocket-key'];
    const path = new URL(req.url, 'http://x').pathname;
    if (!m && key && (path === '/' || path === '/health')) {
      const accept = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
      socket.on('error', () => {});
      sockets.add(socket); socket.on('close', () => sockets.delete(socket));
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
      socket.end(Buffer.from([0x88, 0x02, 0x03, 0xe8]));
      setTimeout(() => socket.destroy(), 1000).unref?.(); // a client that never closes its half does not hold the gateway open
      return;
    }
    socket.write('HTTP/1.1 404 Not Found\r\nconnection: close\r\n\r\n'); socket.destroy();
  };

  const listen = () => new Promise((res, rej) => {
    if (!port && port !== 0) return res(null);
    server = createServer(handle);
    server.on('upgrade', onUpgrade);
    server.once('error', rej);
    server.listen(port, host, () => { actualPort = server.address().port; log(`gauntlet gateway on :${actualPort}${upstream ? ` (unknown rooms → ${upstream})` : ''}: ${Object.keys(configs).join(', ') || 'no titles configured'}`); res(actualPort); });
  });

  const status = () => ({ port: actualPort, upstream, titles: Object.keys(configs), bundles: Object.fromEntries(Object.entries(configs).filter(([, c]) => c.bundle).map(([rid, c]) => [rid, c.bundle])), services: services?.status() ?? [], active: [...active.values()].map((r) => ({ matchId: r.matchId, rulesetId: r.rulesetId, room: r.room, state: r.state, mode: r.mode, seats: r.seats.length, direct: !!r.direct, port: r.port, pid: r.pid, since: new Date(r.startedAt).toISOString(), lastError: r.lastError, exitCode: r.exitCode, log: r.log?.path ?? null })), logs: logs?.dir ?? null });

  /** Signed log heads (protocol/loghead.js): the match server posts its running head here, the arcade shell of each
   *  placed seat fetches the latest and posts the player's signature, and settlement takes what the seats signed.
   *  Placed runs only: a direct run's seats are the publisher's account ids, not keys a shell signs with. */
  const HEADS_KEPT = 256;
  /** The server's head, authenticated by the run's own secret (the server's environment holds it; nobody else does). */
  const postHead = (matchId, secret, body) => {
    const run = active.get(matchId);
    if (!run) return [404, { error: 'no gauntlet for this match on this node' }];
    if (run.direct) return [409, { error: 'a direct run takes no heads: its seats sign nothing here' }];
    const given = Buffer.from(String(secret ?? ''));
    const want = Buffer.from(run.secret);
    if (given.length !== want.length || !timingSafeEqual(given, want)) return [403, { error: 'not this match\'s server' }];
    let head;
    try { head = cleanHead(body); } catch (e) { return [400, { error: e.message }]; }
    run.heads ??= new Map();
    const last = run.lastHead;
    if (last && head.n < last.n) return [409, { error: `head ${head.n} is behind the last one (${last.n})` }];
    if (last && head.n === last.n && head.head !== last.head) return [409, { error: `a different head for record ${head.n}` }];
    run.heads.set(head.n, head.head);
    while (run.heads.size > HEADS_KEPT) run.heads.delete(run.heads.keys().next().value);
    run.lastHead = head;
    return [200, { ok: true, n: head.n }];
  };
  /** What a shell signs: the latest head, and how far each seat has signed. */
  const headOf = (matchId) => {
    const run = active.get(matchId);
    if (!run || run.direct || !run.lastHead) return null;
    const signed = Object.fromEntries(Object.entries(run.seatHeads ?? {}).map(([seat, s]) => [seat, s.n]));
    return { matchId, ...run.lastHead, signed };
  };
  /** A seat's signature over a head this run's server posted. Kept when it reaches further than the seat's last. */
  const seatHead = async (matchId, body) => {
    const run = active.get(matchId);
    if (!run || run.direct) return [404, { error: 'no placed gauntlet for this match on this node' }];
    const seat = body?.seat;
    if (!run.tickets[seat]) return [403, { error: 'not a placed seat of this match' }];
    let head;
    try { head = cleanHead(body); } catch (e) { return [400, { error: e.message }]; }
    if (run.heads?.get(head.n) !== head.head) return [409, { error: `record ${head.n} has no such head here (or it is too old: sign the latest)` }];
    if (!/^[0-9a-f]{128}$/.test(body.sig ?? '') || !(await verifyHead({ matchId, seat, ...head }, body.sig).catch(() => false))) return [403, { error: 'the head signature does not verify for this seat' }];
    run.seatHeads ??= {};
    const had = run.seatHeads[seat];
    if (!had || head.n > had.n) run.seatHeads[seat] = { n: head.n, head: head.head, sig: body.sig };
    return [200, { ok: true, n: run.seatHeads[seat].n }];
  };
  /** The heads to settle with: { scheme, seats } (protocol/loghead.js cleanHeads), or null when no seat signed. */
  const headsFor = (matchId) => {
    const run = active.get(matchId);
    const seats = run?.seatHeads ?? {};
    return Object.keys(seats).length ? { scheme: LOGHEAD_SCHEME, seats: structuredClone(seats) } : null;
  };

  /** Hooks the node calls. A placement is ours when it names this node as host. */
  const onPlaced = (d) => { if (configs[d.rulesetId] && (!nodeId || d.host === nodeId)) start({ matchId: d.matchId, rulesetId: d.rulesetId, participants: d.participants, mode: d.mode ?? null, beacon: d.beacon ?? null, buildHash: d.buildHash ?? null }).catch(() => {}); };
  // The settlement answer is still on its way back to the court when this
  // fires; give the process a moment to receive it and tell its players
  // before it is ended (settledGraceMs, default 3 s).
  const onSettled = (matchId) => { const run = active.get(matchId); if (!run || run.ending) return; run.ending = true; const grace = configs[run.rulesetId]?.settledGraceMs ?? 3000; setTimeout(() => stop(matchId, 'settled'), grace).unref?.(); };
  const stopAll = async () => { for (const id of [...active.keys()]) stop(id, 'node stopping'); for (const s of sockets) { try { s.destroy(); } catch {} } sockets.clear(); if (server) { server.closeAllConnections?.(); await new Promise((r) => server.close(r)); server = null; } };

  return { listen, start, startDirect, stop, onPlaced, onSettled, status, stopAll, publicWs, postHead, headOf, seatHead, headsFor, get port() { return actualPort; }, active, rooms };
}
