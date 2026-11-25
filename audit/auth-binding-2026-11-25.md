# Node verification, auth and binding — audit (25 Nov 2026)

Read-only. Nothing in the code was changed. Scope: `master` at `b9661e7` (0.12.6; nothing under `node/`, `protocol/` or `contracts/` changed since `5f20958`),
the contracts in `contracts/`, and the live desktop node (`http://127.0.0.1:7801/health`, 0.12.5).

**Status (25 Nov 2026, later the same day):** the three P0 items are fixed in the working tree (`CHANGELOG.md`
[Unreleased], not committed). One change from §2.1 as written: `/air/revoke` does **not** require a proof, because a
lost device cannot sign. Once binding requires the proof, revoke only reaches keys the caller bound themselves.
P1–P3 and decisions D1–D3 are open.

## Summary

- **Steps you can merge:** today an operator confirms **6 wallet prompts** to bond a node (faucet not counted), and
  two of them pay the same address. With three contract changes in the generation-4 deploy it drops to **2** (1 with
  a permit token). Generation 4 is not deployed yet and every operator re-bonds at that switch anyway. If these
  changes go in before the switch, operators do nothing extra; if they come after, everyone re-bonds a second time.
- **Optimization:** signature checks are cheap (0.17 ms each, measured). The real cost is **chain reads**. The node
  re-reads every peer's stake with 2 sequential `eth_call`s every 15 s and asks the same few questions about itself
  through 5 different calls. With 3 peers the desktop already skips 23 % of its chain ticks because the last one is
  still running. At Season Zero's 200 nodes, one stake round would take about 96 s and hold up MatchBook polling.
  The fix is to build the binding tables from contract **events**, so the cost no longer grows with the number of
  nodes. A smaller fix (`nodeOf` + bounded concurrency) fits in one release.
- **Two security gaps** sit inside the binding paths: (1) `POST /air/session` binds **any** player key it is given to
  the caller's profile, with no proof that the caller holds that key. The gas comes from the operator's hot key, the
  same purse that pays for MatchBook. (2) `POST /air/bond`
  is loopback-only but has no Origin check, so any web page open in the operator's browser can bond an unbonded node
  to the page owner's AIR account. Both are small node-side fixes.

## Live numbers (desktop node, 0.12.5)

| measure | value |
|---|---|
| uptime | 28,186 s (7.8 h) |
| peers | 3 (2 peer keys held) |
| RPC calls / failures | 71,555 / 149 → **2.5 calls/s** |
| mean RPC latency | 241 ms |
| chain half skipped (previous still running) | **6,607 of ~28,186 ticks (23 %)** |
| heartbeat `badSig` refusals | 146 |
| builds held (all re-verified at every start) | 10 |
| hot key | `0x7467…560d` = announcer **and** MatchBook delegate |

Micro-benchmark (`protocol/keys.js`, 6 KB heartbeat body, 2,000 rounds): `verify()` 0.166 ms; with the public key
imported once 0.150 ms; the `checked()` cache digest 0.053 ms.

## 1. Every binding today

| # | binding | made by | proof today | checked where | re-read |
|---|---|---|---|---|---|
| B1 | node key → operator wallet | operator wallet: `NodeStake.stake` (gen 3) / `bond` (gen 4) | **none on gen 3** (squattable, audit 21 Oct #1); gen 4: node key's ed25519 sig over chain‖contract‖operator | placement (`applyStakes`), `/cosign`, `/dispute`, chat tier, `/ro3/hosts`, arcade custody list | every 15 s, 2 calls per peer |
| B2 | node key → hot key | operator wallet: `NodeStake.setDelegate` | operator is authoritative | `node/matchbook.js:241` `mayActFor` | every minute |
| B3 | node key → announcer | operator wallet: `NodeDirectory.setAnnouncer` | operator is authoritative | `node/announce.js:42` `announcerOf` | per announce |
| B4 | node key → URL | hot key: `NodeDirectory.announce` | bonded ≥ minStake (gen 4); `/whoami` nonce for directory seeds | `admitSeed` (`litnode.js:744`) | 10 min (directory), 1 h (whoami) |
| B5 | node key → witness pool | hot key: `MatchBook.enroll` (automatic) | `mayActFor` (+ `witnessEligible`, gen 4) | MatchBook | 5 min retry |
| B6 | player key → wallet | wallet: `PlayerProfile.register` / `bindKey` | **none** (contract says so, `PlayerProfile.sol:14`) | `/queue` revocation (`litnode.js:1706`), owner fold (`settle.js:468`) | 30 s TTL per key |
| B7 | AIR `sub` → proxy wallet | node-held proxy: `register(airKey(sub))` | AIR JWT (node-verified) | `/air/resolve`, `/air/session` | per request |
| B8 | player key → AIR profile | node-held proxy: `bindKey(playerKey)` via `/air/session` | **AIR JWT only — nothing from the player key** | as B6 | as B6 |
| B9 | build → title | TitleRegistry or publisher signature | chain or `sign('build', …)` | `installRuleset` (`litnode.js:432`) | 1 min cache |
| B10 | release → install | release key + ReleaseRegistry | signature **and** registry active | `node/update.js` | hourly |
| B11 | seat → player | player key over `{matchId, room, player, nonce}` | one-time nonce | gauntlet ticket | per seat |
| B12 | local operator → node | loopback socket, no forwarding headers, Origin | see §2.2 | per route | — |

B2 and B3 authorize **the same address** (`announcer.json`, `node/matchbook.js:32`), using two contracts, two
transactions, two tools (`tools/delegate.mjs`, `tools/set-announcer.mjs`) and two status flags (`announcer.delegated`,
`matchBook.delegated`) that the node fills from two different reads.

## 2. Security findings

### 2.1 `/air/session` binds a player key the caller does not hold — medium

`node/litnode.js:1894-1906` → `node/proxy.js:166`. The route checks the AIR token. It then binds `body.playerKey`
(any 64-hex string) to **the token holder's** profile, using the proxy wallet that this node sponsors.
`/air/revoke` revokes it the same way.

- Player keys are public: every queue entry, placement and settled delta names them.
- Anyone can get an AIR account for the arcade's partner app, and AIR is on by default on every node with
  PlayerProfile configured (`litnode.js:2106`; `AIR=0` turns it off; `sdk/host/index.mjs:40` sets the partner id).
- **Effect 1, lockout:** after a bind and a revoke, every node refuses the victim's queue entries with "key revoked
  by its profile owner" (`litnode.js:1706`). The victim cannot re-bind the key (`KeyTaken`, `PlayerProfile.sol:149`).
  They have to make a new browser key and leave that key's history behind.
- **Effect 2, stolen results:** while the bind is active, the owner fold (`protocol/profile.js:62`) credits the
  victim's ranked results to the attacker's profile.
- **Cost to the attacker:** nothing, because the node pays the gas. A script that watches queue gossip can do this to
  every new guest.
- **Effect 3, the operator's purse:** the gas comes from the **hot key**. The AIR sponsor is `announcer.json`
  (`litnode.js:2107`), the same purse that pays for MatchBook. `AIR_SPONSOR_DAILY` caps it at 50 top-ups of
  0.002 zkLTC (0.1 zkLTC) a day (`node/proxy.js:46,108`), but one AIR account can spend the whole day's budget,
  because each top-up pays for about 80 `bindKey` calls. 0.1 zkLTC is more than the 0.07 the operator guide tells a
  new operator to load. The sponsor stops at 0.004 zkLTC, and genuine sign-ups on that node are refused until the
  next day.

The same bind is possible **directly on chain** (`PlayerProfile.bindKey`, no proof). There the attacker pays testnet
gas. The comment at `PlayerProfile.sol:14-16` says a false binding "earns nothing". Both effects above show that it
does.

This is not the 10 Nov audit's #7. That finding was a **stolen** token used to bind the attacker's key to the
victim's profile, and the `CUSTODY_OPERATORS` list closes it. This finding uses the attacker's **own** token to bind
the **victim's** key, and the custody list does not stop that.

**Fix, node only (P0):** require the player key's signature in `/air/session` (as built, `/air/revoke` stays
token-only; see Status). Use a new tag, e.g.
`sign('air-bind', { sub, player, at }, playerKey)`, and check that `at` is within ±5 min. The proof names the
caller's `sub`, so it cannot be reused for another account, and it needs no server-issued nonce. The cabinet already
holds the player key (`cabinet/app.js:453`).

The proof does not stop Effect 3, since an attacker can make as many keys as they like and sign for each. Also:
**cap how many keys each `sub` can bind per day** (e.g. 5), and **keep a MatchBook reserve**, so the sponsor refuses
when the hot key's purse is below N matches' worth (`purse()` already estimates matches left).

**Fix, contract (gen 4):** `PlayerProfile.register/bindKey(key, sig)` verifies an ed25519 signature over
`"litvm-profile-bind-v1" ‖ chainId ‖ contract ‖ wallet`. This is the same pattern and the same `Ed25519.sol` that
`NodeStake.bond` already uses (~565k gas, sponsored for AIR users). `airKey(sub)` cannot carry an ed25519 proof, so
it needs its own path (decision D1).

### 2.2 `/air/bond` has no Origin check — medium

The 10 Nov audit (#6) asked for `/air/bond` to be loopback-gated, and it is (`litnode.js:1913`). The same audit's #5
(CSRF through the open CORS headers) was fixed for `/update` and `/chat` but not here. CORS is `*`, and
`access-control-allow-private-network: true` is set (`litnode.js:68`), which lets public pages reach a localhost node
in Chrome. `readBody` parses any content type, so a plain `text/plain` POST from any page in the operator's browser
reaches the route without a preflight.

On a node that is not bonded yet, that page sends its owner's AIR token. The node then faucets, approves and bonds
**itself** to the attacker's proxy wallet (`node/proxy.js` `bond`), and pays all the gas. The real operator gets
`AlreadyBound` and has to rotate the node's identity. Meanwhile the attacker's proxy is the operator that Season Zero
rewards count.

**Fix (P0, one line):** add `if (!ownPage(req)) return 403` next to the loopback check.

The four local-only routes that change state each check this differently:

| route | loopback + not forwarded | Origin rule |
|---|---|---|
| `GET /bond-proof` | ✓ | this port on localhost/127.0.0.1, or the arcade |
| `POST /chat`, `POST /update` | ✓ | `ownPage`: any localhost port, or the arcade |
| `POST /restart` | ✓ | inline regex: any localhost port, **not** the arcade |
| `POST /air/bond` | ✓ | **none** |

**Consolidate:** use one `operatorOnly(req, { strictPort })` guard on every local route that changes state, with the
rule written once. That would have caught this gap.

## 3. Steps you can merge

### 3.1 One hot key, authorized once (contract, gen 4)

`NodeDirectory.announce` should accept `msg.sender == operator || NodeStake.mayActFor(nodeKey, msg.sender)` in
place of its own `announcerOf` mapping.

Removed: the `setAnnouncer` transaction, `tools/set-announcer.mjs`, `npm run host -- announce`'s delegation half,
the `announcerOf` read in `node/announce.js`, and one Setup-checklist stage. The node gets one `delegated` fact
instead of two.

Keep `announcerOf` readable if older readers need it. The node already sends announces from the delegate key.

### 3.2 Bond, delegate and fund in one transaction (contract, gen 4)

Make it `bond(bytes32 nodeKey, uint256 amount, bytes sig, address delegate) payable`. It sets the delegate and,
after all state writes, forwards `msg.value` to the delegate as gas. Optionally, `bondMessage` can include the
delegate, so the node key also confirms that the hot key is its own.

The Nodes page already has the hot-key address from `/health` (`matchBook.delegate`), and `/bond-proof` could
return it with the proof. The AIR path (`proxy.bond`) already sends
bond and `setDelegate` back to back and would also drop to one transaction.

### 3.3 Operator prompts, before and after

| | prompts | detail |
|---|---|---|
| today (gen 3, Nodes page) | **6** (+ faucet) | approve · stake · setDelegate · setAnnouncer · send 0.02 to announcer · top up hot key 0.05. The last two pay the same address. |
| gen 4 as designed | 6 (+ faucet) | `bond` replaces `stake` (`contracts/MIGRATION.md` "What every operator must redo") |
| gen 4 with 3.1 + 3.2 | **2** (+ faucet) | approve · `bond(…, hotKey){value: gas}` |
| … plus EIP-2612 `permit` on the stake token | **1** (+ faucet) | `TestLITVM` has only `approve`. The `--fresh` deploy redeploys it anyway (decision D3). |

CLI: `npm run host -- bond` and `npm run host -- announce --fund` become a single `bond`.

**Available before gen 4 (cabinet only):** merge "Delegate + fund announcer" and "Top up hot key" into one funding
step, since they pay the same address. Run the rest as one guided button. The number of prompts stays the same, but
there are fewer things to understand.

### 3.4 One secret on disk, not two (node, optional)

`identity.json` (ed25519) and `announcer.json` (secp256k1 hot key) are separate random keys. Derive the hot key from
the node seed: HKDF over `"litnode-hotkey-v1"` with an index, giving a secp256k1 key. Then restoring `identity.json`
on a new machine also restores the delegated hot key, so there is no re-delegation and no stranded gas. Keep an
existing `announcer.json` when it is present, since it is already delegated. To rotate only the hot key, bump the
index. Both files already sit in the same folder, so this adds no new exposure.

## 4. Optimization

### 4.1 The same question about yourself, five ways

Each minute the node asks the chain about **its own** key through:

- `nodeOf` (`readMyBond`, `litnode.js:822`)
- `standingOf` + `witnessEligible` (inside `standings`, since self is in `heartbeats`)
- `mayActFor(self, hotKey)` (`matchbook.js:241`)
- `announcerOf(self)` (`announce.js:42`)
- `adminIsContract` (`litnode.js:827`, every 60 s, although it only changes on `ParamsUpdated`)

A single `nodeOf` answers all of these except `adminIsContract`, because `delegate == hotKey` is the same as
`mayActFor`.

### 4.2 Peer stakes: one call each, bounded concurrency (node, one release)

`node/chain.js:181` reads `standingOf` and then `witnessEligible` for every active peer, one after another. The node
does this for all known keys every 15 s (`litnode.js:1124-1146`). The chain half of the tick (block poll, MatchBook
poll, profiles, titles) waits behind it.

| peers | calls per round today | time at 241 ms, sequential | with `nodeOf` + `mapLimit(3)` |
|---|---|---|---|
| 3 | 6 | 1.4 s | 0.2 s |
| 50 | 100 | 24 s | 4 s |
| 200 | 400 | **96 s** | 16 s |

`nodeOf` already returns operator, delegate, amount, `bondedSince`, `unbondAt`, active and eligible. It is on gen 3,
which is live. `mapLimit` already exists in `protocol/directory.js`.

### 4.3 Binding tables from events (node, the main fix)

Every binding in §1 changes only through events that already exist:

| contract | events |
|---|---|
| NodeStake | `Bound`, `Staked` (carries `total`, `lastStakedAt`), `OperatorTransferred`, `DelegateSet`, `Unbonding`, `Withdrawn`, `Slashed`, `ParamsUpdated` |
| NodeDirectory | `Announced`, `AnnouncerSet` |
| PlayerProfile | `KeyBound`, `KeyRevoked`, `Renamed` |
| TitleRegistry | `Registered`, `BuildSet`, `BuildRevoked`, `Transfer` |

Read them with **one** `eth_getLogs` per tick, with `address: [NodeStake, NodeDirectory, PlayerProfile,
TitleRegistry]` from a cursor. MatchBook already runs such a cursor, with head-lag guards and `scanRange`, so share
it. Compute the derived values locally:

- `active = amount ≥ minStake ∧ unbondAt = 0`
- `eligible = active ∧ blockTime ≥ lastStakedAt + eligibilityAge`

What this changes:

- RPC per tick stays the same whatever the mesh size; today it grows with every peer, player and directory key.
- `POST /queue` no longer waits on an `eth_call` (`litnode.js:1704`), and a revocation takes effect within a block
  instead of the 30 s TTL.
- The directory read (3 calls per key ever announced, every 10 min, `chain.js:278` + `litnode.js:733`) is replaced
  by the `Announced` history.
- `refreshProfiles` stops scanning the participants of every settled delta on every tick (`litnode.js:1154`).

Startup: fill the tables once from the per-key reads that already exist, then follow the logs. Keep a full re-read
each hour as a backstop, and log any mismatch it finds; that same re-read tests the event fold. Every node folds the
same blocks, so tables agree across nodes more closely than today's 15 s polling, which each node runs on its own
schedule.

### 4.4 Ruleset verification order and restart cost (node)

- **Trust check before the sandbox.** `installRuleset` runs the static check and a 120-tick sandbox conformance run
  (`litnode.js:425`) before the trust gate (`:432`). An unregistered, unsigned peer build therefore runs in the
  sandbox only to be refused. `hydrateMissing` already knows the advertised `rulesetId` (`:1026-1033`). Check
  registry or attestation first, then run conformance, then assert that `manifest.rulesetId` equals the advertised
  id. With `TITLE_TRUST=trusted`, untrusted code then never runs at all.
- **Restart cost.** Every cached build is conformance-tested again at every start (`:448`). Builds are never evicted
  (10 on the desktop, and the number only grows). Store the verdict per `(buildHash, litnode version)` in the sidecar
  `.json`, and redo it after an update. The trust re-check stays.

### 4.5 Not worth changing

- **Key import caching in `verify()`:** saves about 10 % (0.166 → 0.150 ms).
- **The double `checked()` in `absorb` → `mergeHeartbeats` / `mergeQueue`** (`litnode.js:1178` and `:976`): it
  repeats a 0.05 ms digest for each new envelope. Fold it into one pass only if that code is being edited anyway.

At 200 peers, gossip verification is roughly 35 ms of CPU per second. It is not the bottleneck.

## 5. Lower priority

- **Heartbeat addresses are not proven.** Directory seeds are proven with `/whoami` (`litnode.js:744`); addresses
  from heartbeats go straight into `peersKnown` (`:989`). `cabinet/custody.js` and `sdk/bridge` each run their own
  `/whoami` check. Use one `provenEndpoint(url, nodeId)` helper (1 h cache) for all of them, and prove a bonded
  peer's heartbeat address before pushing to it. The risk is low: a false address only redirects pushes, and
  `MAX_UNBONDED_KEYS` caps how many keys can do it.
- **Witness independence** (bonded, with a staking address other than the host's) is written out in four places:
  `/cosign` (`:1792`), `/dispute` (`:1785`), `witnessOne`, and the placement panel. Use one predicate.
- **`badSig` = 146 in 7.8 h with 2 peer keys.** Take one look. Possible causes: a peer whose `canonical()` differs,
  a body changed in transit, or real forgeries. The counter does not say which.
- **The harness reads the chain itself** (`sdk/host/index.mjs:214-221`). That is fine while the node is down; when
  `/health` answers, prefer it, so there is one source.

## 6. What is right — keep it

- Purpose-tagged signatures (`tag ‖ 0x00 ‖ canonical(body)`) everywhere. Raw-byte proofs carry their own domain tag
  and name chain, contract and operator.
- `/whoami` with a fresh nonce and a 120 s skew check; `/fleet` ties the proof to the document's digest.
- Gossip is verified before it is cached or forwarded, with limits on unbonded keys and a cooldown for evicted keys.
- Values read from the chain replace self-reported `operator` and `standing` before placement.
- `isLoopback` treats a loopback socket that carries forwarding headers as a tunnel caller.
- Releases need the signature **and** an active ReleaseRegistry entry.
- `/bond-proof` is limited to loopback and to this port's own origins.

## 7. Recommended order

| priority | item | where | size |
|---|---|---|---|
| P0 | 2.2 `ownPage` on `/air/bond` | node | 1 line + test |
| P0 | 2.1 player-key proof on `/air/session` and `/air/revoke`, per-`sub` bind cap, MatchBook reserve on the sponsor | node + cabinet | small |
| P0 | one `operatorOnly` guard for local state-changing routes | node | small |
| P1 | 3.1 `announce` accepts `mayActFor`, drop `setAnnouncer` | **gen-4 contracts, before deploy** | small + re-test |
| P1 | 3.2 `bond(…, delegate) payable` | **gen-4 contracts, before deploy** | small + re-test |
| P1 | 2.1 `PlayerProfile` key proof (+ `airKey` path) | **gen-4 contracts, before deploy** | medium |
| P1 | merge the two funding steps on the Nodes page | cabinet | small |
| P2 | 4.1 + 4.2 `nodeOf`, self from the same read, `mapLimit(3)`, `adminIsContract` hourly | node | small |
| P2 | 4.3 binding tables from events | node | medium |
| P2 | 4.4 trust before sandbox, cached conformance verdicts | node | small |
| P3 | 3.4 derived hot key · `provenEndpoint` · witness predicate · `badSig` look | node | small each |

P0 and P2 can ship as **0.12.7** (0.12.6 was tagged on `b9661e7` today without them). P1 contract items
change `contracts/MIGRATION.md`, the deploy tool and `demo/gen4-vm.test.mjs`, and should land before
`npm run deploy:testnet -- --fresh`.

## 8. Decisions for you

- **D1. AIR ids under a proof-checking PlayerProfile.** An `airKey(sub)` cannot sign anything. Choose between
  (a) a registrar role that may bind `airKey`s, held by the custody nodes' hot keys or one AIR registrar contract, and
  (b) leaving `airKey` binding first-come. With (b), anyone who learns a `sub` can claim it before the user's node
  does.
- **D2. Gen-4 timing.** Fold 3.1, 3.2 and the PlayerProfile proof into gen 4 now (the deploy waits for the contract
  work and tests), or deploy gen 4 as it is and do a gen 5 later, which means a second re-bond for every operator.
- **D3. Permit on the stake token.** Adding EIP-2612 to `TestLITVM` takes the bond to one prompt. The mainnet token
  has not been chosen, so whether it supports permit is open.
