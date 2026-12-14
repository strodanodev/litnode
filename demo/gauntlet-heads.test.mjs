/** Signed log heads end to end (protocol/loghead.js, node/gauntlet.js, node/settle.js): a placed match's server
 *  posts its running head to the node, each seat signs it from its shell, and the node settles the result only when
 *  the committed log reaches every head a seat signed. A server that rewrites the log after the fact is refused.
 *    node --test demo/gauntlet-heads.test.mjs */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNode } from '../node/litnode.js';
import { generateKeypair, seal } from '../protocol/keys.js';
import { QUEUE_TAG, bucketOf, roomCodeFor } from '../protocol/pairing.js';
import { signSeat } from '../protocol/challenge.js';
import { LOGHEAD_SCHEME, signHead } from '../protocol/loghead.js';

const ROOT = process.cwd();
const PB = join(ROOT, 'rulesets', 'pickle-brawl.v1.js');
const FAKE = join(ROOT, 'demo', 'fixtures', 'fake-court.mjs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (pred, ms = 20_000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await pred()) return true; await sleep(100); } return false; };
const wsClient = (url) => new Promise((res, rej) => {
  const ws = new WebSocket(url); const got = [];
  setTimeout(() => rej(new Error(`ws ${url}: no open within 10 s`)), 10_000).unref?.();
  ws.onopen = () => res({ ws, got, send: (t) => ws.send(t), next: (pred = () => true, ms = 10_000) => until(() => got.some(pred), ms).then((ok) => ok ? got.find(pred) : null) });
  ws.onmessage = (e) => got.push(String(e.data));
  ws.onerror = () => rej(new Error(`ws ${url} failed`));
});
const post = (url, body) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

/** One placed match on a fresh node with the fake court recording a log; returns what the test needs. */
async function placedMatch(t, env = {}) {
  const tmp = mkdtempSync(join(tmpdir(), 'lith-'));
  const court = await generateKeypair();
  writeFileSync(join(tmp, 'court.json'), JSON.stringify(court));
  const cfg = { command: process.execPath, args: [FAKE], cwd: ROOT, env: { PORT: '${port}', COURT_TICKET_SECRET: '${secret}', COURT_PUBLIC_URL: '${publicUrl}', LITNODE_SEATS: '${seats}', LITNODE_URL: '${nodeUrl}', COURT_IDENTITY: join(tmp, 'court.json'), FAKE_COURT_HEADS: '1', ...env }, portRange: [7900, 7919], readyMs: 20_000, ttlMs: 60_000, ticketTtlMs: 60_000 };
  const host = await createNode({ dataDir: join(tmp, 'host'), offline: true, heartbeatMs: 200, operator: 'studio', roles: ['mesh', 'host', 'witness', 'settler'], rulesets: [PB], courts: { 'pickle-brawl.v1': [court.publicKey] }, gauntlets: { 'pickle-brawl.v1': cfg }, relayPort: null });
  t.after(async () => { await host.stop(); rmSync(tmp, { recursive: true, force: true }); });
  const [p1, p2] = await Promise.all([generateKeypair(), generateKeypair()]);
  const bucket = bucketOf(Date.now());
  for (const kp of [p1, p2]) { const e = await seal(QUEUE_TAG, { playerId: kp.publicKey, rulesetId: 'pickle-brawl.v1', tokenId: '1', mode: 'casual', bucket, region: 'lan' }, kp); assert.ok([200, 202].includes((await post(`${host.addr}/queue`, e)).status)); }
  let match = null;
  assert.ok(await until(async () => { match = (await (await fetch(`${host.addr}/match?playerId=${p1.publicKey}`)).json()).matches?.[0] ?? null; return !!match; }, 40_000), 'placed');
  assert.ok(await until(() => host.gauntlet.status().active.some((a) => a.matchId === match.matchId && a.state === 'up'), 30_000), 'court up');
  const gw = `http://127.0.0.1:${host.gauntlet.port}`, room = roomCodeFor(match.matchId);
  const claim = async (kp) => { const { challenge } = await (await fetch(`${gw}/${room}/ticket?player=${kp.publicKey}`)).json(); return (await fetch(`${gw}/${room}/ticket?player=${kp.publicKey}&nonce=${challenge.nonce}&sig=${await signSeat(challenge, kp.privateKey)}`)).json(); };
  const seats = [];
  for (const kp of [p1, p2]) { const tk = await claim(kp); const c = await wsClient(tk.ws); c.send(JSON.stringify({ ticket: tk.ticket })); assert.ok(await c.next((m) => m.startsWith('seated:'))); seats.push({ kp, c }); }
  t.after(() => { for (const s of seats) s.c.ws.close(); });
  return { host, match, seats, p1, p2 };
}

/** What the arcade shell does: fetch the latest head, sign it with the seat's key, post the signature. */
async function signLatest(host, matchId, kp) {
  const latest = await (await fetch(`${host.addr}/heads/${matchId}`)).json();
  const sig = await signHead({ matchId, seat: kp.publicKey, n: latest.n, head: latest.head }, kp.privateKey);
  return post(`${host.addr}/heads/${matchId}/seat`, { seat: kp.publicKey, scheme: latest.scheme, n: latest.n, head: latest.head, sig });
}

test('heads: the server posts them, both seats sign, the log reaches every signed head and the ledger keeps them', { timeout: 120_000 }, async (t) => {
  const { host, match, seats, p1, p2 } = await placedMatch(t);
  const [a] = seats;
  assert.equal((await (await fetch(`${host.addr}/heads/${match.matchId}`)).status), 404, 'no head before the first record');
  a.c.send('serve'); assert.equal(await a.c.next((m) => m.startsWith('head:')), 'head:200:1');
  a.c.send('hit'); assert.equal(await a.c.next((m) => m === 'head:200:2'), 'head:200:2');
  // p2 signs head 2; p1 signs head 2, then the match goes on and p1 signs head 3 too.
  assert.equal((await signLatest(host, match.matchId, p2)).status, 200);
  assert.equal((await signLatest(host, match.matchId, p1)).status, 200);
  a.c.send('smash'); assert.equal(await a.c.next((m) => m === 'head:200:3'), 'head:200:3');
  assert.equal((await signLatest(host, match.matchId, p1)).status, 200);
  const latest = await (await fetch(`${host.addr}/heads/${match.matchId}`)).json();
  assert.deepEqual(latest.signed, { [p2.publicKey]: 2, [p1.publicKey]: 3 });

  // Refusals: a stranger posting heads, a non-seat signing, someone else's signature, a head the server never posted.
  const stranger = await generateKeypair();
  assert.equal((await post(`${host.addr}/heads/${match.matchId}`, { secret: '0'.repeat(64), scheme: LOGHEAD_SCHEME, n: 9, head: 'a'.repeat(64) })).status, 403);
  assert.equal((await signLatest(host, match.matchId, stranger)).status, 403);
  const forged = await signHead({ matchId: match.matchId, seat: p1.publicKey, n: latest.n, head: latest.head }, stranger.privateKey);
  assert.equal((await post(`${host.addr}/heads/${match.matchId}/seat`, { seat: p1.publicKey, scheme: LOGHEAD_SCHEME, n: latest.n, head: latest.head, sig: forged })).status, 403);
  const made = await signHead({ matchId: match.matchId, seat: p1.publicKey, n: 3, head: 'b'.repeat(64) }, p1.privateKey);
  assert.equal((await post(`${host.addr}/heads/${match.matchId}/seat`, { seat: p1.publicKey, scheme: LOGHEAD_SCHEME, n: 3, head: 'b'.repeat(64), sig: made })).status, 409);

  a.c.send('end:11-4');
  assert.equal(await a.c.next((m) => m.startsWith('settled:')), 'settled:200:attested');
  const ledger = await (await fetch(`${host.addr}/ledger/${match.matchId}`)).json();
  assert.equal(ledger.heads.scheme, LOGHEAD_SCHEME);
  assert.deepEqual(Object.fromEntries(Object.entries(ledger.heads.seats).map(([k, v]) => [k, v.n])), { [p2.publicKey]: 2, [p1.publicKey]: 3 });
  const delta = await (await fetch(`${host.addr}/delta/${match.matchId}`)).json();
  assert.equal(delta.attestation, 'attested'); assert.ok(delta.commitments.inputsHash, 'the log was committed');
});

test('heads: a server that rewrites a record a seat signed is refused at settlement', { timeout: 120_000 }, async (t) => {
  const { host, match, seats, p1 } = await placedMatch(t, { FAKE_COURT_FORGE: '1' });
  const [a] = seats;
  a.c.send('serve'); assert.equal(await a.c.next((m) => m === 'head:200:1'), 'head:200:1');
  assert.equal((await signLatest(host, match.matchId, p1)).status, 200);
  a.c.send('end:11-0');
  const got = await a.c.next((m) => m.startsWith('settled:'));
  assert.match(got, /^settled:400:signed heads: the log does not match/);
  assert.equal((await fetch(`${host.addr}/delta/${match.matchId}`)).status, 404, 'nothing settled');
});

test('heads: with no signed head the match settles as before (a seat that never signs vouches for nothing)', { timeout: 120_000 }, async (t) => {
  const { host, match, seats } = await placedMatch(t, { FAKE_COURT_FORGE: '1' });
  const [a] = seats;
  a.c.send('serve'); assert.equal(await a.c.next((m) => m === 'head:200:1'), 'head:200:1');
  a.c.send('end:11-0');
  assert.equal(await a.c.next((m) => m.startsWith('settled:')), 'settled:200:attested');
  assert.equal((await (await fetch(`${host.addr}/ledger/${match.matchId}`)).json()).heads, undefined);
});
