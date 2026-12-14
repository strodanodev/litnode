/** Settlement: ledger in, co-signed delta out, tables and the hour's tree
 *  derived from the delta set. BUILD-SPEC v0.2 §6, §9, §11 — repaired after
 *  the build audit (findings 2, 3, 4, 5).
 *
 *  A submission is:
 *    { matchId, rulesetId, buildHash?, mode, participants: [p0, p1],
 *      entries: [{k, inputs:[a, b]}], signatures?: {playerId: sig},
 *      relay?: { id, sig },                       // an authenticated relay's word (RELAY_TAG)
 *      hydration: { agents?: {playerId: agent}, pin?, bundles?, bounds? },
 *      expected?: { hash, winner, rounds, endTick } }   // the relay's own record, cross-checked
 *  or, for an attested title:
 *    { kind: 'attested', matchId, rulesetId, mode, participants, teams, report, attestor: { id, sig } }
 *
 *  What settles, and how it is labelled:
 *
 *   PLACED     the mesh computed a signed placement descriptor for matchId
 *              (node/litnode.js matchBook). Ranked REQUIRES it, and the
 *              submission is bound to it: participants, ruleset, build, mode,
 *              seed = H(beacon, matchId), host = this node, protocol version.
 *              Unplaced casual submissions settle labelled `placed: false`
 *              and never reach official standings.
 *   COMPLETE   a replayable match must end (done() true, or the title's
 *              maxTicks reached); an empty log is not a match. Ranked with an
 *              unfinished log is refused.
 *   attestation — what backs the result, never more than it is:
 *     'players'   both players signed the chain head (verified at intake AND
 *                 again by every witness)
 *     'relay'     a relay key this host trusts (RELAY_KEYS, advertised in its
 *                 heartbeat) signed the log head and its recorded result
 *                 matched our replay. `expected` alone proves nothing.
 *     'host'      only this node's word — casual only
 *     'attested'  an authorized court (title manifest `attestors` or the
 *                 node's COURTS) signed the outcome report
 *   HYDRATION  characters come from the registry at the placement's block
 *              when a registry is configured (`hydrationSource: 'registry'`),
 *              and the player key's profile owner must own or control the
 *              token. Submission-supplied stats are `fixture` — allowed in
 *              casual, refused in ranked when a registry exists, always
 *              labelled.
 *
 *  Every settled result carries a `resultHash` over the complete outcome
 *  (protocol/result.js). A witness recomputes EVERY field itself, from the
 *  ledger, the descriptor, its own registry reads and its own sandboxed
 *  replay, and signs only `{ matchId, resultHash }` when its commitment is
 *  byte-identical; otherwise it files a signed dispute. Official standings
 *  take ranked, placed, verified results (protocol/result.js verification).
 *
 *  Title code never runs in this process: replays and report validation go
 *  through node/sandbox.js. */
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { canonical, h } from '../protocol/canonical.js';
import { sign, verify } from '../protocol/keys.js';
import { chainHead, verifyLedger } from '../protocol/log.js';
import { checkHeads } from '../protocol/loghead.js';
import { hydrationManifest, agent as makeAgent } from '../protocol/erc6699.js';
import { mayPlay } from '../protocol/registry.js';
import { derive } from '../protocol/derive.js';
import { applyProfiles } from '../protocol/profile.js';
import { buildTree, leafOf, proofFor, proposeCalldata, hourOf, freezeAt, anchorRoot, withStatsStep, withResultsStep } from '../protocol/epoch.js';
import { resultHash as commit, cosignBody, verification, isOfficial, proofOf } from '../protocol/result.js';
import { cleanStats, schemaOf, localSeason } from '../protocol/stats.js';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { PROTOCOL_VERSION } from '../protocol/version.js';
import { matchIdBytes32 } from '../protocol/matchbook.js';
import { matchIdFor } from '../protocol/pairing.js';
import { writeAtomic, readJsonOr } from './atomic.js';
import { disputeHash } from './verifier.js';

export const COSIGN_TAG = 'cosign';
export const DISPUTE_TAG = 'dispute';
export const HOST_TAG = 'delta';
/** What an attested title's court signs: { matchId, rulesetId, report }. */
export const ATTEST_TAG = 'attest';
/** What a relay signs: { matchId, head, ticks, expected }. */
export const RELAY_TAG = 'relay';
/** A placement descriptor's commitment: the fields settlement binds to. */
export const descriptorHash = (d) => h('descriptor', {
  matchId: d.matchId, rulesetId: d.rulesetId, mode: d.mode, participants: d.participants, buildHash: d.buildHash ?? null,
  host: d.host, witness: d.witness ?? null, beacon: d.beacon, beaconBlock: d.beaconBlock ?? null, bucket: d.bucket, protocol: d.protocol ?? null, snapshotRoot: d.snapshotRoot,
});
const isKey = (k) => typeof k === 'string' && /^[0-9a-f]{64}$/.test(k);
const isHex64 = (x) => typeof x === 'string' && /^[0-9a-f]{64}$/.test(x);

/** Settlement v4: the largest log an attested envelope may carry (decoded bytes). */
export const MAX_LOG_BYTES = 512 * 1024;
export const sha256Bytes = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** `report.commitments` (settlement v4), checked the same way on host and witness. null when absent (a v3 court). */
export function commitmentsOf(report) {
  const c = report?.commitments;
  if (c == null) return null;
  if (typeof c !== 'object' || Array.isArray(c)) throw new Error('report.commitments must be an object');
  const str = (v, max, name) => { if (v == null) return null; if (typeof v !== 'string' || !v.length || v.length > max) throw new Error(`report.commitments.${name} must be a string of at most ${max} characters, or null`); return v; };
  const hex = (v, name) => { if (v == null) return null; if (!isHex64(v)) throw new Error(`report.commitments.${name} must be 64 lowercase hex characters, or null`); return v; };
  return { logFormat: str(c.logFormat, 64, 'logFormat'), inputsHash: hex(c.inputsHash, 'inputsHash'), finalHash: str(c.finalHash, 128, 'finalHash'), verifierHash: hex(c.verifierHash, 'verifierHash') };
}

/** Decode an envelope's `log` (base64 of the exact bytes); strict: canonical base64, the cap enforced. */
export function decodeLog(b64) {
  if (typeof b64 !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) throw new Error('log must be base64');
  if (Math.floor(b64.length / 4) * 3 > MAX_LOG_BYTES + 3) throw new Error(`log exceeds ${MAX_LOG_BYTES} bytes`);
  const bytes = Buffer.from(b64, 'base64');
  if (bytes.toString('base64') !== b64) throw new Error('log is not canonical base64');
  if (bytes.length > MAX_LOG_BYTES) throw new Error(`log exceeds ${MAX_LOG_BYTES} bytes`);
  return bytes;
}
const sameSet = (a, b) => a.length === b.length && [...a].sort().every((x, i) => x === [...b].sort()[i]);

export function createSettlement({
  dataDir, nodeId, identity, loaded, builds = new Map(), sandbox, log = () => {},
  descriptorFor = () => null,          // matchId → { descriptor, envelope } | null (this node's frozen placement)
  verifyDescriptor = async () => null, // envelope → descriptor | null (signature valid, signer bonded) — the witness path
  registry = null,                     // { configured, readAgent(tokenId, block), profile(playerKey) } | null
  courts = {},                         // rulesetId → [court pubkeys] the operator authorizes (in addition to the manifest's)
  relayKeys = [],                      // relay pubkeys THIS host accepts
  hostRelayKeys = () => [],            // hostId → relay pubkeys that host advertised (witness path)
  onSettled = null,                    // (delta, storedLedger) → after a RANKED, PLACED result settled here (MatchBook.settle)
  chatStamp = null,                    // () → this node's chat ring at settle time (docs/NODE-CHAT.md §2.5); stored as ledger `meta.chat`, outside the result
  verifierActive = async () => false,  // (rulesetId, verifierHash) → that verifier bundle is registered and active for the title (TitleRegistry, or VERIFIERS)
  verifyAttested = null,               // (delta, ledger, logs) → null | { ok, reason, fields, finalHash } — the verifier runner (node/verifier.js check), witness side
}) {
  if (!sandbox) throw new Error('settlement needs the title sandbox');
  /** The build a submission names, or the current one when it names none. */
  const buildFor = (sub) => {
    if (sub.buildHash) {
      const b = builds.get(sub.buildHash);
      if (!b) throw new Error(`build ${String(sub.buildHash).slice(0, 12)} not held`);
      if (b.rulesetId !== sub.rulesetId) throw new Error('build belongs to another ruleset');
      return b;
    }
    const rs = loaded.get(sub.rulesetId);
    if (!rs) throw new Error(`ruleset ${sub.rulesetId} not loaded`);
    return rs;
  };
  const dirs = { ledgers: join(dataDir, 'ledgers'), deltas: join(dataDir, 'deltas'), epochs: join(dataDir, 'epochs'), logs: join(dataDir, 'logs') };
  for (const d of Object.values(dirs)) mkdirSync(d, { recursive: true });
  // Every file here is written whole or not at all (node/atomic.js), and a file that does not parse — torn by a crash
  // or a full disk under an older build — is moved aside and reported instead of stopping the node at start: one
  // damaged delta used to take every other result on the node down with it (audit of 10 Nov 2026).
  const corrupt = (file, e, moved) => log(`store: ${file} does not parse (${e.message}); ${moved ? `moved to ${moved}` : 'left in place'} and skipped`);
  const readAll = (dir) => readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => readJsonOr(join(dir, f), null, corrupt)).filter((x) => x && typeof x === 'object');
  const put = (dir, id, obj) => writeAtomic(join(dir, `${encodeURIComponent(id)}.json`), JSON.stringify(obj));
  const get = (dir, id) => readJsonOr(join(dir, `${encodeURIComponent(id)}.json`), null, corrupt);
  // ---------------------------------------------------------------- logs (settlement v4)
  /** Content-addressed: <dataDir>/logs/<sha256>. A log is held only after its bytes hash to the committed inputsHash. */
  const logFile = (hash) => join(dirs.logs, hash);
  const hasLog = (hash) => isHex64(hash) && existsSync(logFile(hash));
  const readLog = (hash) => (hasLog(hash) ? readFileSync(logFile(hash)) : null);
  const holdLog = (bytes, expected) => {
    const got = sha256Bytes(bytes);
    if (got !== expected) throw new Error(`log sha256 ${got.slice(0, 12)}… does not match commitments.inputsHash ${String(expected).slice(0, 12)}…`);
    if (!existsSync(logFile(got))) writeAtomic(logFile(got), bytes);
    return got;
  };
  const logStats = () => { let count = 0, bytes = 0; for (const n of readdirSync(dirs.logs)) { if (!isHex64(n)) continue; count++; try { bytes += statSync(logFile(n)).size; } catch { /* gone */ } } return { count, bytes }; };

  const deltas = new Map(readAll(dirs.deltas).map((d) => [d.matchId, { disputes: [], ...d }]));
  const frozen = new Map(readAll(dirs.epochs).map((e) => [e.epoch, e]));
  /** A delta nobody but this host signed (`host` provenance, unplaced) is never official and never witnessed; it is
   *  kept a day for the casual tables, then dropped with its ledger, so an open intake cannot fill the disk. */
  const HOST_DELTA_TTL_MS = 24 * 60 * 60_000;
  let quotaReady = false; // the casual-store count below is declared after the boot prune
  const prune = (now = Date.now()) => {
    let n = 0;
    for (const [id, d] of deltas) {
      if (d.attestation !== 'host' || d.placed || !d.settledAt || now - Date.parse(d.settledAt) < HOST_DELTA_TTL_MS) continue;
      deltas.delete(id); n++;
      for (const dir of [dirs.deltas, dirs.ledgers]) { try { unlinkSync(join(dir, `${encodeURIComponent(id)}.json`)); } catch { /* already gone */ } }
      const lh = d.commitments?.inputsHash;
      if (lh && ![...deltas.values()].some((x) => x.commitments?.inputsHash === lh)) { try { unlinkSync(logFile(lh)); } catch { /* not held */ } }
    }
    if (n) { log(`pruned ${n} unsigned casual delta${n === 1 ? '' : 's'} older than a day`); if (quotaReady) measureCasual(); }
    return n;
  };
  prune();
  /** What an open intake can make this node keep for ever: replayable results the mesh never placed, signed by
   *  whoever submitted them (two throwaway keys make a valid `players` ledger of up to 4 MB, and `prune` only ages
   *  out the unsigned ones). Their ledgers are counted against a quota; past it a caller from the network is refused
   *  until the operator makes room or raises CASUAL_STORE_MB. Placed, relay-signed and court-attested results are
   *  never counted and never refused (audit of 10 Nov 2026). */
  const CASUAL_STORE_MAX = Math.max(1, Number(process.env.CASUAL_STORE_MB) || 1024) * 1024 * 1024;
  const openCasual = (d) => d.kind !== 'attested' && !d.placed && d.attestation !== 'relay';
  let casualBytes = 0;
  const measureCasual = () => { let n = 0; for (const d of deltas.values()) if (openCasual(d)) { try { n += statSync(join(dirs.ledgers, `${encodeURIComponent(d.matchId)}.json`)).size; } catch { /* ledger gone */ } } casualBytes = n; return n; };
  measureCasual(); quotaReady = true;
  const casualStore = () => ({ bytes: casualBytes, maxBytes: CASUAL_STORE_MAX, full: casualBytes >= CASUAL_STORE_MAX });
  const registryOn = !!registry?.configured;

  // ---------------------------------------------------------------- binding
  /** Resolve the placement a submission claims. Ranked must be placed. */
  const bind = async (sub, { envelope = null } = {}) => {
    const local = descriptorFor(sub.matchId);
    let desc = local?.descriptor ?? null, env = local?.envelope ?? null, source = desc ? 'book' : null;
    if (!desc && envelope) {
      // Not in this node's book — the witness path always; the host path once an earlier rival replaced the placement,
      // its TTL ran out or the node restarted after a client had fetched it (0.11.31) — but the submission carries the
      // signed descriptor the client was served. It binds when the envelope verifies (signature, protocol, the placing
      // key bonded at the pinned block: verifyDescriptor) and names THIS match: the id the beacon derives for these
      // players (protocol/pairing.js matchIdFor), so a bonded key cannot sign a ranked placement for a beacon — a
      // seed — of its own choosing.
      const d = await verifyDescriptor(envelope);
      const derived = d?.beacon && d.participants?.length === 2 ? matchIdFor(d.rulesetId, d.participants[0], d.participants[1], d.beacon) : null;
      if (d && d.matchId === sub.matchId && ((d.mode ?? 'casual') !== 'ranked' || derived === d.matchId)) { desc = d; env = envelope; source = 'envelope'; }
      else if (d) log(`descriptor ${d.matchId.slice(0, 12)} refused: ${d.matchId !== sub.matchId ? `names another match than the ledger (${String(sub.matchId).slice(0, 12)})` : 'its id is not what its beacon derives for these players'}`);
    }
    if (!desc) {
      if (sub.mode === 'ranked') throw new Error('ranked: no placement descriptor for this match (the mesh did not place it)');
      return { placed: false, descriptor: null, envelope: null, seed: h('seed', sub.matchId), descriptorHash: null };
    }
    if (desc.rulesetId !== sub.rulesetId) throw new Error(`descriptor binds ${desc.rulesetId}, submission says ${sub.rulesetId}`);
    if ((desc.mode ?? 'casual') !== (sub.mode ?? 'casual')) throw new Error(`descriptor mode ${desc.mode}, submission ${sub.mode}`);
    if (!sameSet(desc.participants, sub.participants)) throw new Error('participants differ from the placement');
    if (desc.buildHash && sub.buildHash && desc.buildHash !== sub.buildHash) throw new Error('build differs from the placement');
    if (desc.protocol != null && desc.protocol !== PROTOCOL_VERSION) throw new Error(`descriptor protocol ${desc.protocol} ≠ ${PROTOCOL_VERSION}`);
    return { placed: true, source, descriptor: desc, envelope: env, seed: h('seed', desc.beacon, sub.matchId), descriptorHash: descriptorHash(desc), buildHash: desc.buildHash ?? sub.buildHash ?? null };
  };

  // ---------------------------------------------------------------- hydration
  /** Agents for the title: from the registry at the placement's block when
   *  one is configured, else what the submission claims — labelled. */
  const hydrate = async (sub, build, binding) => {
    const hy = sub.hydration ?? {};
    const mode = sub.mode ?? 'casual';
    const block = binding.descriptor?.beaconBlock != null ? '0x' + Number(binding.descriptor.beaconBlock).toString(16) : 'latest';
    const agents = [];
    for (const p of sub.participants) {
      const claim = hy.agents?.[p];
      const tokenId = claim?.tokenId == null ? null : String(claim.tokenId);
      if (!claim || tokenId == null || tokenId.startsWith('external:')) { agents.push(makeAgent({ tokenId: `external:${p}`, stats: {}, manifest: null, source: 'external' })); continue; }
      if (registryOn) {
        const rec = await registry.readAgent(tokenId, block);
        if (!rec) throw new Error(`hydration: token ${tokenId} unknown to the registry`);
        const may = mayPlay(rec, await registry.profile(p));
        if (!may.ok) throw new Error(`hydration: ${may.reason}`);
        agents.push(rec);
      } else {
        if (mode === 'ranked' && registry) throw new Error('ranked: characters must come from the registry, not the submission');
        agents.push(makeAgent({ ...claim, source: 'fixture' }));
      }
    }
    const pinHash = hy.pin || hy.bundles || hy.bounds ? h('pin', { pin: hy.pin ?? null, bundles: hy.bundles ?? null, bounds: hy.bounds ?? null }) : null;
    const manifest = hydrationManifest({ agents, mode, balanceVersion: build.manifest.balanceVersion ?? null, pinHash });
    const sources = new Set(agents.map((a) => a.source));
    const hydrationSource = sources.has('fixture') ? 'fixture' : sources.has('registry') ? 'registry' : 'external';
    const ctx = { agents: Object.fromEntries(sub.participants.map((p, i) => [p, agents[i]])), pin: hy.pin ?? null, bundles: hy.bundles ?? {}, bounds: hy.bounds ?? hy.pin?.bounds ?? undefined };
    return { manifest, ctx, hydrationSource, block };
  };

  // ---------------------------------------------------------------- replay
  /** Deterministic replay of a submission through the pinned build, in the sandbox. */
  const replay = async (sub, binding) => {
    const rs = buildFor(sub);
    const hy = await hydrate(sub, rs, binding);
    const r = await sandbox.one(rs.source, { kind: 'replay', seed: binding.seed, participants: sub.participants, ctx: hy.ctx, entries: sub.entries, maxTicks: rs.manifest.maxTicks ?? undefined });
    const complete = r.done || (rs.manifest.maxTicks && r.ticks >= rs.manifest.maxTicks);
    const stats = cleanStats(r.stats ?? null, sub.participants, schemaOf(rs.manifest));
    return { root: h('state', JSON.parse(r.serialized)), scores: r.scores, ticks: r.ticks, done: r.done, complete: !!complete, engineHash: r.engineHash ?? null, hydrationManifest: hy.manifest, hydrationSource: hy.hydrationSource, buildHash: rs.buildHash, manifest: rs.manifest, stats };
  };

  /** Provenance of a replayable submission. Returns { attestation, relay }. */
  const provenance = async (sub, r, { relayAllowed }) => {
    if (sub.signatures && Object.keys(sub.signatures).length) {
      const v = await verifyLedger({ entries: sub.entries, matchId: sub.matchId, participants: sub.participants, buildHash: r.buildHash, hydrationHash: r.hydrationManifest.manifestHash, signatures: sub.signatures });
      if (!v.ok) throw new Error(`ledger signatures: ${v.reason}`);
      return { attestation: 'players', relay: null };
    }
    if (sub.relay?.id) {
      if (!relayAllowed.includes(sub.relay.id)) throw new Error(`relay ${String(sub.relay.id).slice(0, 12)} is not a relay this host trusts`);
      const head = chainHead(sub.entries);
      const body = { matchId: sub.matchId, head, ticks: sub.entries.length, expected: sub.expected ?? null };
      if (!(await verify(RELAY_TAG, body, sub.relay.sig, sub.relay.id))) throw new Error('relay signature invalid');
      const e = sub.expected;
      if (e && ((e.hash != null && e.hash !== r.engineHash) || (e.endTick != null && e.endTick !== r.ticks))) throw new Error(`relay record disagrees with replay: hash ${e.hash} vs ${r.engineHash}, endTick ${e.endTick} vs ${r.ticks}`);
      return { attestation: 'relay', relay: { id: sub.relay.id } };
    }
    if (sub.mode === 'ranked') throw new Error('ranked: player signatures or an authenticated relay are required');
    return { attestation: 'host', relay: null };
  };

  /** Attested titles: validate the signed outcome report in the sandbox;
   *  the signer must be an authorized court. Never replays. */
  const checkAttested = async (sub, binding, { logBytes = null, host = false } = {}) => {
    const rs = buildFor(sub);
    if (rs.manifest.kind !== 'attested') throw new Error(`${sub.rulesetId} is not an attested title`);
    const a = sub.attestor;
    if (!a?.id || !a?.sig) throw new Error('attestor signature required');
    const authorized = [...(rs.manifest.attestors ?? []), ...(courts[sub.rulesetId] ?? [])];
    if (!authorized.length) throw new Error(`${sub.rulesetId}: no authorized court (manifest.attestors or COURTS)`);
    if (!authorized.includes(a.id)) throw new Error(`attestor ${String(a.id).slice(0, 12)} is not an authorized court for ${sub.rulesetId}`);
    if (!(await verify(ATTEST_TAG, { matchId: sub.matchId, rulesetId: sub.rulesetId, report: sub.report }, a.sig, a.id))) throw new Error('attestor signature invalid');
    if (!Array.isArray(sub.teams) || sub.teams.length !== 2) throw new Error('teams required');
    const flat = sub.teams.flat();
    if (flat.length !== sub.participants.length || flat.some((p) => !sub.participants.includes(p))) throw new Error('teams must partition participants');
    if (!rs.manifest.participants.includes(sub.participants.length)) throw new Error(`title takes ${rs.manifest.participants.join('|')} participants`);
    const v = await sandbox.one(rs.source, { kind: 'attested', report: sub.report, participants: sub.participants, teams: sub.teams });
    if (v.validate) throw new Error(`report rejected: ${v.validate}`);
    // Settlement v4: the commitments and stats ride inside the signed report; the node lifts them into the delta.
    const commitments = commitmentsOf(sub.report);
    const stats = cleanStats(v.stats ?? null, sub.participants, schemaOf(rs.manifest));
    if (logBytes) {
      if (!commitments?.inputsHash) throw new Error('a log needs report.commitments.inputsHash');
      holdLog(logBytes, commitments.inputsHash);
    }
    // Signed log heads (protocol/loghead.js): every seat's signature, and every head a prefix of the committed log.
    // The host always holds the log here (a run's heads come with its server's log); a witness checks the log when
    // it holds it, the signatures always. A mismatch refuses the result: the server's log is not what the seats saw.
    if (sub.heads != null) {
      const held = logBytes ?? readLog(commitments?.inputsHash);
      if (host && held == null) throw new Error('signed heads need the committed log');
      const r = await checkHeads({ matchId: sub.matchId, heads: sub.heads, participants: sub.participants, log: held, gunzip: gunzipSync });
      if (!r.ok) throw new Error(`signed heads: ${r.reason}`);
    }
    const proof = proofOf({ kind: 'attested', attestation: 'attested', commitments, logHeld: hasLog(commitments?.inputsHash),
      verifierActive: commitments?.inputsHash && commitments?.verifierHash ? !!(await verifierActive(sub.rulesetId, commitments.verifierHash)) : false });
    const hy = await hydrate(sub, rs, binding);
    return { rs, hydrationManifest: hy.manifest, hydrationSource: hy.hydrationSource, scores: v.scores, root: h('attested', { rulesetId: sub.rulesetId, report: sub.report }), commitments, stats, statsSchema: schemaOf(rs.manifest), proof };
  };

  const finish = async (body, sub, binding) => {
    body.resultHash = commit(body);
    const delta = { ...body, hostSig: await sign(HOST_TAG, body, identity.privateKey), cosigners: [], cosigs: {}, disputes: [] };
    // `meta` is what the ledger carries beside the match and outside the result: the submission's own (a client's
    // room chat, say) plus this host's node-chat stamp. It rides ledgerHash on chain and is custodied by the
    // witnesses; replay and resultFields never read it, so a witness holding a different ring still agrees.
    const meta = { ...(sub.meta && typeof sub.meta === 'object' && !Array.isArray(sub.meta) ? sub.meta : {}), ...(chatStamp ? { chat: chatStamp() } : {}) };
    const { log: _log, ...rest } = sub; // the log's bytes live in logs/<inputsHash>, served at GET /log/<hash>
    const stored = { ...rest, descriptor: binding.envelope ?? null, ...(Object.keys(meta).length ? { meta } : {}) };
    put(dirs.ledgers, sub.matchId, stored);
    put(dirs.deltas, sub.matchId, delta);
    deltas.set(sub.matchId, delta);
    if (openCasual(delta)) { try { casualBytes += statSync(join(dirs.ledgers, `${encodeURIComponent(sub.matchId)}.json`)).size; } catch { /* counted at the next measure */ } }
    // The ledger served by GET /ledger/:id is exactly `stored`: a witness hashes what it fetched and compares with the chain's ledgerHash.
    if (onSettled && body.mode === 'ranked' && body.placed) { try { await onSettled(delta, JSON.parse(JSON.stringify(stored))); } catch (e) { log(`settled ${sub.matchId} but the chain send failed: ${e.message}`); } }
    return delta;
  };
  /** A delta or ledger by the chain's bytes32 key (protocol/matchbook.js matchIdBytes32) — a witness that only knows the key. */
  const byChainKey = (key) => { for (const d of deltas.values()) if (matchIdBytes32(d.matchId) === key) return d.matchId; return null; };

  /** Host / settler side: bind, verify what can be verified, replay, sign. */
  const intake = async (sub, { remote = false } = {}) => {
    if (!sub?.matchId || typeof sub.matchId !== 'string' || !Array.isArray(sub.participants) || !sub.rulesetId) throw new Error('malformed submission');
    // An id already settled answers with what it settled, marked so a court tells "already" from "just now".
    if (deltas.has(sub.matchId)) return { ...decorate(deltas.get(sub.matchId)), existing: true };
    if (!['ranked', 'casual', undefined].includes(sub.mode)) throw new Error(`unknown mode ${sub.mode}`);
    const mode = sub.mode ?? 'casual';
    if (new Set(sub.participants).size !== sub.participants.length) throw new Error('duplicate participant');
    if (mode === 'ranked' && !sub.participants.every(isKey)) throw new Error('ranked: participants must be player keys');
    const binding = await bind({ ...sub, mode }, { envelope: sub.descriptor ?? null }); // `descriptor`: the envelope the client fetched from GET /match
    if (binding.placed && binding.descriptor.host !== nodeId) throw new Error(`placement names host ${binding.descriptor.host.slice(0, 12)}, not this node`);
    // `remote`: the caller is not this machine. Checked before the replay, which is the expensive half.
    if (remote && !binding.placed && sub.kind !== 'attested' && casualBytes >= CASUAL_STORE_MAX) throw Object.assign(new Error(`this node holds its quota of unplaced casual results (${Math.round(CASUAL_STORE_MAX / 1048576)} MB); a placed match still settles`), { status: 507 });

    if (sub.kind === 'attested') {
      if (sub.log != null && !sub.report?.commitments?.inputsHash) throw new Error('a log needs report.commitments.inputsHash');
      const logBytes = sub.log != null ? decodeLog(sub.log) : null;
      const c = await checkAttested({ ...sub, mode }, binding, { logBytes, host: true });
      const body = {
        protocol: PROTOCOL_VERSION, matchId: sub.matchId, rulesetId: sub.rulesetId, buildHash: c.rs.buildHash, kind: 'attested', mode, placed: binding.placed, descriptorHash: binding.descriptorHash,
        participants: sub.participants, teams: sub.teams, seed: null, ticks: sub.report.ticks ?? null, head: null, signatures: {},
        attestation: 'attested', attestor: sub.attestor.id, relay: null, verifiable: false,
        hydrationManifest: c.hydrationManifest, hydrationHash: c.hydrationManifest.manifestHash, hydrationSource: c.hydrationSource,
        finalStateRoot: c.root, engineHash: null, scores: c.scores, proof: c.proof, stats: c.stats, statsSchema: c.statsSchema, commitments: c.commitments,
        hostId: nodeId, epoch: hourOf(Date.now()), settledAt: new Date().toISOString(),
      };
      const delta = await finish(body, sub, binding);
      log(`settled ${sub.matchId} · attested by ${sub.attestor.id.slice(0, 12)} · ${c.proof}${c.commitments?.inputsHash && hasLog(c.commitments.inputsHash) ? ' · log held' : ''}${binding.placed ? '' : ' · unplaced'}`);
      return decorate(delta);
    }
    if (!Array.isArray(sub.entries) || sub.participants.length !== 2) throw new Error('malformed submission');
    if (sub.entries.length === 0) throw new Error('empty log: not a match');
    const head = chainHead(sub.entries); // throws on gaps or reorders
    const r = await replay({ ...sub, mode, buildHash: binding.buildHash ?? sub.buildHash }, binding);
    if (!r.complete) { if (mode === 'ranked') throw new Error(`ranked: match not finished after ${r.ticks} ticks`); }
    const prov = await provenance({ ...sub, mode }, r, { relayAllowed: relayKeys });
    const body = {
      protocol: PROTOCOL_VERSION, matchId: sub.matchId, rulesetId: sub.rulesetId, buildHash: r.buildHash, kind: 'replayable', mode, placed: binding.placed, descriptorHash: binding.descriptorHash,
      participants: sub.participants, teams: null, seed: binding.seed, ticks: r.ticks, complete: r.complete, head, signatures: sub.signatures ?? {}, attestation: prov.attestation, attestor: null, relay: prov.relay,
      hydrationManifest: r.hydrationManifest, hydrationHash: r.hydrationManifest.manifestHash, hydrationSource: r.hydrationSource,
      finalStateRoot: r.root, engineHash: r.engineHash, scores: r.scores,
      proof: proofOf({ kind: 'replayable', attestation: prov.attestation }), stats: r.stats, statsSchema: schemaOf(r.manifest), commitments: null,
      hostId: nodeId, epoch: hourOf(Date.now()), settledAt: new Date().toISOString(),
    };
    const delta = await finish(body, sub, binding);
    log(`settled ${sub.matchId} · ${r.ticks} ticks · root ${r.root.slice(0, 12)} · ${prov.attestation}${binding.placed ? '' : ' · unplaced'}${r.hydrationSource === 'fixture' ? ' · fixture hydration' : ''}`);
    return decorate(delta);
  };

  /** Witness side: recompute the COMPLETE result from the ledger, the
   *  descriptor and our own reads; sign only a byte-identical commitment. */
  const cosign = async (delta, ledger) => {
    if (delta.hostId === nodeId) return { ok: false, reason: 'cannot witness own match' };
    if (delta.protocol !== PROTOCOL_VERSION) return { ok: false, reason: `protocol ${delta.protocol} ≠ ${PROTOCOL_VERSION}` };
    const hostOk = await verify(HOST_TAG, stripSig(delta), delta.hostSig, delta.hostId);
    if (!hostOk) return { ok: false, reason: 'host signature' };
    if (commit(delta) !== delta.resultHash) return { ok: false, reason: 'result commitment does not match its fields' };
    if (!ledger || ledger.matchId !== delta.matchId) return { ok: false, reason: 'ledger is for another match' };
    const mode = delta.mode ?? 'casual';
    let binding;
    try { binding = await bind({ ...ledger, mode, rulesetId: delta.rulesetId, participants: delta.participants, buildHash: delta.buildHash }, { envelope: ledger.descriptor }); }
    catch (e) { return { ok: false, reason: `binding: ${e.message}` }; }
    if (binding.placed !== !!delta.placed) return { ok: false, reason: 'placement claim', ours: binding.placed, theirs: delta.placed };
    if (binding.placed && binding.descriptor.host !== delta.hostId) return { ok: false, reason: 'descriptor names another host' };
    if (binding.descriptorHash !== (delta.descriptorHash ?? null)) return { ok: false, reason: 'descriptor', ours: binding.descriptorHash, theirs: delta.descriptorHash };

    let ours;
    if (delta.kind === 'attested') {
      let c;
      try { c = await checkAttested({ ...ledger, mode }, binding); } catch (e) { return { ok: false, reason: e.message }; }
      ours = { ...delta, seed: null, finalStateRoot: c.root, hydrationHash: c.hydrationManifest.manifestHash, hydrationSource: c.hydrationSource, scores: c.scores, attestation: 'attested', attestor: ledger.attestor?.id ?? null, engineHash: null, ticks: ledger.report?.ticks ?? null, proof: c.proof, stats: c.stats, statsSchema: c.statsSchema, commitments: c.commitments };
    } else {
      let head, r, prov;
      try {
        if (!Array.isArray(ledger.entries) || ledger.entries.length === 0) throw new Error('empty log');
        head = chainHead(ledger.entries);
        if (head !== delta.head) return { ok: false, reason: 'ledger head', ours: head, theirs: delta.head };
        r = await replay({ ...ledger, mode, participants: delta.participants, rulesetId: delta.rulesetId, buildHash: delta.buildHash }, binding);
        if (mode === 'ranked' && !r.complete) throw new Error(`ranked: match not finished after ${r.ticks} ticks`);
        prov = await provenance({ ...ledger, mode, participants: delta.participants }, r, { relayAllowed: hostRelayKeys(delta.hostId) });
      } catch (e) { return { ok: false, reason: e.message }; }
      ours = { ...delta, seed: binding.seed, ticks: r.ticks, head, finalStateRoot: r.root, engineHash: r.engineHash, hydrationHash: r.hydrationManifest.manifestHash, hydrationSource: r.hydrationSource, scores: r.scores, attestation: prov.attestation, relay: prov.relay, attestor: null, proof: proofOf({ kind: 'replayable', attestation: prov.attestation }), stats: r.stats, statsSchema: schemaOf(r.manifest), commitments: null };
    }
    const mine = commit(ours);
    if (mine !== delta.resultHash) {
      const diff = Object.keys(ours).filter((k) => ['seed', 'ticks', 'head', 'finalStateRoot', 'engineHash', 'hydrationHash', 'hydrationSource', 'scores', 'attestation', 'attestor', 'relay', 'proof', 'stats', 'statsSchema'].includes(k) && canonical(ours[k] ?? null) !== canonical(delta[k] ?? null));
      const body = { matchId: delta.matchId, resultHash: delta.resultHash, witnessId: nodeId, reason: diff.join(',') || 'commitment', ours: mine };
      return { ok: false, reason: `result differs: ${diff.join(', ') || 'commitment'}`, ours: mine, theirs: delta.resultHash, fields: diff, dispute: { ...body, sig: await sign(DISPUTE_TAG, body, identity.privateKey) } };
    }
    // An attested result whose report names a verifier and a log: re-run it (node/verifier.js). The court's report
    // passed its rules above; a re-run that doesn't reproduce it is a dispute, the same as a different replay.
    let verdict = null;
    if (delta.kind === 'attested' && verifyAttested) {
      try { verdict = await verifyAttested(delta, ledger, { hasLog, readLog, holdLog }); } catch (e) { log(`verifier for ${delta.matchId}: ${e.message} (co-signing on the attestation alone)`); }
    }
    if (verdict && !verdict.ok) {
      const ours = disputeHash(delta.resultHash, verdict.finalHash);
      const body = { matchId: delta.matchId, resultHash: delta.resultHash, witnessId: nodeId, reason: `verifier: ${verdict.reason}`, ours };
      return { ok: false, reason: body.reason, ours, theirs: delta.resultHash, fields: verdict.fields, verifier: verdict, dispute: { ...body, sig: await sign(DISPUTE_TAG, body, identity.privateKey) } };
    }
    return { ok: true, matchId: delta.matchId, witnessId: nodeId, sig: await sign(COSIGN_TAG, cosignBody(delta), identity.privateKey), verified: delta.kind === 'attested' ? (verdict ? 'verifier' : 'attestation-only') : 'replay' };
  };

  const acceptCosign = async ({ matchId, witnessId, sig }) => {
    const d = deltas.get(matchId);
    if (!d) return { ok: false, reason: 'unknown match' };
    if (witnessId === d.hostId) return { ok: false, reason: 'host cannot co-sign itself' };
    if (commit(d) !== d.resultHash) return { ok: false, reason: 'stored delta does not match its commitment' };
    if (!(await verify(COSIGN_TAG, cosignBody(d), sig, witnessId))) return { ok: false, reason: 'bad signature' };
    if (!d.cosigners.includes(witnessId)) { d.cosigners.push(witnessId); d.cosigs[witnessId] = sig; put(dirs.deltas, matchId, d); log(`co-signed ${matchId} by ${witnessId.slice(0, 12)}`); }
    return { ok: true, cosigners: d.cosigners, verification: verification(d, { registry: registryOn }) };
  };

  /** A witness that recomputed a different result files this; the delta is
   *  `disputed` until independent agreement outnumbers disputes. */
  const acceptDispute = async (dsp) => {
    const d = deltas.get(dsp?.matchId);
    if (!d) return { ok: false, reason: 'unknown match' };
    if (dsp.witnessId === d.hostId) return { ok: false, reason: 'host cannot dispute itself' };
    const { sig, ...body } = dsp;
    if (body.resultHash !== d.resultHash) return { ok: false, reason: 'dispute is over another commitment' };
    if (!(await verify(DISPUTE_TAG, body, sig, dsp.witnessId))) return { ok: false, reason: 'bad signature' };
    if (!d.disputes.some((x) => x.witnessId === dsp.witnessId)) { d.disputes.push({ witnessId: dsp.witnessId, reason: dsp.reason, ours: dsp.ours, sig, at: new Date().toISOString() }); put(dirs.deltas, d.matchId, d); log(`DISPUTED ${d.matchId} by ${dsp.witnessId.slice(0, 12)}: ${dsp.reason}`); }
    return { ok: true, disputes: d.disputes.length, verification: verification(d, { registry: registryOn }) };
  };

  const stripSig = ({ hostSig, cosigners, cosigs, disputes, verification: _v, official: _o, ...body }) => body;
  const decorate = (d) => ({ ...d, verification: verification(d, { registry: registryOn }), official: officialOf(d) });
  const officialOf = (d) => d.mode === 'ranked' && !!d.placed && isOfficial(d, { registry: registryOn });
  const list = (rulesetId, { scope = 'all' } = {}) => [...deltas.values()].filter((d) => !rulesetId || d.rulesetId === rulesetId).filter((d) => scope === 'all' || officialOf(d)).map(decorate);

  /** Tables for one ruleset. `scope`: 'official' (default — ranked, placed,
   *  verified) or 'all'. `profiles` (key → {owner, active}) folds by wallet
   *  owner instead of by key; the response says which (`by`). */
  const derived = (rulesetId, { profiles = null, scope = 'official', ...opts } = {}) => {
    const rs = loaded.get(rulesetId);
    if (!rs) throw new Error(`ruleset ${rulesetId} not loaded`);
    const base = list(rulesetId, { scope });
    const ds = profiles ? applyProfiles(base, profiles) : base;
    return { rulesetId, scope, by: profiles ? 'owner' : 'key', ...derive(ds, rs.manifest, opts) };
  };

  // ---------------------------------------------------------------- epochs
  const leafInputs = (d) => ({ cosigners: d.cosigners, verified: verification(d, { registry: registryOn }) === 'verified' });
  /** Season stats through `hour` from this node's own results (settlement v4): every protocol-4 delta whose proof is
   *  above `host`, in derive order, folded by the schema the delta itself commits. { folds, leaves, tree }. */
  const statsThrough = (hour) => {
    const { folds, leaves } = localSeason([...deltas.values()], hour);
    return { folds, leaves, tree: buildTree(leaves.map((l) => l.leaf)) };
  };
  const liveEpoch = (hour) => {
    const ds = [...deltas.values()].filter((d) => d.epoch === hour);
    const rows = ds.map((d) => { const li = leafInputs(d); return { matchId: d.matchId, leaf: leafOf(d, li), cosigners: [...li.cosigners], verified: li.verified, resultHash: d.resultHash }; });
    const tree = buildTree(rows.map((r) => r.leaf));
    const st = statsThrough(hour);
    return { epoch: hour, status: 'open', count: ds.length, resultsRoot: tree.root, statsRoot: st.tree.root, root: anchorRoot(tree.root, st.tree.root), matches: rows, statsLeaves: st.leaves.length, freezeAt: new Date(freezeAt(hour)).toISOString(), tree, statsTree: st.tree, stats: st.leaves };
  };
  /** Freeze the hour: the leaf set as of now is final. Idempotent. */
  const freeze = (hour) => {
    if (frozen.has(hour)) return frozen.get(hour);
    const e = liveEpoch(hour);
    const rec = { epoch: hour, status: 'finalized', count: e.count, root: e.root, resultsRoot: e.resultsRoot, statsRoot: e.statsRoot, matches: e.matches, stats: e.stats, frozenAt: new Date().toISOString(), protocol: PROTOCOL_VERSION };
    put(dirs.epochs, String(hour), rec);
    frozen.set(hour, rec);
    log(`epoch ${hour} frozen: ${rec.count} leaves, root ${rec.root.slice(0, 12)}`);
    return rec;
  };
  const maybeFreeze = (now = Date.now()) => {
    const hours = new Set([...deltas.values()].map((d) => d.epoch));
    for (const hour of hours) if (!frozen.has(hour) && now >= freezeAt(hour)) freeze(hour);
  };
  const epoch = (hour = hourOf(Date.now()), { nodeKey = nodeId } = {}) => {
    const f = frozen.get(hour);
    // A frozen record from protocol 3 has no stats tree: its root IS the results root.
    const e = f ? { ...f, tree: buildTree(f.matches.map((m) => m.leaf)), statsTree: f.stats ? buildTree(f.stats.map((l) => l.leaf)) : null } : liveEpoch(hour);
    return { ...e, proposeCalldata: proposeCalldata(hour, e.root, nodeKey) };
  };
  const proof = (matchId) => {
    const d = deltas.get(matchId);
    if (!d) return null;
    const e = epoch(d.epoch);
    const row = e.matches.find((m) => m.matchId === matchId);
    if (!row) return null;
    const path = proofFor(e.tree, row.leaf);
    return { matchId, epoch: d.epoch, status: e.status, leaf: row.leaf, verified: row.verified, proof: d.proof ?? null, cosignersAtFreeze: row.cosigners, cosignersNow: d.cosigners, resultHash: d.resultHash, root: e.root,
      path: e.statsRoot ? withStatsStep(path, e.statsRoot) : path };
  };
  /** A player's season line for one title through `hour`, with its path to that hour's local root. */
  const statsProof = (rulesetId, player, hour = hourOf(Date.now())) => {
    const e = epoch(hour);
    const row = (e.stats ?? []).find((l) => l.rulesetId === rulesetId && l.player === player);
    if (!row || !e.statsTree) return null;
    return { rulesetId, player, stats: row.stats, through: hour, leaf: row.leaf, statsRoot: e.statsRoot, resultsRoot: e.resultsRoot, root: e.root, status: e.status, source: 'local',
      path: withResultsStep(proofFor(e.statsTree, row.leaf), e.resultsRoot) };
  };

  return {
    intake, cosign, acceptCosign, acceptDispute, replay, derived, epoch, freeze, maybeFreeze, proof, list, prune,
    hasLog, readLog, holdLog, logStats, statsProof, casualStore,
    delta: (id) => { const d = deltas.get(id) ?? deltas.get(byChainKey(id)); return d ? decorate(d) : null; }, ledger: (id) => get(dirs.ledgers, id) ?? (byChainKey(id) ? get(dirs.ledgers, byChainKey(id)) : null),
    verification: (d) => verification(d, { registry: registryOn }), official: officialOf,
  };
}
