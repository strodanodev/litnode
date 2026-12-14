/** Signed log heads: the players' evidence for a match a server ran (settlement rev 2 §8, Amendment 1 C2).
 *
 *  A real-time attested title (Pickle Brawl) runs its match on a match server, which records every input in a
 *  log and commits the log's bytes at the end (report.commitments.inputsHash). A head is a running hash over that
 *  log while the match runs. The server publishes its latest head to the node hosting the match, the arcade shell
 *  signs it with the player's key (the title never sees the request), and at settlement the node checks the
 *  committed log against every head a seat signed. What that buys: the server is pinned, while the match is still
 *  being played and in front of every seat, to the log up to each signed head, so it can't rewrite those records
 *  once it knows how the match went, and a custodian holding the heads can tell the committed log from a doctored
 *  one. What it doesn't: a seat never sees the log, only its hash, so a head doesn't prove the server recorded or
 *  applied anyone's inputs honestly; records after a seat's last signed head are vouched for by nobody.
 *
 *  Scheme `gzip-lines@1` (the only one): the committed log is UTF-8 text, gzipped or not. Its records are the
 *  text's lines after line 0; line 0 is a header the server writes last, so no head covers it.
 *
 *    head(0) = h('loghead', 'genesis', matchId)
 *    head(i) = h('loghead', head(i - 1), line i)        lines numbered from 1, after the header
 *
 *  h is protocol/canonical.js h: sha256 hex of 'loghead' NUL prev NUL line. A seat signs
 *  sign('head', { matchId, seat, scheme, n, head }) with its player key: the `head` tag, never `ledger`, so a head
 *  signature can't stand in for a ledger signature. Dependency-free (canonical.js and keys.js only), so it runs in
 *  the arcade shell unchanged; sdk/court carries the same chain for a court (logHeadStep). */
import { h } from './canonical.js';
import { sign, verify } from './keys.js';

export const LOGHEAD_SCHEME = 'gzip-lines@1';
export const HEAD_TAG = 'head';
/** At most this many seats' heads ride one ledger: the largest match a title takes. */
export const MAX_HEAD_SEATS = 16;

const HEX64 = /^[0-9a-f]{64}$/;
const isKey = (k) => typeof k === 'string' && HEX64.test(k);

export const headGenesis = (matchId) => h('loghead', 'genesis', String(matchId));
export const headStep = (prev, line) => h('loghead', prev, line);

/** The records of a committed log (bytes or text): its lines after the header. gunzip(bytes) → bytes when gzipped. */
export function logRecords(log, gunzip = null) {
  let bytes = typeof log === 'string' ? null : log;
  if (bytes && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    if (!gunzip) throw new Error('the log is gzipped and no gunzip was given');
    bytes = gunzip(bytes);
  }
  const text = bytes ? new TextDecoder('utf-8', { fatal: true }).decode(bytes) : log;
  return text.split('\n').slice(1);
}

/** head(n) of a record list, for every n asked: Map n → head. Throws when an n is past the end. One walk. */
export function headsAt(matchId, records, ns) {
  const want = [...new Set(ns)].sort((a, b) => a - b);
  const out = new Map();
  if (!want.length) return out;
  if (want[0] < 1 || want.at(-1) > records.length) throw new Error(`a head covers ${want[0] < 1 ? want[0] : want.at(-1)} records; the log has ${records.length}`);
  let head = headGenesis(matchId), at = 0;
  for (const n of want) {
    while (at < n) head = headStep(head, records[at++]);
    out.set(n, head);
  }
  return out;
}

/** Incremental chain for a server that writes the log: push(line) for every record, in order. */
export function createHeadChain(matchId) {
  let head = headGenesis(matchId), n = 0;
  return {
    push(line) { head = headStep(head, String(line)); n++; return { n, head }; },
    get n() { return n; },
    get head() { return head; },
  };
}

export const headBody = ({ matchId, seat, scheme = LOGHEAD_SCHEME, n, head }) => ({ matchId, seat, scheme, n, head });
export const signHead = (fields, privateKey) => sign(HEAD_TAG, headBody(fields), privateKey);
export const verifyHead = (fields, sig, seat = fields.seat) => verify(HEAD_TAG, headBody({ ...fields, seat }), sig, seat);

/** A head as the server publishes it, checked: { scheme, n, head }. */
export function cleanHead(x) {
  if (!x || typeof x !== 'object') throw new Error('a head is an object');
  if (x.scheme !== LOGHEAD_SCHEME) throw new Error(`unknown head scheme ${String(x.scheme).slice(0, 32)} (this node knows ${LOGHEAD_SCHEME})`);
  if (!Number.isSafeInteger(x.n) || x.n < 1) throw new Error('head.n must be a positive integer');
  if (!HEX64.test(x.head ?? '')) throw new Error('head.head must be 64 lowercase hex');
  return { scheme: x.scheme, n: x.n, head: x.head };
}

/** A ledger's `heads`: { scheme, seats: { <player key>: { n, head, sig } } }, structure only. */
export function cleanHeads(x, participants) {
  if (x == null) return null;
  if (typeof x !== 'object' || Array.isArray(x)) throw new Error('heads must be an object');
  if (x.scheme !== LOGHEAD_SCHEME) throw new Error(`unknown heads scheme ${String(x.scheme).slice(0, 32)}`);
  if (!x.seats || typeof x.seats !== 'object' || Array.isArray(x.seats)) throw new Error('heads.seats must be an object');
  const seats = {};
  const keys = Object.keys(x.seats);
  if (keys.length > MAX_HEAD_SEATS) throw new Error(`heads name ${keys.length} seats; at most ${MAX_HEAD_SEATS}`);
  for (const seat of keys) {
    if (!isKey(seat)) throw new Error('heads.seats are keyed by player key');
    if (!participants.includes(seat)) throw new Error(`heads name ${seat.slice(0, 12)}…, who is not a participant`);
    const s = x.seats[seat];
    const { n, head } = cleanHead({ ...s, scheme: x.scheme });
    if (!/^[0-9a-f]{128}$/.test(s?.sig ?? '')) throw new Error('a head signature is 128 lowercase hex');
    seats[seat] = { n, head, sig: s.sig };
  }
  return { scheme: x.scheme, seats };
}

/** Check a ledger's heads: every signature is the seat's, and, given the log, every head is a prefix of it.
 *  Returns { ok, reason, checked: 'signatures' | 'log' }. Never throws. */
export async function checkHeads({ matchId, heads, participants, log = null, gunzip = null }) {
  let clean;
  try { clean = cleanHeads(heads, participants); } catch (e) { return { ok: false, reason: e.message, checked: null }; }
  if (!clean) return { ok: true, reason: null, checked: null };
  for (const [seat, s] of Object.entries(clean.seats))
    if (!(await verifyHead({ matchId, seat, scheme: clean.scheme, n: s.n, head: s.head }, s.sig))) return { ok: false, reason: `the head signature of ${seat.slice(0, 12)}… is not that seat's`, checked: 'signatures' };
  if (log == null) return { ok: true, reason: null, checked: 'signatures' };
  let at;
  try { at = headsAt(matchId, logRecords(log, gunzip), Object.values(clean.seats).map((s) => s.n)); } catch (e) { return { ok: false, reason: `the log does not reach a signed head: ${e.message}`, checked: 'log' }; }
  for (const [seat, s] of Object.entries(clean.seats))
    if (at.get(s.n) !== s.head) return { ok: false, reason: `the log does not match ${seat.slice(0, 12)}…'s signed head at record ${s.n}`, checked: 'log' };
  return { ok: true, reason: null, checked: 'log' };
}
