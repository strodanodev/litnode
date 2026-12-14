/** Signed log heads (protocol/loghead.js): the running chain over a committed log's records, seat signatures over
 *  it, and the check settlement runs — every head a prefix of the log, every signature its seat's.
 *    node --test demo/loghead.test.mjs */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync, gunzipSync } from 'node:zlib';
import { generateKeypair } from '../protocol/keys.js';
import { h } from '../protocol/canonical.js';
import { LOGHEAD_SCHEME, headGenesis, headsAt, createHeadChain, logRecords, signHead, verifyHead, checkHeads, cleanHeads } from '../protocol/loghead.js';

const MATCH = 'ab'.repeat(32);
const lines = ['0 T 0 [7,"PlayerPawnPB",[],"m"]', '3 7 0 =1,2,3', '1 8 0 ,,4', '5 y 16', '0 E 9'];
const text = [JSON.stringify({ format: 'pb-court-inputs@1', finalHash: 'f'.repeat(64) }), ...lines].join('\n');
const gz = new Uint8Array(gzipSync(Buffer.from(text)));

test('the chain: genesis is per match, each record steps it, the header is outside it', () => {
  assert.equal(headGenesis(MATCH), h('loghead', 'genesis', MATCH));
  assert.notEqual(headGenesis(MATCH), headGenesis('cd'.repeat(32)));
  assert.deepEqual(logRecords(gz, gunzipSync), lines);
  assert.deepEqual(logRecords(text), lines);
  assert.throws(() => logRecords(gz), /gzipped/);
  const c = createHeadChain(MATCH);
  const seen = lines.map((l) => c.push(l));
  const at = headsAt(MATCH, lines, [1, 3, 5]);
  assert.equal(at.get(1), seen[0].head); assert.equal(at.get(3), seen[2].head); assert.equal(at.get(5), c.head);
  assert.equal(c.n, 5);
  assert.equal(at.get(1), h('loghead', headGenesis(MATCH), lines[0]));
  assert.throws(() => headsAt(MATCH, lines, [6]), /log has 5/);
  assert.throws(() => headsAt(MATCH, lines, [0]), /covers 0/);
  // A header that changed (it is written last) moves no head.
  const other = [JSON.stringify({ format: 'pb-court-inputs@1', finalHash: '0'.repeat(64) }), ...lines].join('\n');
  assert.equal(headsAt(MATCH, logRecords(other), [5]).get(5), c.head);
});

test('signatures: the `head` tag, the seat\'s key, the exact body', async () => {
  const [a, b] = await Promise.all([generateKeypair(), generateKeypair()]);
  const c = createHeadChain(MATCH); lines.forEach((l) => c.push(l));
  const fields = { matchId: MATCH, seat: a.publicKey, n: 5, head: c.head };
  const sig = await signHead(fields, a.privateKey);
  assert.equal(await verifyHead(fields, sig), true);
  assert.equal(await verifyHead({ ...fields, seat: b.publicKey }, sig), false, 'another seat');
  assert.equal(await verifyHead({ ...fields, n: 4 }, sig), false, 'another count');
  assert.equal(await verifyHead({ ...fields, matchId: 'cd'.repeat(32) }, sig), false, 'another match');
});

test('checkHeads: signatures always, the log when held; a rewritten or short log is refused', async () => {
  const [a, b, x] = await Promise.all([generateKeypair(), generateKeypair(), generateKeypair()]);
  const participants = [a.publicKey, b.publicKey];
  const at = headsAt(MATCH, lines, [3, 5]);
  const seat = async (kp, n) => ({ n, head: at.get(n), sig: await signHead({ matchId: MATCH, seat: kp.publicKey, n, head: at.get(n) }, kp.privateKey) });
  const heads = { scheme: LOGHEAD_SCHEME, seats: { [a.publicKey]: await seat(a, 5), [b.publicKey]: await seat(b, 3) } };

  assert.deepEqual(await checkHeads({ matchId: MATCH, heads: null, participants }), { ok: true, reason: null, checked: null });
  assert.deepEqual(await checkHeads({ matchId: MATCH, heads, participants }), { ok: true, reason: null, checked: 'signatures' });
  assert.deepEqual(await checkHeads({ matchId: MATCH, heads, participants, log: gz, gunzip: gunzipSync }), { ok: true, reason: null, checked: 'log' });

  // The server rewrote a record a seat signed past.
  const forged = new Uint8Array(gzipSync(Buffer.from(text.replace('=1,2,3', '=1,2,9'))));
  const r1 = await checkHeads({ matchId: MATCH, heads, participants, log: forged, gunzip: gunzipSync });
  assert.equal(r1.ok, false); assert.match(r1.reason, /does not match/);
  // A record rewritten after every signed head is not caught: a seat vouches only for what it signed.
  const late = new Uint8Array(gzipSync(Buffer.from(text.replace('0 E 9', '0 E 10'))));
  assert.equal((await checkHeads({ matchId: MATCH, heads: { ...heads, seats: { [b.publicKey]: heads.seats[b.publicKey] } }, participants, log: late, gunzip: gunzipSync })).ok, true);
  // A log cut short of a signed head.
  const short = [text.split('\n')[0], ...lines.slice(0, 4)].join('\n');
  const r2 = await checkHeads({ matchId: MATCH, heads, participants, log: short });
  assert.equal(r2.ok, false); assert.match(r2.reason, /does not reach/);
  // Someone else's signature in a seat's place.
  const bad = { ...heads, seats: { ...heads.seats, [a.publicKey]: { ...heads.seats[a.publicKey], sig: (await seat(x, 5)).sig } } };
  assert.match((await checkHeads({ matchId: MATCH, heads: bad, participants })).reason, /not that seat's/);
  // Shape.
  assert.throws(() => cleanHeads({ scheme: 'x', seats: {} }, participants), /unknown heads scheme/);
  assert.throws(() => cleanHeads({ scheme: LOGHEAD_SCHEME, seats: { [x.publicKey]: heads.seats[a.publicKey] } }, participants), /not a participant/);
  assert.throws(() => cleanHeads({ scheme: LOGHEAD_SCHEME, seats: { 'pb:air:ana': heads.seats[a.publicKey] } }, ['pb:air:ana']), /player key/);
  assert.throws(() => cleanHeads({ scheme: LOGHEAD_SCHEME, seats: { [a.publicKey]: { ...heads.seats[a.publicKey], n: 0 } } }, participants), /positive integer/);
});
