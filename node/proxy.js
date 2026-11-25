/** litVM proxy wallets for AIR accounts (docs/UNIVERSAL-LOGIN.md).
 *
 *  AIR Kit gives every user a smart account on the chains AIR supports;
 *  litVM is not one of them. So a node that has verified an AIR session
 *  (node/air.js) assigns the user a PROXY WALLET on litVM: a plain key,
 *  created on first sign-in, kept under <dataDir>/proxies/, and used for
 *  exactly the transactions the mesh identity needs — mint the user's
 *  PlayerProfile with the AIR id bound to it (`airKey(sub)`), bind the
 *  browser's ed25519 key to that profile, revoke one, rename. Gas comes
 *  from the node's announcer key, which the operator already funds: the
 *  sponsor tops the proxy up before each send.
 *
 *  Custody is the node's, and the design says so: a proxy signs a fixed
 *  set of calls and nothing else — there is no "send any transaction"
 *  path. The set (docs/PUBLISHER-BONDS.md §1, §4): the profile contract;
 *  TitleRegistry as the PUBLISHER (claim a title, add or revoke a build,
 *  hand the title over — the proxy holds the ERC-721); and NodeStake to
 *  bond THIS node from the account's wallet, so the title's holder is the
 *  operator of the host that lists it (`/titles.published`). A user who later brings a real wallet on
 *  litVM binds it to the same profile; the proxy then simply stops being
 *  used. Every node can RESOLVE an AIR id to its proxy with one eth_call
 *  (ownerOfKey(airKey)); only the node that created the key can SIGN for
 *  it, and it answers `custody: 'elsewhere'` when the profile exists but
 *  the key is not here. */
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { writeAtomic } from './atomic.js';
import { keyQueue } from './sender.js';
import { join } from 'node:path';
import { randomPrivateKey, addressOf, signTransaction } from '../protocol/evm.js';
import { airKey, nameFor } from '../protocol/air.js';
import { ownerOfKeyCall, profileOfCall, nameOfCall, decodeOwner, decodeUint, decodeString, registerCalldata, bindKeyCalldata, revokeKeyCalldata } from '../protocol/profile.js';
import { titleOfCall, decodeTitle, buildStatusCall, decodeBuildStatus, registerCalldata as registerTitleCalldata, setBuildCalldata, revokeBuildCalldata, transferCalldata, titleVerdict } from '../protocol/title.js';
import { standingCall, decodeStanding, minStakeCall, stakeCalldata, approveCalldata, faucetCalldata, balanceOfCall, setDelegateCalldata, versionCall, decodeVersion, bondMessage, bondCalldata } from '../protocol/staking.js';
import { signRaw } from '../protocol/keys.js';

const TOPUP_WEI = 2_000_000_000_000_000n;     // 0.002 native: a handful of profile transactions on Liteforge
const MIN_WEI = 500_000_000_000_000n;        // top up below 0.0005
// The sponsor is the hot key that pays MatchBook (node/matchbook.js). It never sponsors below what RESERVE_MATCHES
// host matches cost at the current gas price (445k gas each, node/matchbook.js GAS_PER_MATCH), and never below
// RESERVE_FLOOR_WEI: sign-ups must not spend the gas a node needs to settle and attest (audit of 25 Nov 2026 §2.1).
const RESERVE_MATCHES = 50n, HOST_MATCH_GAS = 445_000n;
const RESERVE_FLOOR_WEI = 10_000_000_000_000_000n; // 0.01 native
const RECEIPT_TIMEOUT_MS = 60_000;

/** `signBond(bytes) → sigHex`: the node key signs a generation-4 bond proof (protocol/staking.js bondMessage).
 *  When the caller does not pass one, the node's own <dataDir>/identity.json signs — the file the node loaded its
 *  identity from — and only when its public key IS `nodeId`. */
export function createProxyWallets({ dataDir, chainId, rpc, playerProfile, sponsor, titleRegistry = null, nodeStake = null, stakeToken = null, nodeId = null, signBond = null, log = () => {}, emit = () => {} }) {
  const dir = join(dataDir, 'proxies');
  mkdirSync(dir, { recursive: true });
  const SPONSOR_DAILY = Math.max(1, Number(process.env.AIR_SPONSOR_DAILY) || 50); // gas top-ups for new AIR accounts a day, per node
  const topups = { day: 0, n: 0 };
  // Player keys one AIR account may bind a day on this node. A key proof (protocol/challenge.js airBindProblem) stops
  // binding a STRANGER's key, but keys cost nothing to make: without a ceiling one account could bind fresh keys
  // until the sponsor's day was spent (audit of 25 Nov 2026 §2.1). In memory: a restart forgives, which is fine.
  const BINDS_DAILY = Math.max(1, Number(process.env.AIR_BINDS_DAILY) || 5);
  const binds = new Map(); // sub → { day, n }
  const today = () => Math.floor(Date.now() / 86_400_000);
  const bindsLeft = (sub) => { const b = binds.get(sub); return b && b.day === today() ? BINDS_DAILY - b.n : BINDS_DAILY; };
  const noteBind = (sub) => {
    const d = today(), b = binds.get(sub);
    binds.set(sub, b && b.day === d ? { day: d, n: b.n + 1 } : { day: d, n: 1 });
    if (binds.size > 10_000) for (const [k, v] of binds) if (v.day !== d) binds.delete(k);
  };
  /** Wei the sponsor keeps for MatchBook: RESERVE_MATCHES host matches at the current gas price, at least the floor. */
  const reserveWei = async () => {
    let price = 0n;
    try { price = BigInt(await rpc('eth_gasPrice', [])); } catch { /* unknown: the floor holds */ }
    const byMatches = RESERVE_MATCHES * HOST_MATCH_GAS * price;
    return byMatches > RESERVE_FLOOR_WEI ? byMatches : RESERVE_FLOOR_WEI;
  };
  const locks = new Map();
  /** One operation per AIR user at a time: two tabs signing in together must not mint two profiles. */
  const withLock = async (sub, fn) => {
    const prev = locks.get(sub) ?? Promise.resolve();
    let release; const mine = new Promise((r) => { release = r; });
    locks.set(sub, prev.then(() => mine));
    try { await prev; return await fn(); } finally { release(); if (locks.get(sub) === mine) locks.delete(sub); }
  };

  const keyPath = (sub) => join(dir, `${airKey(sub)}.json`);
  const load = (sub) => { const p = keyPath(sub); return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null; };
  const create = (sub) => {
    const rec = { sub, privateKey: randomPrivateKey(), createdAt: new Date().toISOString() };
    rec.address = addressOf(rec.privateKey).toLowerCase();
    writeAtomic(keyPath(sub), JSON.stringify(rec, null, 2) + '\n'); // a player's custodied wallet key: whole or not at all
    log(`proxy: new litVM wallet ${rec.address} for AIR user ${sub.slice(0, 8)}…`);
    emit('proxy.created', { sub, address: rec.address });
    return rec;
  };

  // ---------------------------------------------------------------- chain
  const call = (data) => rpc('eth_call', [data, 'latest']);
  const balance = async (address) => BigInt(await rpc('eth_getBalance', [address, 'latest']));
  const receipt = async (hash) => {
    const t0 = Date.now();
    while (Date.now() - t0 < RECEIPT_TIMEOUT_MS) {
      const r = await rpc('eth_getTransactionReceipt', [hash]);
      if (r) { if (r.status !== '0x1') throw new Error(`transaction ${hash.slice(0, 12)}… reverted`); return r; }
      await new Promise((res) => setTimeout(res, 1500));
    }
    throw new Error(`transaction ${hash.slice(0, 12)}… not mined in ${RECEIPT_TIMEOUT_MS / 1000}s`);
  };
  /** Sign and send one call from `key`; the receipt, or a throw. */
  const send = async (key, { to, data = '0x', value = 0n }) => {
    const from = addressOf(key.privateKey);
    // The sponsor is the node's hot key, which MatchBook and the announce also send from: one line per key
    // (node/sender.js). Only the send stands in it; the receipt is awaited outside, so a slow block holds nobody up.
    const hash = await keyQueue(from).run('proxy', async () => {
      const [nonceHex, gasPriceHex, gasHex] = await Promise.all([
        rpc('eth_getTransactionCount', [from, 'pending']),
        rpc('eth_gasPrice', []),
        rpc('eth_estimateGas', [{ from, to, data, value: '0x' + value.toString(16) }]),
      ]);
      const raw = signTransaction({ nonce: BigInt(nonceHex), gasPrice: BigInt(gasPriceHex) * 12n / 10n, gasLimit: BigInt(gasHex) * 13n / 10n, to, value, data, chainId: BigInt(chainId) }, key.privateKey);
      return rpc('eth_sendRawTransaction', [raw]);
    });
    return { hash, receipt: await receipt(hash) };
  };
  /** Make sure the proxy can pay for a few calls; the sponsor pays. */
  const fund = async (address) => {
    if ((await balance(address)) >= MIN_WEI) return null;
    if (!sponsor) throw new Error('proxy wallet has no gas and this node has no sponsor key');
    const have = await balance(sponsor.address);
    const reserve = await reserveWei();
    if (have < TOPUP_WEI + reserve) throw new Error(`sponsor ${sponsor.address} is down to the gas it keeps for MatchBook (${have} wei, reserve ${reserve} wei) — the operator must top it up (it is the hot key on /health)`);
    // The sponsor is the purse that pays this node's MatchBook transactions. Every new AIR account costs it one
    // top-up, and signing up is open to the network: without a ceiling, sign-ups could empty the purse a node needs
    // to settle and attest (audit of 21 Oct and 10 Nov 2026). AIR_SPONSOR_DAILY top-ups a day (default 50), then
    // new accounts wait for tomorrow; existing accounts are not affected.
    const day = Math.floor(Date.now() / 86_400_000);
    if (topups.day !== day) { topups.day = day; topups.n = 0; }
    if (topups.n >= SPONSOR_DAILY) throw new Error(`this node has sponsored its ${SPONSOR_DAILY} new accounts for today; sign in at another node or try tomorrow`);
    topups.n++;
    const { hash } = await send(sponsor, { to: address, value: TOPUP_WEI });
    log(`proxy: sponsored ${address} with ${TOPUP_WEI} wei (tx ${hash.slice(0, 12)}…)`);
    return hash;
  };

  // ---------------------------------------------------------------- reads (any node can do these)
  // JSON-safe: tokenId as a decimal string (a BigInt in a reply body kills the response after its headers went out).
  const ownerOf = async (keyHex) => { const o = decodeOwner(await call(ownerOfKeyCall(playerProfile, keyHex))); return o.tokenId === 0n ? null : { owner: o.owner.toLowerCase(), tokenId: o.tokenId.toString(), active: o.active }; };
  const profileOf = async (address) => { const tokenId = decodeUint(await call(profileOfCall(playerProfile, address))); return tokenId === 0n ? null : { tokenId, name: decodeString(await call(nameOfCall(playerProfile, tokenId))) }; };
  /** What the chain says about an AIR user: its proxy (profile owner), token and name — or null. */
  const resolve = async (sub) => {
    const b = await ownerOf(airKey(sub));
    if (!b?.active) return null;
    const p = await profileOf(b.owner);
    return { address: b.owner, tokenId: b.tokenId, name: p?.name ?? null };
  };

  // ---------------------------------------------------------------- the one flow
  /** First sign-in creates the proxy, sponsors it and mints the profile with
   *  the AIR id bound; every sign-in binds the browser's player key when it
   *  is not bound yet. Idempotent. */
  const session = ({ sub, email = null, playerKey = null, keyProven = false, name = null }) => withLock(sub, async () => {
    const steps = [];
    let onChain = await resolve(sub);
    let key = load(sub);
    if (onChain && (!key || key.address !== onChain.address)) {
      // The profile exists but was minted by another node (or this node lost
      // its key): resolvable, not signable from here.
      return { sub, address: onChain.address, tokenId: onChain.tokenId, name: onChain.name, custody: 'elsewhere', playerKey: playerKey ? await ownerOf(playerKey) : null, steps };
    }
    if (!onChain) {
      key ??= create(sub);
      const existing = await profileOf(key.address);
      if (existing) {
        // Minted, but the AIR key is not bound (a crash between two steps): bind it now.
        await fund(key.address);
        const { hash } = await send(key, { to: playerProfile, data: bindKeyCalldata(airKey(sub)) });
        steps.push({ step: 'bind-air', tx: hash });
      } else {
        const who = name && /^[A-Za-z0-9 _.-]{1,32}$/.test(name) ? name : nameFor({ email, sub });
        const t = await fund(key.address); if (t) steps.push({ step: 'sponsor', tx: t });
        const { hash } = await send(key, { to: playerProfile, data: registerCalldata(airKey(sub), who) });
        steps.push({ step: 'register', tx: hash });
        log(`proxy: registered profile "${who}" for AIR user ${sub.slice(0, 8)}… at ${key.address}`);
        emit('proxy.registered', { sub, address: key.address, name: who });
      }
      onChain = await resolve(sub);
      if (!onChain) throw new Error('profile not visible after registration');
    }
    let bound = null;
    if (playerKey) {
      bound = await ownerOf(playerKey);
      if (bound && bound.owner !== onChain.address) {
        steps.push({ step: 'player-key', skipped: `bound to another wallet ${bound.owner}` });
      } else if (!bound?.active && !keyProven) {
        // The caller's token is not the key's consent: the key signs for this account (node/litnode.js /air/session).
        steps.push({ step: 'player-key', skipped: 'the browser key did not sign for this account (reload the arcade page to bind it)' });
      } else if (!bound?.active && bindsLeft(sub) <= 0) {
        steps.push({ step: 'player-key', skipped: `this account bound its ${BINDS_DAILY} keys for today on this node; try tomorrow` });
      } else if (!bound?.active) {
        await fund(key.address);
        const { hash } = await send(key, { to: playerProfile, data: bindKeyCalldata(playerKey) });
        noteBind(sub);
        steps.push({ step: 'bind-player-key', tx: hash });
        bound = await ownerOf(playerKey);
        emit('proxy.bound', { sub, address: key.address, playerKey });
      }
    }
    return { sub, address: onChain.address, tokenId: onChain.tokenId, name: onChain.name, custody: 'here', playerKey: bound, steps };
  });

  /** Revoke a browser key from the user's profile (a lost device). */
  const revoke = ({ sub, playerKey }) => withLock(sub, async () => {
    const key = load(sub); const onChain = await resolve(sub);
    if (!key || !onChain || key.address !== onChain.address) throw new Error('this node does not hold the proxy for that account');
    const b = await ownerOf(playerKey);
    if (!b || b.owner !== onChain.address) throw new Error('that key is not bound to this account');
    if (!b.active) return { sub, playerKey, revoked: true, tx: null };
    await fund(key.address);
    const { hash } = await send(key, { to: playerProfile, data: revokeKeyCalldata(playerKey) });
    return { sub, playerKey, revoked: true, tx: hash };
  });

  /** The proxy this node holds for `sub`, checked against the chain: the
   *  profile's owner must be this key, or we are not the one who can sign. */
  const held = async (sub) => {
    const key = load(sub); const onChain = await resolve(sub);
    if (!key || !onChain || key.address !== onChain.address) throw new Error('this node does not hold the proxy for that account');
    return key;
  };
  const isAddr = (a) => typeof a === 'string' && /^0x[0-9a-fA-F]{40}$/.test(a);

  // ---------------------------------------------------------------- publisher: TitleRegistry from the proxy
  /** What the chain says about a title and (optionally) one build of it. */
  const title = async (rulesetId, buildHash = null) => {
    if (!titleRegistry) return null;
    const t = decodeTitle(await call(titleOfCall(titleRegistry, rulesetId)));
    const b = buildHash ? decodeBuildStatus(await call(buildStatusCall(titleRegistry, rulesetId, buildHash))) : null;
    return { rulesetId, publisher: t.publisher ? t.publisher.toLowerCase() : null, registeredAt: t.registeredAt, buildCount: t.buildCount, build: b ? { hash: buildHash, registered: b.registered, active: b.active, revoked: b.revoked, activatesAt: b.activatesAt, ...titleVerdict(b) } : null };
  };
  /** register | set-build | revoke | transfer, signed by the account's proxy.
   *  The proxy is the ERC-721 holder; `transfer` hands the title to `to`
   *  (any wallet: a multisig, a MetaMask account, another AIR account's
   *  proxy) and this node can no longer act for it after that. */
  const publish = ({ sub, action, rulesetId, buildHash = null, to = null, activatesAt = 0 }) => withLock(sub, async () => {
    if (!titleRegistry) throw new Error('TitleRegistry is not configured on this node');
    const key = await held(sub);
    const cur = await title(rulesetId);
    const mine = !!cur.publisher && cur.publisher === key.address;
    let data;
    if (action === 'register') {
      if (cur.publisher) throw new Error(mine ? 'you already hold this title — add the build instead' : `title held by ${cur.publisher}`);
      data = registerTitleCalldata(rulesetId, buildHash);
    } else {
      if (!cur.publisher) throw new Error('title is not registered — claim it first');
      if (!mine) throw new Error(`title held by ${cur.publisher}, not your wallet ${key.address}`);
      if (action === 'set-build') data = setBuildCalldata(rulesetId, buildHash, activatesAt);
      else if (action === 'revoke') data = revokeBuildCalldata(rulesetId, buildHash);
      else if (action === 'transfer') { if (!isAddr(to)) throw new Error('transfer: `to` must be an address'); data = transferCalldata(key.address, to, rulesetId); }
      else throw new Error(`unknown action ${action}`);
    }
    await fund(key.address);
    const { hash } = await send(key, { to: titleRegistry, data });
    log(`proxy: ${action} ${rulesetId}${buildHash ? ` @ ${buildHash.slice(0, 12)}` : ''}${to ? ` → ${to}` : ''} by ${key.address} (tx ${hash.slice(0, 12)}…)`);
    emit('proxy.publish', { sub, address: key.address, action, rulesetId, buildHash, to, tx: hash });
    return { sub, address: key.address, action, rulesetId, buildHash, to, tx: hash, title: await title(rulesetId, buildHash) };
  });

  // ---------------------------------------------------------------- operator: bond THIS node from the proxy
  /** approve + stake the node's key at NodeStake's minimum from the
   *  account's proxy, then name the node's sponsor (its announcer key) as
   *  the delegate so the node can act on chain. Testnet: pulls the faucet
   *  when the proxy holds less than the minimum. Idempotent.
   *  Generation 4 (NodeStake.version() = 4): the FIRST binding is
   *  bond(nodeKey, amount, proof) — this node holds the key, so it signs
   *  the proof for the proxy's address itself; a key already bound to the
   *  proxy is topped up with stake(). Generation 3 (no version()): stake(). */
  const signProof = async (bytes) => {
    if (signBond) return signBond(bytes);
    const idPath = join(dataDir, 'identity.json');
    const id = existsSync(idPath) ? JSON.parse(readFileSync(idPath, 'utf8')) : null;
    if (!id?.privateKey || String(id.publicKey).toLowerCase() !== String(nodeId).toLowerCase()) throw new Error('this node cannot sign a bond proof for its key (no identity.json for this nodeId)');
    return signRaw(bytes, id.privateKey);
  };
  const stakeGeneration = async () => { try { return decodeVersion(await call(versionCall(nodeStake))) ?? 3; } catch { return 3; } };
  const bond = ({ sub }) => withLock(sub, async () => {
    if (!nodeStake || !nodeId) throw new Error('NodeStake is not configured on this node');
    const key = await held(sub);
    const standing = decodeStanding(await call(standingCall(nodeStake, nodeId)));
    if (standing.active) return { sub, address: key.address, bonded: true, operator: standing.operator.toLowerCase(), amount: standing.amount.toString(), steps: [], already: true };
    const minStake = decodeUint(await call(minStakeCall(nodeStake)));
    const steps = [];
    const t = await fund(key.address); if (t) steps.push({ step: 'sponsor', tx: t });
    if (stakeToken) {
      let have = decodeUint(await call(balanceOfCall(stakeToken, key.address)));
      if (have < minStake) {
        const { hash } = await send(key, { to: stakeToken, data: faucetCalldata() }); steps.push({ step: 'faucet', tx: hash });
        have = decodeUint(await call(balanceOfCall(stakeToken, key.address)));
        if (have < minStake) throw new Error(`proxy holds ${have} of the ${minStake} stake tokens needed — fund ${key.address}`);
      }
      const { hash } = await send(key, { to: stakeToken, data: approveCalldata(nodeStake, minStake) }); steps.push({ step: 'approve', tx: hash });
    }
    await fund(key.address);
    const unbound = /^0x0{40}$/i.test(standing.operator);
    if (!unbound && standing.operator.toLowerCase() !== key.address.toLowerCase()) throw new Error(`node ${nodeId.slice(0, 12)}… is bound to operator ${standing.operator}; only that wallet can add to its bond`);
    if (unbound && (await stakeGeneration()) >= 4) {
      const proof = await signProof(bondMessage(chainId, nodeStake, key.address));
      const { hash: s } = await send(key, { to: nodeStake, data: bondCalldata(nodeId, minStake, proof) }); steps.push({ step: 'bond', tx: s });
    } else { const { hash: s } = await send(key, { to: nodeStake, data: stakeCalldata(nodeId, minStake) }); steps.push({ step: 'stake', tx: s }); }
    if (sponsor) { const { hash: d } = await send(key, { to: nodeStake, data: setDelegateCalldata(nodeId, sponsor.address) }); steps.push({ step: 'delegate', tx: d }); }
    log(`proxy: bonded node ${nodeId.slice(0, 12)}… from ${key.address} (${minStake} wei)`);
    emit('proxy.bonded', { sub, address: key.address, nodeId, amount: minStake.toString() });
    return { sub, address: key.address, bonded: true, operator: key.address, amount: minStake.toString(), steps, already: false };
  });

  return { session, revoke, resolve, publish, bond, title, addressOf: (sub) => load(sub)?.address ?? null,
    status: () => ({ sponsor: sponsor?.address ?? null, sponsoredToday: topups.day === Math.floor(Date.now() / 86_400_000) ? topups.n : 0, sponsorDaily: SPONSOR_DAILY, bindsDaily: BINDS_DAILY, reserveMatches: Number(RESERVE_MATCHES), reserveFloorWei: RESERVE_FLOOR_WEI.toString(), contract: playerProfile, titleRegistry, nodeStake, stakeToken }) };
}
