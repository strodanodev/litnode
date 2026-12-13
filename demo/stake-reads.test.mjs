/** Peer stake reads (node/chain.js `standings`, audit 25 Nov 2026 §4.2): one `nodeOf` per key on a v3+ NodeStake,
 *  at most 3 in flight, in the caller's order; a contract without nodeOf (v2) falls back to standingOf (+
 *  witnessEligible) and is not asked nodeOf again; an RPC failure is not taken for a v2 contract.
 *    node --test demo/stake-reads.test.mjs */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createChain } from '../node/chain.js';
import { selector } from '../protocol/keccak.js';

const STAKE = '0x' + '5'.repeat(40);
const sel = (sig) => selector(sig).slice(0, 10);
const NODE_OF = sel('nodeOf(bytes32)'), STANDING_OF = sel('standingOf(bytes32)'), ELIGIBLE = sel('witnessEligible(bytes32)');
const word = (v) => BigInt(v).toString(16).padStart(64, '0');
const addr = (a) => a.replace(/^0x/, '').padStart(64, '0');
const key = (i) => (i + 1).toString(16).padStart(64, '0');
const OP = '0x' + 'a'.repeat(40), HOT = '0x' + 'b'.repeat(40);
const ONE = 10n ** 18n;

/** A NodeStake: key i is bonded (1 token) when i is even, eligible when i % 4 === 0. */
const contract = ({ v2 = false, down = false } = {}) => {
  const stats = { calls: [], inflight: 0, max: 0, down };
  const fetchImpl = async (_url, init) => {
    const { id, params } = JSON.parse(init.body);
    const data = params[0].data, s = data.slice(0, 10), i = parseInt(data.slice(10), 16) - 1;
    stats.calls.push(s); stats.inflight++; stats.max = Math.max(stats.max, stats.inflight);
    await new Promise((r) => setTimeout(r, 5));
    stats.inflight--;
    if (stats.down) { return { status: 502, text: async () => '<html>bad gateway</html>' }; }
    const bonded = i % 2 === 0, eligible = i % 4 === 0;
    const revert = { status: 200, text: async () => JSON.stringify({ jsonrpc: '2.0', id, error: { code: 3, message: 'execution reverted' } }) };
    let result;
    if (s === NODE_OF) {
      if (v2) return revert;
      result = '0x' + (bonded ? addr(OP) + addr(HOT) + word(ONE) : addr('0') + addr('0') + word(0)) + word(1000) + word(0) + word(bonded ? 1 : 0) + word(eligible ? 1 : 0);
    } else if (s === STANDING_OF) result = '0x' + (bonded ? addr(OP) + word(ONE) + word(1) : addr('0') + word(0) + word(0));
    else if (s === ELIGIBLE) { if (v2) return revert; result = '0x' + word(eligible ? 1 : 0); }
    else return revert;
    return { status: 200, text: async () => JSON.stringify({ jsonrpc: '2.0', id, result }) };
  };
  return { stats, chain: createChain({ rpc: 'https://rpc.example/http', nodeStake: STAKE, fetchImpl }) };
};

test('v3+: one nodeOf per key, at most 3 in flight, results in the caller\'s order', async () => {
  const { stats, chain } = contract();
  const ids = Array.from({ length: 10 }, (_, i) => key(i));
  const out = await chain.standings(ids);
  assert.deepEqual(Object.keys(out), ids, 'every key, in order');
  assert.equal(stats.calls.length, 10, 'one call per key');
  assert.ok(stats.calls.every((c) => c === NODE_OF));
  assert.ok(stats.max <= 3 && stats.max > 1, `bounded concurrency (saw ${stats.max})`);
  assert.deepEqual(out[key(0)], { operator: OP, amount: ONE, active: true, eligible: true });
  assert.deepEqual(out[key(2)], { operator: OP, amount: ONE, active: true, eligible: false });
  assert.deepEqual(out[key(1)], { operator: '0x' + '0'.repeat(40), amount: 0n, active: false }, 'unbonded: the zero operator, no eligible');
});

test('v2 (no nodeOf): standingOf + witnessEligible, and nodeOf is not asked again', async () => {
  const { stats, chain } = contract({ v2: true });
  const ids = [key(0), key(1), key(2)];
  const first = await chain.standings(ids);
  assert.equal(first[key(0)].active, true); assert.equal(first[key(1)].active, false);
  assert.equal(first[key(0)].eligible, undefined, 'v2 has no witnessEligible either');
  stats.calls.length = 0;
  const second = await chain.standings(ids);
  assert.deepEqual(second, first);
  assert.ok(!stats.calls.includes(NODE_OF), 'nodeOf is not asked again');
  assert.ok(!stats.calls.includes(ELIGIBLE), 'nor witnessEligible');
});

test('an RPC failure is not a v2 contract: the next round uses nodeOf', async () => {
  const { stats, chain } = contract({ down: true }); // the RPC answers nothing: nodeOf and the standingOf fallback both fail
  const first = await chain.standings([key(0)]);
  assert.deepEqual(first, {}, 'an unreadable key is left out');
  stats.down = false; stats.calls.length = 0;
  const second = await chain.standings([key(0), key(4)]);
  assert.deepEqual(Object.keys(second), [key(0), key(4)]);
  assert.ok(stats.calls.every((c) => c === NODE_OF), 'still nodeOf');
});
