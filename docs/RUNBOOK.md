# Operator runbook

What an operator does to run a litnode in the controlled multi-operator
testnet pilot, and what to do when something has to change. Everything here
is a command that exists in this repo; nothing here asks you to paste a
private key anywhere but the shell that runs one command.

## 0. Ground rules

- **Keys live in the shell, never in a file in the repo.** `DEPLOYER_KEY`,
  `OPERATOR_KEY` are read from the environment of the one command that needs
  them. The node itself holds only its ed25519 identity (`data/…/identity.json`)
  and, if delegated, an announcer key for NodeDirectory. The release key
  (`~/.litnode/release-key.json`) and a bridge's relay key
  (`~/.litnode/bridge-key.json`) live outside the repo.
- **A key that was ever pasted into a chat, a ticket or a log is exposed.**
  Treat everything it controls as untrusted until rotated (§5). `npm run
  authority` tells you what that is.
- **Every node runs the same code on the same protocol version.** A peer
  on another `PROTOCOL_VERSION` is heard and listed as incompatible; it is
  never placed and never witnesses. Upgrade the fleet together (§4).

## 1. Configure (`node.env`)

| Key | What |
|---|---|
| `OPERATOR`, `ROLES`, `REGION`, `PORT`, `HOST`, `PUBLIC_ADDR` | identity and reachability (README) |
| `RULESETS` | the builds this node hosts (local files: always loaded, this is your choice) |
| `TITLE_TRUST` | `trusted` (default): builds from peers load when `TitleRegistry` says the build is registered under its title and active, or with a signature by a key in `TRUSTED_PUBLISHERS`; `open`: any conformant build (the sandbox is the only boundary) |
| `TITLE_REGISTRY` | the TitleRegistry address (default: `contracts/deployed.testnet.json`). A title is an ERC-721; its holder registers builds with `npm run publish:title`. `/titles.published` = the holder runs a bonded host for it; unset → `null` |
| `TRUSTED_PUBLISHERS` | comma list of publisher ed25519 keys (default: the litVM release key) — the operator's override when a build is not on chain. Sign your own builds with `npm run sign:build -- rulesets/<id>.js` |
| `SANDBOX_TIMEOUT_MS`, `SANDBOX_MEMORY_MB` | the title sandbox's deadline (default 10 s) and heap ceiling (default 256 MB). `/health.sandbox` reports runs, kills and failures |
| `LEDGERS_PER_MIN`, `MAX_REMOTE_INTAKES`, `CASUAL_STORE_MB` | what callers from the network may ask of `POST /ledger`: signed-looking submissions a minute per caller (default 60; unsigned is fixed at 10), submissions settling at once (8), and megabytes of unplaced player-signed casual ledgers kept before new ones are refused with 507 (1024). `/health.settlement.casualStore` reports the last. This machine is exempt from all three |
| `AIR_SPONSOR_DAILY` | gas top-ups for NEW AIR accounts a day (default 50). The sponsor is this node's hot key, the one that pays MatchBook; `GET /air` reports `sponsoredToday`. It never sponsors below a MatchBook reserve: 50 host matches at the current gas price, at least 0.01 zkLTC |
| `AIR_BINDS_DAILY` | player keys one AIR account may bind on this node a day (default 5). Each bind needs the key's own signature; this caps an account that makes keys to spend the sponsor |
| `RELAY_KEYS` | relay keys whose signed submissions this host settles as `relay` provenance. `npm run bridge -- key` prints a bridge's key and this line |
| `COURTS` | `rulesetId:key[,key];rulesetId:key` — courts this operator authorizes for attested titles |
| `ERC6699` | ERC6699Registry **v2** address; ranked characters are read from it at the placement's block. Unset until v2 is deployed |
| `RELEASE_CHANNEL` | `stable` (default) or `canary` (§4) |
| `TUNNEL`, `RELAY_PORT`, `UPNP`, `NODE_DIRECTORY`, `ANNOUNCE` | reachability and discovery (README) |

## 2. Run and watch

```bash
npm run node                     # dashboard; q quit · g gossip · l log · p peers · u update
```

A task install (`install-task.cmd`) has no dashboard. The node records its
PID in `data/<operator>/node.pid`. `restart-node.cmd` asks the node to exit
(`POST /restart`, accepted from this machine only and from no other site in
its browser; no admin needed, even for a node started elevated) and the
wrapper brings it back on the current code and `node.env`; a node too old
for `/restart` is ended by its PID instead, which needs an admin prompt when
the task runs elevated. `stop-node.cmd` ends the task's wrapper first so it
stays down. `schtasks /End` alone ends only the wrapper — the node keeps
running and holds the port; `POST /restart` (or `restart-node.cmd`) frees it,
and the next wrapper takes over within a minute.

`GET /health` says: `protocol`, `bonded`, `sandbox`, `trust`, `registry`,
`incompatible` (peers on another protocol), `refused` (builds refused).
`GET /peers` lists the incompatible peers by version. `GET /titles` is what
the mesh hosts. `GET /leaderboard?ruleset=` is the OFFICIAL ladder (ranked,
placed, player-signed or court-attested, independently witnessed, undisputed);
add `&scope=all` to see everything, labelled.

A **dispute** (`DISPUTED <matchId> by <witness>` in the log, `verification:
disputed` on the delta) means an independent node replayed the same ledger
and reached a different commitment. Nothing is adjudicated automatically:
the delta stays off the official ladder while disputes ≥ agreeing
co-signatures. Compare `GET /delta/<id>` on both nodes (`fields` in the
witness log names what differed), check both hold the same build hash and
the same registry block, and if the host is wrong, the host's operator is
the one to answer for it — the slashing path is designed, not automated.

## 3. Evidence

```bash
npm run custody -- export data/<operator> out.tar     # builds, ledgers (+ descriptor envelopes), deltas, frozen epochs
npm run custody -- verify data/<operator>              # every commitment recomputes; every frozen leaf matches its batch
```

Give the archive to anyone: a node started on it alone serves the deltas,
ledgers and finalized proofs (`demo/custody.test.mjs`). Epochs freeze 15
minutes after the hour; a proof reports `status: finalized` and the witness
set as of the freeze. Late co-signatures land on the delta, never on the leaf.

To anchor a frozen hour on chain (EpochAnchor v2 only):

```bash
OPERATOR_KEY=… node tools/anchor-epoch.mjs http://127.0.0.1:7801 <epochHour>
```

The root finalizes on chain when `quorum` distinct bonded operators propose
the same one; the tool reports support and refuses an open (unfrozen) hour.

## 4. Releases: staged rollout, rollback

- Publish a canary first: `npm run release -- --channel canary` publishes a
  GitHub PRERELEASE carrying `release-canary.json`; only nodes with
  `RELEASE_CHANNEL=canary` see it (they find the newest prerelease through
  the releases API; GitHub's `latest` never points at a prerelease, so
  stable nodes cannot even fetch it). Run at least one canary node per operator for a full epoch
  (an hour) and watch `/health.incompatible` on stable nodes — a protocol
  bump shows up there immediately.
- Then `npm run release` (stable). Nodes check hourly and apply on request
  (`u`, the cabinet's Nodes page from localhost, or `update.cmd`).
- A manifest names its `protocol`; a node refuses a release that would drop
  it to an older protocol.
- **Rollback:** `update.cmd --rollback` (or `POST /update {"rollback":true}`
  from localhost) restores the previous CODE from `.previous/` — one step,
  no network — and restarts. `data/`, `node.env` and logs are never touched
  by either direction.

## 5. Rotating authority

### 5.1 Release key

Generate the next key (`npm run keygen` writes a keypair; move it to
`~/.litnode/release-key.next.json`), then publish ONE release signed by the
current key that carries the rotation:

```bash
npm run release -- --rotate-to <next public key>
```

Every node that takes that manifest persists the new key
(`data/…/release-keys.json`). Swap the files, and on the following release
retire the old one: `npm run release -- --retire <old public key>`. A
manifest signed by a retired key is refused everywhere; a manifest that tries
to rotate from an unaccepted key is ignored (`demo/update.test.mjs`).

### 5.2 Operator wallet (the exposed deployer)

What it still holds: `npm run authority` (read-only; writes
`audit/authority-<block>.json`). As of block 51790431 that is NodeStake's
`slasher` and `treasury` and the operator binding of the desktop node key,
plus everything v1 EpochAnchor / ERC6699Registry leave open to anyone.

NodeStake v1 binds a node key to its first operator forever, so the clean
rotation is a **fresh v2 deployment from a new wallet** (`contracts/MIGRATION.md`):

```bash
# new wallet W2 funded with zkLTC; DEPLOYER_KEY = W2, in this shell only
npm run deploy:testnet -- --fresh --quorum 2     # v2 set; old addresses archived
npm run bond -- <nodeId>                          # every node key, from W2
npm run announcer -- <nodeId> <announcerAddr>     # re-delegate each node's announcer
```

then copy the new addresses into `cabinet/config.js` `CHAIN`, redeploy the
cabinet, restart nodes (they read `contracts/deployed.testnet.json`), and run
`npm run authority` again: the exposed address should hold nothing. With v2
in place a future rotation is one call per node
(`NodeStake.transferOperator`) and one `setParams` — no redeploy.

### 5.3 Relay key, courts, publisher keys

Generate a new key, add its public half to `RELAY_KEYS` / `COURTS` /
`TRUSTED_PUBLISHERS` on every node that should accept it, restart, then
remove the old one. Results already settled keep the key they were settled
with in `relay.id` / `attestor`; nothing is rewritten.

## 6. Bringing up another operator

The operator's own steps are [OPERATORS.md](OPERATORS.md). From the
pilot team's side:

1. They install on a machine with its own line (not the publisher's LAN),
   `ROLES=mesh,host,witness,settler`, a unique `OPERATOR`.
2. They bond from **their own wallet** (the Nodes page's Operator panel,
   or `npm run host -- bond` with their key in their shell). Two nodes
   bonded by the same wallet are one operator and cannot witness each
   other.
3. For a seed: `TUNNEL=quick` or a real address, and a delegated, funded
   announcer. Readers challenge `/whoami` before using it.
4. To host gameplay without the publisher: `GAUNTLET_SERVERS=agent-fighter.v1`
   and `GAUNTLET_GATEWAY_PORT=8478` (OPERATORS.md step 6). The node runs
   Agent Fighter's match server per hosted match, with no database and no
   publisher key. Each match's process output is kept in
   `<DATA_DIR>/gauntlet-logs/<rulesetId>/<matchId>.log` (4 MB per file, the
   newest 100 per title; `GAUNTLET_LOG_MAX_MB`, `GAUNTLET_LOG_KEEP`,
   `GAUNTLET_LOGS=0` for none), and `/gateway` on the gateway port names each
   running match's file. Read it first when a hosted match misbehaves.
5. Check from your node: `/peers` shows it fresh, bonded and
   protocol-compatible; `npm run fleet` shows its telemetry; a placed
   match draws it; its attestations land on MatchBook.

Ranked results go on chain only once four operators (four wallets) have
fresh bonded nodes: a host and three witnesses.
