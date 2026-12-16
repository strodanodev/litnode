/** The node's side of MatchBook (BUILD-SPEC v0.3 §6, §11): what this node
 *  SENDS from its delegated hot key, what it WATCHES on the event log, and
 *  the ladder it FOLDS from that log.
 *
 *  SEND   commit  — when this node is the drawn host of a ranked placement
 *         settle  — when a ranked, placed ledger settled here (node/settle.js)
 *         attest  — when this node sits on a panel and has recomputed the
 *                   result itself (settlement.cosign): the hash IT reached,
 *                   agree or not
 *         finalize / escalate / resolve / expire — for matches this node
 *                   HOSTED when their windows pass (escalate posts the
 *                   ledger it keeps in custody), and, after a stagger, for
 *                   matches this node SITS ON whose host did not: every one
 *                   of those calls is permissionless, so a host that
 *                   restarted or vanished cannot strand a match in Settled
 *  WATCH  Committed (am I on this panel?), Settled (then witness it),
 *         Escalating / Escalated (am I on the nine? does mine need feeding?),
 *         Finalized — from TRANSACTION RECEIPTS first: every transaction this
 *         node sends is read back from its receipt, and the hashes travel to
 *         peers as a bounded gossip hint (`hints()`: the last day's matches
 *         this node touched), so a witness learns of a Settled event in one
 *         receipt read (~2 s on Liteforge) instead of a log scan. The log
 *         scan (`eth_getLogs`) still runs for the ladder, in small ranges
 *         from a persisted cursor, beside the live poll rather than inside
 *         it: Liteforge's public gateway answers eth_getLogs in 1–3 s for
 *         ranges up to ~20 blocks and 10–16 s past that (21 Sep 2026), so
 *         the range adapts to the answer and no live step waits on it.
 *  FOLD   protocol/matchbook.js foldChain over every decoded log, per
 *         ruleset: official (finalized) and pending (settled) ladders. The
 *         same fold the cabinet runs on RPC alone.
 *
 *  Key: <dataDir>/announcer.json — the announcer key the operator already
 *  funds IS the delegate (tools/delegate.mjs). Not delegated or unfunded →
 *  every send reports why on /health and the node keeps settling locally.
 *  Nothing here can move the bond. */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, appendFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { randomPrivateKey, addressOf } from '../protocol/evm.js';
import { feeParams, signWithFee, effectivePrice, capFromEnv } from './fees.js';
import * as mb from '../protocol/matchbook.js';
import { writeAtomic } from './atomic.js';
import { keyQueue, isNonceError } from './sender.js';
import { progression } from '../protocol/progression.js';
import { mayActForCall, decodeBool, witnessEligibleCall } from '../protocol/staking.js';
import { descriptorHash as descriptorHashOf } from './settle.js';
import { proposeCalldata, hourOf, freezeAt, buildTree, proofFor, anchorRoot, withStatsStep, withResultsStep } from '../protocol/epoch.js';
import { resultHash as commitOf } from '../protocol/result.js';
import { foldLine, statsLeaves } from '../protocol/stats.js';
import { selector } from '../protocol/keccak.js';
import { decodeBytes32Array } from '../protocol/abi.js';

const POLL_MS = 2000;
// Blocks per eth_getLogs, adapted to the THROUGHPUT the endpoint gives (blocks scanned per second), not to its
// latency, because the two providers litVM has had cost in opposite shapes:
//   Caldera (21 Sep 2026, 0.25 s blocks): ≤20 blocks answer in 1–3 s, 25+ take 10–16 s — a knee. A fixed 40 sat
//     past it and both live nodes' cursors fell ~3.5 blocks/s behind the head for good.
//   Zeeve (11 Nov 2026): ~2.7 s however small the range, plus ~0.02 s a block (32 blocks 3.1 s, 256 blocks 8.3 s).
//     The old rule (halve past 3 s) pinned it at 4 blocks a call, ~1 block/s against the chain's ~4: the desktop's
//     cursor fell behind within a minute of switching.
// So: while the cursor is behind, grow the range as long as a bigger range scans more blocks a second; when growing
// made it slower, step back and hold that size (the knee) for a while; past SCAN_SLOW_MS (under the RPC's 15 s
// timeout) halve. A caught-up scan reads what is new and leaves the range alone.
const SCAN_MIN = 4, SCAN_MAX = 256, SCAN_START = 16;
const SCAN_SLOW_MS = 10_000, SCAN_KNEE_MS = 10 * 60_000;
/** The next scan range after a read of `span` blocks that took `ms`. `st` = { range, knee, kneeAt, last } (mutated). */
export function nextScanRange(st, { span, ms, now = Date.now() }) {
  // Too slow: back to the size that was fine before this one, if growing got us here; else half.
  if (ms > SCAN_SLOW_MS) { st.knee = st.last && st.range > st.last.range ? st.last.range : Math.max(SCAN_MIN, Math.floor(st.range / 2)); st.kneeAt = now; st.range = st.knee; st.last = null; return st.range; }
  if (span < st.range) return st.range; // caught up: nothing to learn about the range
  const rate = span / Math.max(ms, 1);
  if (st.last && st.range > st.last.range && rate < st.last.rate) { st.knee = st.last.range; st.kneeAt = now; st.range = st.last.range; st.last = null; return st.range; }
  st.last = { range: st.range, rate };
  const cap = st.knee != null && now - st.kneeAt < SCAN_KNEE_MS ? st.knee : SCAN_MAX;
  st.range = Math.max(SCAN_MIN, Math.min(cap, Math.ceil(st.range * 1.5)));
  return st.range;
}
const SCAN_START_BEHIND = 400;  // a fresh node starts its ladder scan this far behind the head, not at the deploy block
const HINT_TTL_MS = 24 * 3600_000;
const HINT_MAX = 50;                 // matches per heartbeat hint list (newest first)
const HINT_TAKE_PER_ENVELOPE = 20;   // receipts one peer's envelope may enqueue
const RECEIPTS_MAX_PENDING = 200;    // receipts waiting at once (our own sends are always taken)
const RECEIPTS_PER_POLL = 10;        // receipt reads per 2 s poll, our own first
// The host acts first on its own match; each panel seat waits one more stagger before acting in its place,
// so a live host is never raced by three witnesses and a dead one is covered within a minute. The feed of
// an escalation is staggered in BLOCKS: the seed is blockhash(drawBlock), gone 256 blocks later — 64 s on
// Liteforge's 0.25 s blocks — so the seats must fall in well inside that, whatever the clock says.
const WINDOW_MARGIN_S = 5;           // clock skew between this node and the chain
const SEAT_STAGGER_MS = 20_000;      // finalize / resolve / expire: host +0, seat i at +(i+1)×this
const FEED_STAGGER_BLOCKS = 24;      // escalate: host +0, seat i at +(i+1)×this blocks after drawBlock
const SEED_BLOCKS = 256;             // blockhash() reaches this far back: past it an escalation can only be expired
const PARAMS_TTL_MS = 3600_000;      // the windows are read from the contract, not trusted from a file
const REFUND_HOST_DELAY_MS = 5_000;   // the host claims a FINAL match's gas refund this long after the event
const REFUND_STAGGER_MS = 120_000;    // seat i claims in its place, if still unclaimed, (i + 1) × this later
// Custody before settle (0.12.2, mesh-gaps report (24 Oct 2026) gap 3): the host holds its settle until CUSTODY_NEED seats
// say they hold the ledger, or custodyHold seconds pass, whichever comes first — and never past the settle
// window less CUSTODY_SETTLE_MARGIN_S. Only seats whose heartbeat says they take custody count: a fleet of 0.12.0 and
// 0.12.1 seats needs none, and the host settles at once, as before.
const CUSTODY_NEED = 2;
const CUSTODY_SETTLE_MARGIN_S = 30;
const CUSTODY_ADVERT_MAX = 32;        // pending settles one gossip message names
const CUSTODY_MAX_BYTES = 8 << 20;    // a delta or ledger a seat will take into custody
const CUSTODY_RETRY_MS = 5_000;       // a seat that failed to take custody asks again after this
const CUSTODY_KEEP_MS = 48 * 3600_000; // a custody copy outlives its FINAL match this long (stats are resolved from it)
const FETCH_TIMEOUT_MS = 15_000;
const CUSTODIANS_ASKED = 8;           // custodians from a Settled event a seat tries, after the host and before the panel

export function createMatchBook({
  dataDir, nodeId, contract, stakeContract = null, epochAnchor = null, chainId, rpc, fromBlock = 0, log = () => {}, emit = () => {},
  // the head's base fee, for the purse's "matches left" before this key has sent anything (Liteforge moved 68M → 357M wei in a day)
  baseFee = () => null,
  // the node's own pieces
  settlement, hostAddr = () => null, rulesetIds = () => [], hasRole = () => true,
  windows: windowsIn = { attestWindow: 120, escalationWindow: 300 }, fetchImpl = globalThis.fetch,
  drive: driving = true, // false: this node never drives windows (tests: a host that settles and then does nothing)
  // GasRefund (contracts/GasRefund.sol): after a match this node served goes FINAL, it claims the gas back from the
  // treasury. null = no refund contract on this chain.
  gasRefund = null,
  // Custody before settle: { capable(nodeId) → that seat takes custody (its heartbeat says so), seal(body) → this
  // node's signed receipt envelope }. null = a node that neither waits for custody nor takes it (as 0.12.1).
  custody = null,
}) {
  // custodyHold is this node's own setting (matchBookWindows.custodyHold, seconds), not one of the contract's windows
  const { custodyHold = 120, ...contractWindows } = windowsIn;
  const windows = { settleWindow: 1800, ...contractWindows };
  const keyPath = join(dataDir, 'announcer.json');
  const key = existsSync(keyPath) ? JSON.parse(readFileSync(keyPath, 'utf8')) : { privateKey: randomPrivateKey() };
  if (!existsSync(keyPath)) writeAtomic(keyPath, JSON.stringify(key, null, 2) + '\n');
  const address = addressOf(key.privateKey);
  const call = rpc;

  // ---------------------------------------------------------------- state
  const decoded = [];                       // every decoded log, in arrival order (block order by construction)
  const seenLog = new Set();                // tx:logIndex already absorbed (receipts and the scan overlap)
  const cursorPath = join(dataDir, 'matchbook-cursor.json');
  let cursor = (() => { try { return JSON.parse(readFileSync(cursorPath, 'utf8')).cursor ?? null; } catch { return null; } })(); // last block fully scanned; null = not started
  let scanError = null;
  const txlog = new Map();                  // matchId (chain key) → { txs: [{ what, tx, at }] } — what this node sent, for hints and receipts
  const sentLog = [];                       // every transaction this key sent, newest last: { what, matchId, tx, at, ok, gasUsed } — the operator's ledger of work (/fleet)
  const SENT_MAX = 200;
  const noteSent = (what, matchId, tx) => { sentLog.push({ what, matchId: matchId ?? null, tx, at: Date.now(), ok: null, gasUsed: null }); if (sentLog.length > SENT_MAX) sentLog.shift(); };
  const seenTx = new Map();                 // matchId (chain key) → { txs: Set, at } — every transaction whose events this node holds, passed on as hints
  const ingested = new Set();               // tx hashes whose receipts are absorbed
  const pendingReceipts = new Map();        // tx → { since, tries } waiting for a receipt
  let delegated = null, funded = null, lastError = null, lastTx = null, polling = false, sends = 0;
  // The hot key's purse, for the operator's dashboard: balance read with the delegate check and every BALANCE_TTL,
  // the price the last send paid, and from those how many clean matches (~670k gas as host) the key still covers.
  // `low` flips at LOW_GAS_MATCHES matches left and is logged once — a host that runs dry mid-match voids it.
  let balanceWei = null, balanceAt = 0, gasPriceWei = null, txType = null, lowLogged = false;
  // Gas per match by role, from Liteforge receipts (22 Sep 2026): a host sends commit 279k + settle 127k + finalize 39k;
  // a witness one attest ~75k. The 670k all-six-transactions figure made a host's estimate 1.5× too pessimistic.
  // While low the balance is re-read every 30 s, so a top-up from the Node page shows within half a minute.
  const BALANCE_TTL = 5 * 60_000, BALANCE_TTL_LOW = 30_000, LOW_GAS_MATCHES = 25;
  const GAS_PER_MATCH = hasRole('host') ? 445_000n : 75_000n;
  const purse = () => {
    const price = gasPriceWei ?? baseFee() ?? 68_000_000n; // the last send's price, else the head's base fee, else Liteforge on 22 Sep 2026
    const matchesLeft = balanceWei == null ? null : Number(balanceWei / (GAS_PER_MATCH * price));
    return { address, perMatchGas: Number(GAS_PER_MATCH), perMatchRole: hasRole('host') ? 'host' : 'witness', balanceWei: balanceWei == null ? null : balanceWei.toString(), balance: balanceWei == null ? null : (Number(balanceWei) / 1e18).toFixed(6), gasPriceWei: price.toString(), priceSource: gasPriceWei != null ? 'send' : baseFee() != null ? 'head' : 'default', txType, matchesLeft, low: matchesLeft != null && matchesLeft < LOW_GAS_MATCHES, readAt: balanceAt ? new Date(balanceAt).toISOString() : null };
  };
  const readBalance = async () => {
    try { balanceWei = BigInt(await call('eth_getBalance', [address, 'latest'])); balanceAt = Date.now(); funded = balanceWei > 0n; } catch { /* unknown; keep the last */ }
    const p = purse();
    if (p.low && !lowLogged) { lowLogged = true; log(`matchbook: hot key ${address} is low — ${p.balance} zkLTC covers ~${p.matchesLeft} more matches as host; send it zkLTC (faucet: faucet.testnet.liteforge.zeeve.net)`); emit('gas-low', { address, balance: p.balance, matchesLeft: p.matchesLeft }); }
    if (!p.low) lowLogged = false;
  };
  const panels = new Map();                 // matchId → { hostKey, panel[] } from Committed
  const settled = new Map();                // matchId → Settled event
  // Every match this node has a duty on — as host or as a panel seat — with the clocks the contract runs on it.
  // Persisted without ledgers: a host that restarts resumes driving what it settled (the ledger is in its
  // settlement store), a seat resumes covering for the host.
  const dutiesPath = join(dataDir, 'matchbook-duties.json');
  const duties = new Map();                 // key → { matchId, role: 'host'|'seat', seat, status, committedAt, settledAt, drawBlock, escalatedAt, tried: {} }
  const saveDuties = () => { try { writeAtomic(dutiesPath, JSON.stringify([...duties.values()].map(({ tried, ledger, ...d }) => d))); } catch { /* read-only data dir */ } };
  const ledgers = new Map();                // key → ledger a seat fetched and verified (to feed an escalation if the host will not)
  const attested = new Set();               // matchIds this node answered (either panel)
  const attestTries = new Map();            // matchId → { n, at }: attestations whose transaction did not go out
  const ATTEST_TRIES = 5, ATTEST_RETRY_MS = 10_000;
  const witnessing = new Set();             // in flight
  const escalation = new Map();             // matchId → { panel[], escalatedAt }
  const blockTs = new Map();                // block number → timestamp (seconds), for the hour a Finalized event belongs to
  const proposedHours = new Set();          // epochs this node already proposed (a restart re-tries; the contract refuses harmlessly)
  const committed = new Set();              // matchIds (chain keys) this node committed — a settle without a commit would only revert
  const commitAt = new Map();               // chain key → when this node sent the commit (the settle window's clock until Committed is read)
  // Custody: a seat's copy of a ledger it holds for a match it sits on — taken before settle when the host asks, or
  // verified from any holder when witnessing — served at GET /ledger/<id> and /delta/<id> when this node is not the host.
  // <dataDir>/custody/<key>.json = { key, delta, ledger, at }. Not the settlement store: that one is this node's own results.
  const custodyDir = join(dataDir, 'custody');
  try { mkdirSync(custodyDir, { recursive: true }); } catch { /* read-only data dir: custody kept in memory */ }
  const custodyMem = new Map();
  const keyOf = (id) => mb.matchIdBytes32(String(id));
  const held = (id) => { const key = keyOf(id); if (custodyMem.has(key)) return custodyMem.get(key); try { return JSON.parse(readFileSync(join(custodyDir, `${key}.json`), 'utf8')); } catch { return null; } };
  const hold = (key, delta, ledger) => { const rec = { key, delta, ledger, at: Date.now() }; try { writeAtomic(join(custodyDir, `${key}.json`), JSON.stringify(rec)); } catch { custodyMem.set(key, rec); } };
  const dropHeld = (key) => { custodyMem.delete(key); try { unlinkSync(join(custodyDir, `${key}.json`)); } catch { /* not held */ } };
  const pendingSettle = new Map();          // chain key → { delta, ledger } of a settle held for custody (the clock and the holders live on the duty)
  const settling = new Set();               // chain keys whose held settle is being sent
  const custodyTaking = new Map();          // chain key → when this seat last tried to take custody
  const receipted = new Set();              // chain keys this seat's receipt was accepted for

  // ---------------------------------------------------------------- send
  let nonce = null;
  // One transaction at a time from this key: two sends racing for the same nonce lose one of them
  // (seen in the end-to-end test: two placements committed in the same tick).
  // The line is the KEY's, not this module's (node/sender.js): the announce and the AIR sponsor's top-ups send from
  // the same key. After one of theirs the local count is stale, so it is read again; and a send the chain refuses
  // over its nonce is tried once more with a fresh count instead of being dropped.
  const queue = keyQueue(address);
  const send = (data, what, to) => queue.run('matchbook', async ({ foreign }) => {
    if (foreign) nonce = null;
    try { return await sendNow(data, what, to); }
    catch (e) { if (!isNonceError(e)) throw e; nonce = null; log(`matchbook: ${what} refused over its nonce (${e.message}); sending once more with a fresh count`); return sendNow(data, what, to); }
  });
  const sendNow = async (data, what, to = contract) => {
    if (delegated === false) throw new Error(`delegate ${address} is not this node's delegate on NodeStake — operator: npm run delegate -- ${nodeId.slice(0, 12)}… ${address}`);
    const [nonceHex, fee, gasHex] = await Promise.all([
      nonce === null ? call('eth_getTransactionCount', [address, 'pending']) : '0x' + nonce.toString(16),
      feeParams(call, { capWei: capFromEnv() }), // type 2 with a ceiling where the chain has a base fee (node/fees.js); refuses above MAX_FEE_GWEI
      call('eth_estimateGas', [{ from: address, to, data }]),
    ]);
    nonce = BigInt(nonceHex);
    gasPriceWei = effectivePrice(fee);
    const raw = signWithFee({ nonce, gasLimit: BigInt(gasHex) * 13n / 10n, to, value: 0n, data, chainId: BigInt(chainId) }, fee, key.privateKey);
    const hash = await call('eth_sendRawTransaction', [raw]);
    nonce += 1n; sends++; lastTx = hash; lastError = null; txType = fee.type;
    emit('tx', { what, tx: hash });
    return hash;
  };
  const trySend = async (data, what, matchId, to) => {
    try {
      const tx = await send(data, what, to); log(`matchbook: ${what} ${matchId?.slice(0, 12) ?? ''} (tx ${tx.slice(0, 12)}…)`);
      noteSent(what, matchId, tx);
      if (matchId && /^[0-9a-f]{64}$/i.test(matchId) || (matchId && what !== 'propose' && what !== 'enroll')) {
        const key = /^[0-9a-f]{64}$/i.test(matchId) ? matchId.toLowerCase() : mb.matchIdBytes32(matchId);
        const rec = txlog.get(key) ?? { txs: [] }; rec.txs.push({ what, tx, at: Date.now() }); txlog.set(key, rec);
        pendingReceipts.set(tx, { since: Date.now(), tries: 0, own: true });
      }
      return tx;
    }
    catch (e) { lastError = `${what}: ${e.message}`; nonce = null; emit('tx-failed', { what, matchId, reason: e.message }); log(`matchbook: ${what} ${matchId?.slice(0, 12) ?? ''} failed: ${e.message}`); return null; }
  };
  const checkDelegate = async () => {
    if (!stakeContract) { delegated = true; return; }
    try { delegated = decodeBool(await call('eth_call', [mayActForCall(stakeContract, nodeId, address), 'latest'])); } catch { /* keep the last answer */ }
    await readBalance();
  };
  // The witness pool for escalations: a delegated, funded WITNESS enrols itself — no operator step,
  // no tool. Asked once per start and again after any failure; a node that is not a witness stays out.
  let enrolled = null, enrolTried = 0;
  const autoEnrol = async () => {
    if (!hasRole('witness') || delegated !== true || !funded || enrolled === true || Date.now() - enrolTried < 5 * 60_000) return;
    enrolTried = Date.now();
    try {
      const pool = decodeBytes32Array(await call('eth_call', [{ to: contract, data: selector('pool()') }, 'latest']));
      enrolled = pool.includes(nodeId.toLowerCase());
      if (enrolled) return;
      // generation 4 enrols only a witness-ELIGIBLE key (bonded past eligibilityAge): wait for it quietly, ask again in a minute
      if (stakeContract) {
        let eligible = true;
        try { eligible = decodeBool(await call('eth_call', [witnessEligibleCall(stakeContract, nodeId), 'latest'])); } catch { /* a v2 stake: no such view; try the enrol */ }
        if (!eligible) { enrolled = null; enrolTried = Date.now() - 4 * 60_000; return; }
      }
      const tx = await trySend(mb.enrollCalldata(nodeId), 'enroll', nodeId);
      if (tx) { enrolled = true; emit('enrolled', { tx }); }
    } catch (e) { lastError = `enroll: ${e.message}`; }
  };

  /** This node is the drawn host of a ranked placement: commit before play. */
  const commit = async (descriptor) => {
    if (!hasRole('settler') && !hasRole('host')) return null;
    const panel = descriptor.panel ?? [];
    if (panel.length !== 3) { lastError = `commit ${descriptor.matchId.slice(0, 12)}: the draw seated ${panel.length} witnesses, MatchBook needs 3 — placed casual-only`; emit('commit-skipped', { matchId: descriptor.matchId, reason: lastError }); return null; }
    const dh = descriptorHashOf(descriptor);
    const tx = await trySend(mb.commitCalldata(descriptor.matchId, dh, descriptor.rulesetId, nodeId, panel), 'commit', descriptor.matchId);
    if (tx) { const key = mb.matchIdBytes32(descriptor.matchId); committed.add(key); commitAt.set(key, Date.now()); }
    return tx;
  };
  /** A ranked, placed match settled here: put the result on chain — once its seats hold the ledger (custody before
   *  settle), so a host that dies after settling does not take the only copy with it. Returns at once when it holds
   *  the settle: the player's POST /ledger must not wait out the custody window. */
  const settle = async (delta, ledger) => {
    const key = mb.matchIdBytes32(delta.matchId);
    if (!committed.has(key) && !panels.has(key)) {
      // no commit went out for this placement (the mesh could not seat three witnesses, or the send failed):
      // the match settled locally and stays local; a settle on chain would only revert with WrongStatus
      log(`matchbook: ${delta.matchId.slice(0, 12)} settled locally only — it was never committed on chain (${lastError ?? 'no commit'})`);
      emit('settle-skipped', { matchId: delta.matchId, reason: 'not committed' });
      return null;
    }
    const panel = panels.get(key)?.panel ?? ledger.descriptor?.body?.panel ?? [];
    const need = custody ? Math.min(CUSTODY_NEED, panel.filter((k) => custody.capable(k)).length) : 0;
    if (need > 0 && custodyHold > 0) {
      const d = duty(key, delta.matchId, 'host', null);
      const committedAt = d.status !== 'none' ? clockOf(d, d.committedAt) : commitAt.get(key) ?? Date.now();
      const until = Math.min(Date.now() + custodyHold * 1000, committedAt + (windows.settleWindow - CUSTODY_SETTLE_MARGIN_S) * 1000);
      if (until > Date.now()) {
        d.custody = { ledgerHash: mb.ledgerHash(ledger), panel, need, until, holders: [], tries: 0 };
        pendingSettle.set(key, { delta, ledger });
        saveDuties();
        log(`matchbook: ${delta.matchId.slice(0, 12)} settles once ${need} seat(s) hold the ledger, or in ${Math.round((until - Date.now()) / 1000)} s`);
        emit('custody-wait', { matchId: delta.matchId, need, until });
        return null;
      }
    }
    return sendSettle(key, delta, ledger, [nodeId, ...panel]);
  };
  const sendSettle = async (key, delta, ledger, custodians) => {
    const tx = await trySend(mb.settleCalldata(delta.matchId, { resultHash: delta.resultHash, ledger, buildHash: delta.buildHash, participants: delta.participants, scores: delta.scores, custodians }), 'settle', delta.matchId);
    if (tx) { const d = duty(key, delta.matchId, 'host', null); delete d.custody; Object.assign(d, { status: 'settled', settledAt: Date.now() }); pendingSettle.delete(key); saveDuties(); }
    return tx;
  };
  /** Held settles whose seats now hold the ledger, or whose custody window ran out: send them. The custodians on
   *  chain are the host and the seats that said they hold it — no longer every seat, whatever it holds. */
  const settleHeld = async () => {
    for (const d of [...duties.values()]) {
      const c = d.custody;
      if (!c || d.role !== 'host' || settling.has(d.key)) continue;
      if (d.status === 'settled' || d.status === 'escalating' || d.status === 'escalated') { delete d.custody; pendingSettle.delete(d.key); saveDuties(); continue; }
      if (c.holders.length < c.need && Date.now() < c.until) continue;
      const data = pendingSettle.get(d.key) ?? { delta: settlement?.delta?.(d.matchId) ?? null, ledger: settlement?.ledger?.(d.matchId) ?? null };
      if (!data.delta || !data.ledger || c.tries >= 3) {
        log(`matchbook: ${d.matchId.slice(0, 12)}: the held settle ${!data.delta || !data.ledger ? 'lost its ledger' : 'failed three times'}; the seats expire the commit`);
        delete d.custody; pendingSettle.delete(d.key); saveDuties(); continue;
      }
      if (c.holders.length < c.need) { log(`matchbook: ${d.matchId.slice(0, 12)}: ${c.holders.length} of ${c.need} seat(s) took custody in time — settling anyway`); emit('custody-short', { matchId: d.matchId, holders: c.holders.length, need: c.need }); }
      settling.add(d.key); c.tries++;
      try { await sendSettle(d.key, data.delta, data.ledger, [nodeId, ...c.panel.filter((k) => c.holders.includes(k))]); }
      finally { settling.delete(d.key); }
    }
  };
  /** A seat's receipt, its signature already checked by the caller (POST /custody): it holds this ledger. */
  const acceptReceipt = (r) => {
    const key = typeof r?.matchId === 'string' ? r.matchId.toLowerCase() : '';
    const d = duties.get(key);
    if (!d?.custody || d.role !== 'host') return { ok: false, reason: 'no settle is waiting for custody here' };
    if (!d.custody.panel.includes(r.seat)) return { ok: false, reason: 'not a seat of this match' };
    if (r.ledgerHash !== d.custody.ledgerHash) return { ok: false, reason: 'that is not the ledger this host settles' };
    if (!d.custody.holders.includes(r.seat)) { d.custody.holders.push(r.seat); saveDuties(); emit('custody-receipt', { matchId: d.matchId, seat: r.seat, holders: d.custody.holders.length, need: d.custody.need }); }
    if (d.custody.holders.length >= d.custody.need) void settleHeld().catch(() => {});
    return { ok: true, holders: d.custody.holders.length, need: d.custody.need };
  };
  /** The settles this host holds for custody, for its gossip: a seat that reads one comes and takes the ledger. */
  const custodyAdverts = () => [...duties.values()].filter((d) => d.role === 'host' && d.custody).slice(0, CUSTODY_ADVERT_MAX).map((d) => ({ key: d.key, ledgerHash: d.custody.ledgerHash }));
  const getJson = async (url) => {
    const r = await fetchImpl(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!r.ok) return null;
    const text = await r.text();
    if (text.length > CUSTODY_MAX_BYTES) throw new Error(`${url.split('/').slice(-2, -1)[0]} is larger than ${CUSTODY_MAX_BYTES} bytes`);
    return JSON.parse(text);
  };
  /** A host's custody adverts (from its push or its reply to ours): for each match this node sits on, pull the delta
   *  and the ledger outbound — so a seat behind NAT takes custody too — keep them, and send the host a signed receipt. */
  const absorbCustody = (list) => {
    if (!custody?.seal || !hasRole('witness')) return;
    for (const a of Array.isArray(list) ? list.slice(0, CUSTODY_ADVERT_MAX) : []) {
      const key = typeof a?.key === 'string' && /^[0-9a-f]{64}$/i.test(a.key) ? a.key.toLowerCase() : null;
      if (!key || typeof a.ledgerHash !== 'string' || receipted.has(key) || settled.has(key) || Date.now() - (custodyTaking.get(key) ?? 0) < CUSTODY_RETRY_MS) continue;
      const p = panels.get(key);
      if (!p || p.hostKey === nodeId || !p.panel.includes(nodeId)) continue; // not seated, or Committed not read yet: the next advert
      custodyTaking.set(key, Date.now());
      void takeCustody(key, a.ledgerHash, p);
    }
  };
  const takeCustody = async (key, ledgerHash, p) => {
    try {
      const addr = hostAddr(p.hostKey);
      if (!addr) throw new Error('host address unknown');
      const have = held(key);
      if (!have || mb.ledgerHash(have.ledger) !== ledgerHash) {
        const [delta, ledger] = await Promise.all([getJson(`${addr}/delta/${key}`), getJson(`${addr}/ledger/${key}`)]);
        if (!delta || !ledger || delta.error || ledger.error) throw new Error('the host does not serve it');
        if (mb.ledgerHash(ledger) !== ledgerHash) throw new Error('the ledger the host serves is not the one it advertised');
        if (delta.hostId !== p.hostKey || ledger.matchId !== delta.matchId || mb.matchIdBytes32(delta.matchId) !== key) throw new Error('the delta the host serves is not this match\'s');
        hold(key, delta, ledger);
      }
      const env = await custody.seal({ matchId: key, ledgerHash, seat: nodeId });
      const r = await fetchImpl(`${addr}/custody`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(env), signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      const out = await r.json().catch(() => ({}));
      if (!r.ok || !out.ok) throw new Error(`receipt refused: ${out.reason ?? out.error ?? r.status}`);
      receipted.add(key);
      emit('custody-held', { matchId: key, holders: out.holders, need: out.need });
    } catch (e) { log(`matchbook: custody ${key.slice(0, 12)}: ${e.message}`); }
  };
  /** Custody copies: void matches go at once, final ones after CUSTODY_KEEP_MS, anything after a week. */
  let custodyPrunedAt = 0;
  const pruneCustody = () => {
    if (Date.now() - custodyPrunedAt < 3600_000) return;
    custodyPrunedAt = Date.now();
    let names = [];
    try { names = readdirSync(custodyDir).filter((n) => n.endsWith('.json')); } catch { return; }
    for (const n of names) {
      const key = n.slice(0, -5), rec = held(key);
      const fin = decoded.find((e) => e.event === 'Finalized' && e.matchId === key);
      const age = Date.now() - (rec?.at ?? 0);
      if (!rec || age > 7 * 24 * 3600_000 || (fin && (fin.status !== 'final' || age > CUSTODY_KEEP_MS))) dropHeld(key);
    }
  };

  // ---------------------------------------------------------------- watch
  // Every decoded event is appended to <dataDir>/matchbook-events.jsonl and replayed at start: the cursor
  // was persisted, the events were not, so a restart lost the ladder's history — the first final match
  // vanished from every node when all four restarted for 0.11.10 (21 Sep 2026). Nothing re-scans on
  // Liteforge; what this node has seen once, it keeps.
  const eventsPath = join(dataDir, 'matchbook-events.jsonl');
  let replaying = false;
  const absorb = (e) => {
    const id = `${e.tx ?? '?'}:${e.block}:${e.logIndex}`;
    if (seenLog.has(id)) return;
    seenLog.add(id);
    decoded.push(e);
    if (!replaying) { try { appendFileSync(eventsPath, JSON.stringify(e) + '\n'); } catch { /* read-only data dir */ } }
    // What we hold, we pass on: a match's transactions travel as hints from every node that holds their events,
    // not only from the node that sent them — a restarted peer, or one that joined late, learns the day's
    // matches from anyone (after 0.11.10 every node had restarted and nobody could tell anyone about the finals).
    if (e.tx) { const rec = seenTx.get(e.matchId) ?? { txs: new Set(), at: 0 }; rec.txs.add(e.tx); rec.at = Math.max(rec.at, (blockTs.get(e.block) ?? Date.now() / 1000) * 1000); seenTx.set(e.matchId, rec); }
    const at = (blockTs.get(e.block) ?? Date.now() / 1000) * 1000; // the block's own clock once stamped, ours until then
    if (e.event === 'Committed') {
      panels.set(e.matchId, { hostKey: e.hostKey, panel: e.panel });
      const seat = e.panel.indexOf(nodeId);
      const mineToDrive = e.hostKey === nodeId ? duty(e.matchId, e.matchId, 'host', null) : seat >= 0 ? duty(e.matchId, e.matchId, 'seat', seat) : null;
      if (mineToDrive && mineToDrive.status === 'none') Object.assign(mineToDrive, { status: 'committed', committedAt: at, block: e.block }); // never behind a Settled we already saw
    }
    if (e.event === 'Settled') settled.set(e.matchId, { ...e, seenAt: Date.now() });
    const d = duties.get(e.matchId);
    if (d) {
      if (e.event === 'Settled') { Object.assign(d, { status: 'settled', settledAt: at, block: e.block, tried: {} }); delete d.custody; pendingSettle.delete(e.matchId); }
      if (e.event === 'Extended') Object.assign(d, { status: 'settled', settledAt: at, block: e.block, tried: {} }); // the contract reset the clock
      if (e.event === 'Escalating') Object.assign(d, { status: 'escalating', drawBlock: e.drawBlock, feedBy: e.feedBy, tried: {} });
      if (e.event === 'Escalated') Object.assign(d, { status: 'escalated', escalatedAt: at, block: e.block, tried: {} });
      if (e.event === 'Finalized') { if (!replaying) noteFinal(e, d); duties.delete(e.matchId); ledgers.delete(e.matchId); }
      if (!replaying) saveDuties();
    }
    if (e.event === 'Finalized') { receipted.delete(e.matchId); custodyTaking.delete(e.matchId); if (e.status !== 'final') dropHeld(e.matchId); } // a void match's custody copy serves nobody
    if (e.event === 'Escalated') escalation.set(e.matchId, { panel: e.panel, at: Date.now() });
    if (e.event === 'Finalized' && !replaying) emit('chain-final', { matchId: e.matchId, status: e.status, finalHash: e.finalHash });
  };
  // ---------------------------------------------------------------- gas refunds
  // A match this node hosted or sat on went FINAL: the treasury owes it the gas (contracts/GasRefund.sol). The host
  // claims at once; each seat only if the match is still unclaimed REFUND_STAGGER_MS × (seat + 1) later, so a live
  // host is not raced and a gone one is covered. One claim pays every seat; the claimer also gets its claim gas.
  const refunds = new Map(); // chain key → { matchId, role, seat, due, tries, state: 'due'|'claimed'|'done' }
  let refundsClaimed = 0, refundLast = null;
  const noteFinal = (e, d) => {
    if (!gasRefund || !d || e.status !== 'final' || refunds.has(e.matchId)) return;
    refunds.set(e.matchId, { matchId: d.matchId, role: d.role, seat: d.seat, due: Date.now() + (d.role === 'host' ? REFUND_HOST_DELAY_MS : REFUND_STAGGER_MS * ((d.seat ?? 0) + 1)), tries: 0, state: 'due' });
  };
  const claimRefunds = async () => {
    if (!gasRefund || delegated !== true || !funded) return;
    const now = Date.now();
    for (const [k, r] of refunds) {
      if (r.state !== 'due' || now < r.due) continue;
      if (r.tries >= 3) { r.state = 'done'; continue; }
      r.tries++;
      try {
        const already = await call('eth_call', [{ to: gasRefund, data: mb.refundClaimedCall(k) }, 'latest']);
        if (/[1-9a-f]/i.test(String(already).replace(/^0x/, ''))) { r.state = 'done'; continue; } // someone claimed it: every seat was paid
      } catch { r.due = now + REFUND_STAGGER_MS; continue; }
      const tx = await trySend(mb.refundClaimCalldata(k, nodeId), 'refund', r.matchId, gasRefund);
      if (tx) { r.state = 'claimed'; refundsClaimed++; refundLast = { matchId: r.matchId, tx, at: new Date().toISOString() }; emit('refund-claimed', { matchId: r.matchId, tx, role: r.role }); }
      else r.due = now + REFUND_STAGGER_MS; // unfunded contract, a hiccup: try again later (at most three times)
    }
    for (const [k, r] of refunds) if (r.state !== 'due' && now - r.due > 3600_000) refunds.delete(k);
  };

  /** Replay what this node saw before, in order; then the persisted duties (their clocks are the true ones). */
  const replayEvents = () => {
    let lines = [];
    try { lines = readFileSync(eventsPath, 'utf8').split('\n').filter(Boolean); } catch { return 0; }
    replaying = true;
    let n = 0;
    for (const line of lines) { try { absorb(JSON.parse(line)); n++; } catch { /* a torn last line */ } }
    replaying = false;
    for (const d of (() => { try { return JSON.parse(readFileSync(dutiesPath, 'utf8')); } catch { return []; } })()) if (d?.key) duties.set(d.key, { ...d, tried: {} });
    for (const k of [...duties.keys()]) if (decoded.some((e) => e.event === 'Finalized' && e.matchId === k)) duties.delete(k); // a duty file older than its events
    return n;
  };
  const duty = (key, matchId, role, seat) => { let d = duties.get(key); if (!d) { d = { key, matchId, role, seat, status: 'none', tried: {} }; duties.set(key, d); } return d; };
  // the clock a window runs on is the block's, once stamped (a restarted node re-reads old events at 'now')
  const clockOf = (d, local) => (d.block != null && blockTs.has(d.block) ? blockTs.get(d.block) * 1000 : local);
  /** The contract's windows, from the contract: a file can be stale (npm run params changes them live). */
  let paramsAt = 0;
  const readParams = async () => {
    if (Date.now() - paramsAt < PARAMS_TTL_MS) return;
    paramsAt = Date.now();
    try {
      const ret = (await call('eth_call', [{ to: contract, data: selector('params()') }, 'latest'])).replace(/^0x/, '');
      const w = (i) => Number(BigInt('0x' + ret.slice(i * 64, i * 64 + 64)));
      if (ret.length >= 6 * 64) Object.assign(windows, { settleWindow: w(0), attestWindow: w(1), escalationWindow: w(2) });
    } catch { paramsAt = Date.now() - PARAMS_TTL_MS + 60_000; /* try again in a minute */ }
  };
  /** The timestamp of every block a Finalized event sits in, read once. */
  const stampBlocks = async () => {
    const want = [...new Set(decoded.filter((e) => e.event === 'Finalized' && !blockTs.has(e.block)).map((e) => e.block).concat([...duties.values()].map((d) => d.block).filter((b) => b != null && !blockTs.has(b))))];
    for (const n of want.slice(0, 50)) { try { const b = await call('eth_getBlockByNumber', ['0x' + n.toString(16), false]); if (b?.timestamp) blockTs.set(n, parseInt(b.timestamp, 16)); } catch { /* next poll */ } }
  };
  // ---------------------------------------------------------------- stats, the anchored half (settlement v4)
  // The Settled event carries no stats, yet the hour's anchored root must be the same on every node. So a final
  // match's stats come from a delta whose recomputed resultHash IS the chain's (the host's, a custodian's or a
  // panel seat's copy: three witnesses replayed and attested that hash), and are kept per chain key.
  const statsPath = join(dataDir, 'matchbook-stats.json');
  const statsKnown = new Map(Object.entries((() => { try { return JSON.parse(readFileSync(statsPath, 'utf8')); } catch { return {}; } })()));
  const saveStats = () => { try { writeFileSync(statsPath, JSON.stringify(Object.fromEntries(statsKnown))); } catch { /* read-only: refetched */ } };
  const finalHourOf = (e) => (blockTs.get(e.block) != null ? hourOf(blockTs.get(e.block) * 1000) : null);
  const resolveStats = async (st) => {
    if (!st || statsKnown.has(st.matchId)) return true;
    const ok = (d) => d && d.resultHash === st.resultHash && commitOf(d) === d.resultHash;
    let d = settlement?.delta?.(st.matchId) ?? null;
    if (!ok(d)) d = held(st.matchId)?.delta ?? null; // a seat's custody copy
    if (!ok(d)) {
      d = null;
      for (const k of [...new Set([st.hostKey, ...(st.custodians ?? []), ...(panels.get(st.matchId)?.panel ?? [])])]) {
        const a = hostAddr(k);
        if (!a) continue;
        try { const r = await fetch(`${a}/delta/${st.matchId}`, { signal: AbortSignal.timeout(8000) }); if (!r.ok) continue; const x = await r.json(); if (ok(x)) { d = x; break; } } catch { /* next holder */ }
      }
    }
    if (!d) return false;
    const v4 = (d.protocol ?? 0) >= 4; // a protocol-3 delta commits no stats: it contributes none
    statsKnown.set(st.matchId, { rulesetId: d.rulesetId, stats: v4 ? d.stats ?? null : null, schema: v4 ? d.statsSchema ?? null : null });
    saveStats();
    return true;
  };
  /** Fetch what is missing for final matches decided by the end of `hour`, a few per call. */
  const resolveStatsUpTo = async (hour, budget = 10) => {
    for (const f of decoded) {
      if (budget <= 0) break;
      if (f.event !== 'Finalized' || f.status !== 'final' || statsKnown.has(f.matchId)) continue;
      const fh = finalHourOf(f); if (fh == null || fh > hour) continue;
      budget--; await resolveStats(decoded.find((e) => e.event === 'Settled' && e.matchId === f.matchId));
    }
  };
  /** Season stats through `hour`: every FINAL match decided by then, in Settled order, folded by its own schema. */
  const chainStats = (hour) => {
    const finals = new Set(decoded.filter((e) => e.event === 'Finalized' && e.status === 'final' && finalHourOf(e) != null && finalHourOf(e) <= hour).map((e) => e.matchId));
    const order = decoded.filter((e) => e.event === 'Settled' && finals.has(e.matchId)).sort((a, b) => a.block - b.block || a.logIndex - b.logIndex);
    const folds = {}, missing = [];
    for (const st of order) {
      const rec = statsKnown.get(st.matchId);
      if (!rec) { missing.push(st.matchId); continue; }
      if (!rec.stats || !rec.schema) continue;
      for (const [p, values] of Object.entries(rec.stats)) foldLine(((folds[rec.rulesetId] ??= {})[p] ??= {}), values, rec.schema);
    }
    const leaves = statsLeaves(folds, hour);
    return { leaves, tree: buildTree(leaves.map((l) => l.leaf)), missing };
  };
  /** The hour's anchored root (settlement v4): the FINALIZED-set results tree as every reader of the log computes it
   *  (§11.6), paired with the stats tree through that hour. */
  const epoch = (hour = hourOf(Date.now())) => {
    const ep = mb.chainEpoch(decoded, hour, (n) => blockTs.get(n) ?? null);
    const st = chainStats(hour);
    return { ...ep, resultsRoot: ep.root, statsRoot: st.tree.root, root: anchorRoot(ep.root, st.tree.root), statsTree: st.tree, stats: st.leaves, statsMissing: st.missing };
  };
  const statsProof = (rulesetId, player, hour = hourOf(Date.now()) - 1) => {
    const ep = epoch(hour);
    const row = ep.stats.find((l) => l.rulesetId === rulesetId && l.player === player);
    if (!row) return null;
    return { rulesetId, player, stats: row.stats, through: hour, leaf: row.leaf, statsRoot: ep.statsRoot, resultsRoot: ep.resultsRoot, root: ep.root, source: 'chain', complete: ep.statsMissing.length === 0,
      path: withResultsStep(proofFor(ep.statsTree, row.leaf), ep.resultsRoot) };
  };
  /** Propose the hour's root from the delegate once the hour has frozen. `force` (tests) skips the wait. */
  const propose = async (hour, { force = false } = {}) => {
    if (!epochAnchor || !hasRole('settler')) return null;
    if (!force && Date.now() < freezeAt(hour)) return null;
    if (proposedHours.has(hour)) return null;
    let ep = epoch(hour);
    if (ep.count === 0) return null;
    // every final match through the hour must be accounted for, or the stats root is this node's alone
    if (ep.statsMissing.length) { await resolveStatsUpTo(hour, 20); ep = epoch(hour); }
    if (ep.statsMissing.length) { log(`epoch ${hour}: waiting for the stats of ${ep.statsMissing.length} final match(es) before proposing`); return null; }
    // a restart forgets what it proposed; the chain does not — an hour with a finalized root needs nothing from us
    // (the desktop re-proposed a finalized hour after every restart and reported the revert as an error, 22 Sep 2026)
    try {
      const root = await call('eth_call', [{ to: epochAnchor, data: selector('rootOf(uint64)') + hour.toString(16).padStart(64, '0') }, 'latest']);
      if (root && !/^0x0*$/.test(root)) { proposedHours.add(hour); return null; }
    } catch { /* unknown: propose and let the contract answer */ }
    proposedHours.add(hour);
    const tx = await trySend(proposeCalldata(hour, ep.root, nodeId), 'propose', String(hour), epochAnchor);
    if (tx) emit('proposed', { epoch: hour, root: ep.root, count: ep.count, tx });
    return tx;
  };
  /** One receipt: every MatchBook log in it is an event we can trust. Returns true once absorbed (or failed for good). */
  const ingestReceipt = async (tx) => {
    if (ingested.has(tx)) return true;
    const rc = await call('eth_getTransactionReceipt', [tx]);
    if (!rc) return false; // not mined yet
    ingested.add(tx); pendingReceipts.delete(tx);
    const mine = sentLog.find((s) => s.tx === tx); if (mine) { mine.ok = rc.status === '0x1'; mine.gasUsed = rc.gasUsed ? parseInt(rc.gasUsed, 16) : null; mine.block = rc.blockNumber ? parseInt(rc.blockNumber, 16) : null; }
    if (rc.status !== '0x1') return true;
    for (const l of rc.logs ?? []) { if ((l.address ?? '').toLowerCase() !== contract.toLowerCase()) continue; const e = mb.decodeLog({ ...l, transactionHash: l.transactionHash ?? tx }); if (e) absorb(e); }
    return true;
  };
  /** Receipts for what this node sent (retried until mined) and for what peers hinted. Bounded per poll: a peer's
   *  hints are unverified hashes, and the gateway rate-limits one IP at ~25 req/s — our own sends go first. */
  const readReceipts = async () => {
    let reads = 0;
    for (const [tx, p] of [...pendingReceipts].sort((a, b) => Number(b[1].own ?? 0) - Number(a[1].own ?? 0))) {
      if (p.tries > 40 && Date.now() - p.since > 10 * 60_000) { pendingReceipts.delete(tx); continue; }
      if (reads++ >= RECEIPTS_PER_POLL) break;
      p.tries++;
      try { await ingestReceipt(tx); } catch { /* next poll */ }
    }
  };
  /** The ladder's log scan: SCAN_RANGE blocks per poll from a persisted cursor. A fresh node starts a little behind
   *  the head; history before that is a backfill job for later, not something a live match waits on. */
  let scanRange = SCAN_START, scanning = false, scanMs = null;
  const sizing = { range: SCAN_START, knee: null, kneeAt: 0, last: null };
  const read = async () => {
    const head = parseInt(await call('eth_blockNumber', []), 16);
    if (cursor === null) cursor = Math.max(fromBlock - 1, head - SCAN_START_BEHIND);
    if (cursor >= head) return;
    const to = Math.min(head, cursor + scanRange);
    const t0 = Date.now();
    const logs = await call('eth_getLogs', [mb.logsFilter(contract, cursor + 1, to)]);
    scanMs = Date.now() - t0;
    scanRange = nextScanRange(sizing, { span: to - cursor, ms: scanMs });
    for (const l of logs) { const e = mb.decodeLog(l); if (e) absorb(e); }
    cursor = to;
    try { writeFileSync(cursorPath, JSON.stringify({ cursor })); } catch { /* read-only data dir */ }
  };
  /** The scan runs beside the live poll, never inside it: a 16 s eth_getLogs used to sit between a Settled
   *  receipt and the attest it called for. Best effort — nothing live waits on the ladder's history. */
  const scan = async () => {
    if (scanning) return;
    scanning = true;
    try { await read(); scanError = null; } catch (e) { scanError = String(e.message ?? e); if (/timeout|timed out|aborted/i.test(scanError)) scanRange = nextScanRange(sizing, { span: scanRange, ms: Infinity }); }
    finally { scanning = false; }
  };
  /** Gossip hints: the transactions of every match this node touched in the last day — bounded by time, never by history. */
  const hints = () => {
    const cut = Date.now() - HINT_TTL_MS; const out = [];
    for (const [key, rec] of txlog) { const txs = rec.txs.filter((t) => t.at > cut); if (txs.length) out.push({ key, at: txs[txs.length - 1].at, txs: txs.map((t) => t.tx) }); else txlog.delete(key); }
    for (const [key, rec] of seenTx) {
      if (rec.at <= cut) { seenTx.delete(key); continue; }
      const mine = out.find((o) => o.key === key);
      if (mine) { for (const tx of rec.txs) if (!mine.txs.includes(tx)) mine.txs.push(tx); } else out.push({ key, at: rec.at, txs: [...rec.txs] });
    }
    // newest matches first, at most HINT_MAX of them: a busy host's day must not become every peer's heartbeat
    return out.sort((a, b) => b.at - a.at).slice(0, HINT_MAX).map(({ key, txs }) => ({ key, txs }));
  };
  /** A peer's hints are hashes we have not verified: cap what one envelope may enqueue and how much may wait,
   *  so a hostile peer can make us read a few receipts, not flood the gateway on our behalf. */
  const absorbHints = (list) => {
    let taken = 0;
    for (const h of Array.isArray(list) ? list.slice(0, HINT_MAX) : []) for (const tx of Array.isArray(h?.txs) ? h.txs.slice(0, 8) : []) {
      if (taken >= HINT_TAKE_PER_ENVELOPE || pendingReceipts.size >= RECEIPTS_MAX_PENDING) return;
      if (typeof tx === 'string' && /^0x[0-9a-f]{64}$/i.test(tx) && !ingested.has(tx) && !pendingReceipts.has(tx)) { pendingReceipts.set(tx, { since: Date.now(), tries: 0 }); taken++; }
    }
  };

  /** A settled match's delta and ledger, from whoever holds them (0.12.2, gap 3 option b): this node's own custody
   *  copy, then the host, the custodians the Settled event names and the other seats. The chain makes any source safe:
   *  the ledger must hash to the Settled ledgerHash, and a delta whose resultHash is the chain's is preferred (the
   *  result attested is this node's own replay either way). What it verified, it keeps and serves. */
  const fetchSettled = async (s, p) => {
    const fits = (d) => !!d && !d.error && typeof d.matchId === 'string' && mb.matchIdBytes32(d.matchId) === s.matchId;
    let ledger = null, delta = null, other = null;
    const take = (d) => { if (!fits(d)) return; if (d.resultHash === s.resultHash) delta ??= d; else other ??= d; };
    const mine = held(s.matchId);
    if (mine && mb.ledgerHash(mine.ledger) === s.ledgerHash) { ledger = mine.ledger; take(mine.delta); }
    const why = [];
    // the host writes the custodians: a few are worth asking, a list of every peer is not
    const holders = [...new Set([p?.hostKey ?? s.hostKey, ...(s.custodians ?? []).slice(0, CUSTODIANS_ASKED), ...(p?.panel ?? [])])].filter((k) => k && k !== nodeId);
    for (const k of holders) {
      if (ledger && delta) break;
      const a = hostAddr(k);
      if (!a) { why.push(`${k.slice(0, 8)}: no address`); continue; }
      // a host serves by its own match id; the chain key is the same 64 hex for a mesh-placed match, and /delta resolves a chain key otherwise
      const id = encodeURIComponent(s.matchId);
      const [dx, lx] = await Promise.all([delta ? null : getJson(`${a}/delta/${id}`).catch((e) => ({ error: e.message })), ledger ? null : getJson(`${a}/ledger/${id}`).catch((e) => ({ error: e.message }))]);
      take(dx);
      if (lx && !lx.error && mb.ledgerHash(lx) === s.ledgerHash) ledger = lx;
      else if (!ledger) why.push(`${k.slice(0, 8)}: ${lx?.error ?? (lx ? 'a ledger that is not the one on chain' : 'not held')}`);
    }
    delta ??= other;
    if (!ledger) throw new Error(`no holder serves the ledger on chain (${why.join('; ') || 'nobody to ask'})`);
    if (!delta) throw new Error('no holder serves the delta');
    if (!mine || mb.ledgerHash(mine.ledger) !== s.ledgerHash || mine.delta?.resultHash !== delta.resultHash) hold(s.matchId, delta, ledger);
    return { delta, ledger };
  };
  /** I sit on this match's panel and it has settled: recompute and attest what I reached. */
  const witness = async (s) => {
    if (attested.has(s.matchId) || witnessing.has(s.matchId)) return;
    const p = panels.get(s.matchId);
    const onFirst = p?.panel.includes(nodeId), onNine = escalation.get(s.matchId)?.panel.includes(nodeId);
    if (!onFirst && !onNine) return;
    if (p?.hostKey === nodeId) return;
    witnessing.add(s.matchId);
    try {
      const { delta, ledger } = await fetchSettled(s, p);
      if (onFirst) ledgers.set(s.matchId, ledger); // a seat keeps what it verified: it may have to feed the escalation
      const res = await settlement.cosign(delta, ledger);
      const ours = res.ok ? delta.resultHash : res.ours;
      if (!ours) throw new Error(`could not verify: ${res.reason}`);
      attested.add(s.matchId);
      const tx = await trySend(mb.attestCalldata(delta.matchId, nodeId, ours), res.ok ? 'attest' : 'dispute', delta.matchId);
      // A send that failed (the RPC, the fee ceiling, an empty purse) is not an answer: the seat is asked again on a
      // later pass, a few times and not more often than every ten seconds, instead of sitting silent until it is
      // slashed for a transaction that never left. A call the chain itself refuses (already attested, the window
      // closed) fails the same way each time and stops at the cap.
      if (!tx) {
        const t = attestTries.get(s.matchId) ?? { n: 0, at: 0 };
        t.n++; t.at = Date.now(); attestTries.set(s.matchId, t);
        if (t.n < ATTEST_TRIES) setTimeout(() => attested.delete(s.matchId), ATTEST_RETRY_MS).unref?.();
      } else attestTries.delete(s.matchId);
      emit('attested', { matchId: delta.matchId, agrees: res.ok, reason: res.ok ? null : res.reason, tx, escalation: !!onNine && !onFirst });
    } catch (e) { log(`matchbook: witness ${s.matchId.slice(0, 12)}: ${e.message}`); emit('witness-failed', { matchId: s.matchId, reason: e.message }); }
    finally { witnessing.delete(s.matchId); }
  };

  /** Drive every match this node has a duty on through its windows: the host first, each seat one stagger later
   *  if the chain still shows the match where the host should have moved it. A call the host already made
   *  reverts here with WrongStatus at estimateGas — one read, no transaction. */
  const drive = async () => {
    if (!driving || duties.size === 0) return;
    const now = Date.now();
    const order = (d) => (d.role === 'host' ? 0 : d.seat + 1);
    const since = clockOf;
    let head = null;
    const headBlock = async () => head ?? (head = parseInt(await call('eth_blockNumber', []), 16));
    for (const d of [...duties.values()]) {
      const late = order(d) * SEAT_STAGGER_MS;
      const once = async (what, calldata) => {
        if (d.tried[what]) return;
        d.tried[what] = now;
        const tx = await trySend(calldata, what, d.matchId);
        if (!tx) d.tried[what] = null; // WindowOpen, a hiccup, or the host got there first: the next event or window decides
        else if (d.role === 'seat') emit('backstop', { matchId: d.matchId, what, seat: d.seat, tx });
      };
      if (d.status === 'committed' && d.role === 'seat' && now - since(d, d.committedAt) > (windows.settleWindow + WINDOW_MARGIN_S) * 1000 + late) {
        await once('expire', mb.expireCalldata(d.matchId)); // the host committed and never settled: void it, so it is not "pending" for ever
      }
      if (d.status === 'settled') {
        // the host finalizes as soon as all three answered; otherwise host, then seats, once the window has passed
        const answered = d.role === 'host' ? decoded.filter((e) => e.event === 'Attested' && e.matchId === d.key && !e.escalation).length : 0;
        if (answered >= 3 || now - since(d, d.settledAt) > (windows.attestWindow + WINDOW_MARGIN_S) * 1000 + late) await once('finalize', mb.finalizeCalldata(d.matchId));
      }
      if (d.status === 'escalating' && d.drawBlock != null) {
        const headNow = await headBlock();
        if (headNow > d.drawBlock + order(d) * FEED_STAGGER_BLOCKS) {
          const copy = held(d.key)?.ledger ?? null, onChain = settled.get(d.key)?.ledgerHash;
          const ledger = ledgers.get(d.key) ?? settlement.ledger?.(d.matchId) ?? settlement.ledger?.(d.key) ?? (copy && (!onChain || mb.ledgerHash(copy) === onChain) ? copy : null);
          if (ledger) await once('escalate', mb.escalateCalldata(d.matchId, ledger));
          else if (!d.tried.noLedger) { d.tried.noLedger = now; log(`matchbook: ${d.matchId.slice(0, 12)} is escalating and this ${d.role} holds no ledger to feed it`); }
        }
        // Nobody fed it within the window, or its seed block aged out of blockhash(): void it, host first, then each seat a
        // stagger later (0.12.2). MatchBook.expire allows exactly this and slashes nobody; without it the match sat in
        // Escalating, and on every seat's duty list, until an outsider expired it.
        const unfed = d.feedBy != null && now > (d.feedBy + WINDOW_MARGIN_S) * 1000 + late;
        const seedGone = headNow > d.drawBlock + SEED_BLOCKS + order(d) * FEED_STAGGER_BLOCKS;
        if (unfed || seedGone) await once('expire', mb.expireCalldata(d.matchId));
      }
      if (d.status === 'escalated' && now - since(d, d.escalatedAt) > (windows.escalationWindow + WINDOW_MARGIN_S) * 1000 + late) await once('resolve', mb.resolveCalldata(d.matchId));
    }
  };

  let lastPoll = 0;
  const poll = async () => {
    if (polling || Date.now() - lastPoll < POLL_MS) return;
    polling = true; lastPoll = Date.now();
    try {
      if (delegated === null || !funded) await checkDelegate();
      else if (Date.now() - balanceAt > (lowLogged ? BALANCE_TTL_LOW : BALANCE_TTL)) await readBalance();
      await readParams();
      await autoEnrol();
      await readReceipts();
      await settleHeld(); // not a window this node drives: a host with drive off still settles what it holds
      pruneCustody();
      void scan();
      for (const s of settled.values()) {
        const st = statusOf(s.matchId);
        // a seat is worth answering while the contract still counts the answer: attest window (one extension) or
        // escalation window, plus a margin — not every two seconds forever for a host that went dark
        const open = st === 'settled' ? Date.now() - s.seenAt < (2 * windows.attestWindow + 60) * 1000
          : st === 'escalated' ? Date.now() - (escalation.get(s.matchId)?.at ?? 0) < (windows.escalationWindow + 60) * 1000 : false;
        if (open) void witness(s);
      }
      await drive();
      await claimRefunds();
      await stampBlocks();
      // the settler proposes every frozen hour it holds finalized matches for (the last three, in case a restart missed one)
      const h = hourOf(Date.now());
      await resolveStatsUpTo(h, 5); // fetch stats as matches finalize, so a frozen hour rarely waits
      for (const hour of [h - 3, h - 2, h - 1]) if (Date.now() >= freezeAt(hour)) await propose(hour);
    } catch (e) { lastError = String(e.message ?? e); }
    finally { polling = false; }
  };
  const statusOf = (matchIdB32) => { let st = settled.has(matchIdB32) ? 'settled' : panels.has(matchIdB32) ? 'committed' : 'none'; for (const e of decoded) if (e.matchId === matchIdB32) { if (e.event === 'Escalating') st = 'escalating'; if (e.event === 'Escalated') st = 'escalated'; if (e.event === 'Finalized') st = e.status; } return st; };

  // ---------------------------------------------------------------- fold
  const ladder = (rulesetId, manifest, { scope = 'official' } = {}) => {
    const f = mb.foldChain(decoded, rulesetId, manifest, { rulesets: mb.rulesetKeys([...new Set([rulesetId, ...rulesetIds()])]) });
    return { ...(scope === 'pending' ? f.pending : f.official), scope, cursor: { block: cursor }, counts: f.counts, source: 'chain' };
  };

  /** Player progression (protocol/progression.js) folded from the chain: official = FINAL results only;
   *  pending adds what is settled and not yet final, as a preview. The same numbers on every node. */
  const progress = (rulesetId, manifest, { scope = 'official' } = {}) => {
    const r = mb.chainResults(decoded, rulesetId, manifest, { rulesets: mb.rulesetKeys([...new Set([rulesetId, ...rulesetIds()])]) });
    return { ...progression(scope === 'pending' ? r.all : r.official, manifest), scope, source: 'chain', cursor: { block: cursor }, counts: { official: r.official.length, pending: r.all.length - r.official.length } };
  };

  const replayed = replayEvents();
  if (replayed) log(`matchbook: ${replayed} event(s) replayed from disk — ${duties.size} dut${duties.size === 1 ? 'y' : 'ies'} outstanding`);

  return {
    address, commit, settle, poll, ladder, progress, statusOf, epoch, propose, hints, absorbHints, ingestReceipt,
    // custody before settle: the host's adverts and receipts, a seat's intake, and what this node holds as a seat
    custodyAdverts, absorbCustody, acceptReceipt, held,
    // What this key sent, newest last (receipt outcome once read): the operator's ledger of settlement work.
    sent: (n = 50) => sentLog.slice(-n),
    // The last n decided matches this node holds events for, newest last — the dashboard's "recent" strip.
    recent: (n = 20) => decoded.filter((e) => e.event === 'Finalized').slice(-n).map((e) => ({ matchId: e.matchId, status: e.status, block: e.block, tx: e.tx ?? null, at: blockTs.get(e.block) ? new Date(blockTs.get(e.block) * 1000).toISOString() : null })),
    statsProof,
    proof: (matchId) => { const key = mb.matchIdBytes32(matchId); const fin = decoded.find((e) => e.event === 'Finalized' && e.matchId === key); if (!fin) return null; const ts = blockTs.get(fin.block); if (ts == null) return null; const ep = epoch(hourOf(ts * 1000)); const p = mb.chainProof(ep, key); return p && { ...p, resultsRoot: ep.resultsRoot, statsRoot: ep.statsRoot, root: ep.root, path: withStatsStep(p.path, ep.statsRoot) }; },
    chainStatus: (matchId) => ({ matchId, key: mb.matchIdBytes32(matchId), status: statusOf(mb.matchIdBytes32(matchId)), panel: panels.get(mb.matchIdBytes32(matchId))?.panel ?? null, events: decoded.filter((e) => e.matchId === mb.matchIdBytes32(matchId)) }),
    status: () => ({ contract, epochAnchor, delegate: address, delegated, funded, enrolled, purse: purse(), cursor, scanRange, scanMs, scanError, receipts: ingested.size, pendingReceipts: pendingReceipts.size, events: decoded.length, sends, lastTx, lastError, hosting: [...duties.values()].filter((d) => d.role === 'host').length, custody: custody ? { hold: custodyHold, waiting: [...duties.values()].filter((d) => d.custody).length, held: (() => { try { return readdirSync(custodyDir).filter((n) => n.endsWith('.json')).length; } catch { return custodyMem.size; } })() } : null, seated: [...duties.values()].filter((d) => d.role === 'seat').length, windows: { ...windows }, attested: attested.size, proposed: [...proposedHours], refunds: gasRefund ? { contract: gasRefund, claimed: refundsClaimed, due: [...refunds.values()].filter((r) => r.state === 'due').length, last: refundLast } : null }),
  };
}

