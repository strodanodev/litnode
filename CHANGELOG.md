# Changelog

All notable changes to litnode and the LIT GAMES cabinet. Format loosely
follows [Keep a Changelog](https://keepachangelog.com/).

## [0.12.8] — 2026-12-16 — signed log heads for gauntlet matches; arcade redesign

### Arcade redesign (cabinet only; redeploy the arcade)

- **One look with the Control Plane**: charcoal surfaces, one accent, the LITVM Games logo in the header, app icons,
  favicons and share card. The CRT backdrop is gone (`bg.js`).
- **One Play page**: Home and Arcade merge into `#/play` (`#/home` and `#/games` redirect). Nav is Play, Ranks,
  Cards; a status chip with a menu replaces Nodes and Download; `#/node` is a short status card with the full
  dashboard under Operator tools.
- **The arcade goes back to this PC's node when it returns** (`tryLocal`): a page that fell back to a seed asks
  `127.0.0.1:7801/health` every 30 s and switches back as soon as it answers. A typed node address or a page served
  by a node is left alone.

### Signed log heads for gauntlet matches (architecture §8 / Amendment 1 C2; standard §8.1)

Protocol 4, unchanged; nothing to register. A node without this ignores heads; a court without them settles as
before.

- **A match server pins its log while the match is played** (`protocol/loghead.js`, scheme `gzip-lines@1`): a
  running hash over the committed log's records (its lines after the header). The server posts it to
  `POST /heads/<matchId>` on its node with the run's secret; heads only move forward.
- **The arcade signs it for the player** (`cabinet/app.js` `startHeads`): every 5 s, for the placed match it
  launched, the shell reads `GET /heads/<matchId>` from the placement's host and signs the latest head with the
  player key, tag `head` (never `ledger`), posting it to `POST /heads/<matchId>/seat`. The title takes no part.
- **Settlement checks the log against them** (`node/settle.js` `checkAttested`): the node puts what its seats signed
  in the stored ledger as `heads`, a submitter's own are dropped, and the host refuses the result when the log is
  missing, a signature is not the seat's, or the log does not reach or match a signed head. Witnesses check the
  signatures, and the log when they hold it. Heads don't raise the proof level yet; `verified` is 0.13.0.
- Tests: `demo/loghead.test.mjs`, `demo/gauntlet-heads.test.mjs` (a fake court that records, posts heads and, in
  one case, rewrites a signed record: refused).

## [0.12.7] — 2026-12-13 — audit P0: player-key proof for AIR binds, /air/bond origin check; peer stakes in one read

### Faster peer stake reads — audit of 25 Nov 2026 (§4.2, P2)

- **One `nodeOf` per peer, three in flight** (`node/chain.js` `standings`). The node read `standingOf` and then
  `witnessEligible` for every peer, one after another, every 15 s, and the chain half of the tick (blocks, MatchBook,
  profiles, titles) waited behind it: about 96 s per round at 200 peers. `nodeOf` answers both on generation 3
  (live) and 4. A contract without it (v2) falls back to the old two reads and is not asked again; an RPC failure is
  not taken for a v2 contract. Test: `demo/stake-reads.test.mjs`.

### Security — audit of 25 Nov 2026 (`audit/auth-binding-2026-11-25.md`, P0)

Protocol 4, unchanged. Node and cabinet both changed: an arcade page from before this release still signs in, but
its browser key is not bound until the page is reloaded from a release that carries this (redeploy the arcade).

- **A node binds no player key without that key's signature** (`POST /air/session`, `node/proxy.js`). The AIR
  token says who is asking, not whose key it is, and player keys are public (queue entries, placements, deltas): any
  AIR account could bind a stranger's key to its own profile, revoke it, and every node then refused that key's
  queue entries ("key revoked by its profile owner"); while bound, the owner fold credited the stranger's ranked
  results to the attacker's profile; and the node paid for it from its hot key. The arcade now sends `proof`
  (`protocol/challenge.js` `signAirBind`: tag `air-bind`, body `{ sub, player, at }`). A wrong or stale proof is
  403; no proof gets the profile with the key left unbound (`steps: player-key, skipped`). Revoking needs no proof
  (a lost device cannot sign; only a key bound to the caller's own profile, with its proof, can be revoked).
- **One AIR account binds at most `AIR_BINDS_DAILY` keys a day on a node** (default 5). Keys cost nothing to make,
  so a proof alone would not stop one account from spending the sponsor's day.
- **The AIR sponsor keeps a MatchBook reserve** (`node/proxy.js`). The sponsor is the hot key that pays commits,
  settles and attests; it no longer tops up a proxy below 50 host matches at the current gas price (at least
  0.01 zkLTC). It used to stop at 0.004.
- **`POST /air/bond` refuses pages on other sites** (`node/litnode.js`). It was loopback-only, but CORS is open (private
  network included) and a plain-text POST needs no preflight: any site open in the operator's browser could bond
  an unbonded node to its own AIR account, the node paying gas, faucet and stake. Left over from the 10 Nov audit's
  CSRF fix, which covered `/update` and `/chat` only.
- **One operator rule for every local route that changes something** (`operatorRefusal` / `refuseUnlessOperator` in
  `node/litnode.js`): this machine, not relayed, and the operator's own page or none. `/bond-proof` (this port's
  pages and the arcade), `/chat`, `/update` (any localhost page and the arcade), `/restart` (localhost pages only) and
  `/air/bond` used four hand-written checks; the refusal wording is now the same everywhere.

Tests: `demo/air.test.mjs` (proof vectors; a stranger's key, a forged, replayed and stale proof; the daily cap; the
reserve; `/air/bond` from three foreign origins).

## [0.12.6] — 2026-11-25 — audit P1/P2 fixes; AIR sign-in to listed nodes only; explorer and faucet moved to Zeeve

Protocol 4, unchanged: no contract, result hash, heartbeat or proof level changes, so 0.12.x nodes stay peers. Node and
cabinet both changed: redeploy the arcade with the release that carries this. From the audit of 10 Nov 2026
(`audit/audit-2026-11-10.md` §3, P1 and P2).

### Security

- **The arcade page has a content security policy** (`cabinet/headers.js`, `cabinet/vercel.json`, the node's static
  server, `npm run cabinet`). Scripts run from the page's own origin only: no inline script, no inline handler, no
  `eval`. An injected `<script>` or `on…=` attribute, from a peer's title listing, a node's answer or NFT metadata,
  does not run, so the player key in the page's storage stays out of its reach. Also `object-src 'none'`,
  `base-uri 'self'`, `frame-ancestors` (the arcade's own sites and this machine) and
  `Referrer-Policy: strict-origin-when-cross-origin`. The page already had one module script and no inline handlers;
  `demo/cabinet.test.mjs` now fails if either changes, or if `vercel.json` and `headers.js` differ.
- **`cabinet:init` gives the AIR id and email only to an arcade-login title, at its own origin** (`cabinet/app.js`).
  They went to every framed title, posted with target `'*'`: a peer-listed or third-party title, or a page a title
  redirected to, read the player's email. Every title still gets the public half (player key and name, node, chain,
  match, and the profile's address, token and name); `air.id` and `air.email` are `null` there. A title marked
  `login: 'arcade'` gets a second init with both, posted to its own origin.
- **The verifier child has no `process` escape hatch** (`node/verifier-child.mjs`). The resolve hook refused network
  builtins for `import` and `require`, but `process.getBuiltinModule('net')` went past it and `process.kill()` could
  signal the node. Both are removed before the bundle loads, with `binding`, `dlopen` and the rest the title sandbox
  has always removed; the environment is empty. FLOOD CONTROL's registered verifier still reproduces its run.
- **The AIR gas sponsor has a daily ceiling** (`node/proxy.js`). Each new AIR account costs the sponsor one top-up,
  the sponsor is the key that pays this node's MatchBook transactions, and signing up is open to the network.
  `AIR_SPONSOR_DAILY` (default 50) new accounts a day per node; past it a new account gets a clear refusal, existing
  accounts are unaffected. `GET /air` reports `sponsoredToday` and `sponsorDaily`.

### Fixed

- **State files are written whole or not at all** (`node/atomic.js`). Deltas, ledgers, frozen epochs, logs, the node
  identity, the hot key, AIR proxy keys, the accepted and retired release keys, MatchBook duties and custody copies
  were written in place; a crash or a full disk mid-write left half a file. They are now written to a temp file,
  flushed and renamed over the target.
- **A file that does not parse no longer stops the node at start** (`node/settle.js`). One torn delta used to throw
  before the node listened. It is now moved aside as `<file>.corrupt-<time>`, named in the log, and skipped; every
  other result is served.
- **One transaction at a time per signing key, across modules** (`node/sender.js`). MatchBook, the NodeDirectory
  announce and the AIR sponsor's top-ups all send from the node's hot key, and each chose its own nonce. An announce
  or a top-up between two MatchBook sends made the next commit or attestation carry a used nonce: refused, and lost.
  All three now stand in one line per key; MatchBook re-reads its nonce after another module's send, and a send
  refused over its nonce is tried once more with a fresh count.
- **An attestation whose transaction did not go out is sent again** (`node/matchbook.js`): up to five tries, ten
  seconds apart. The seat used to be marked as answered before the send, so a failed send left it silent.
- Tests: `demo/durability.test.mjs` (new), `demo/cabinet.test.mjs`, `demo/verifier.test.mjs`, `demo/air.test.mjs`.

- **The arcade gives a player's AIR sign-in token to listed nodes only** (`cabinet/custody.js`). The token is a bearer
  credential with no audience in it, and it went to whichever seed the arcade had picked: a seed proves who it is,
  not that it is honest, and could present the token to another node as the player. It now goes to the node that
  served the page, a node on the visitor's own machine, or a node that proves its key over https and whose bond,
  read from the chain by the page, is held by a wallet in `CUSTODY_OPERATORS` (the publisher's, to start). When the
  page talks to any other node, sign-in uses a listed operator's announced seed instead; with none in reach the
  player stays signed in to AIR and the litVM profile is set up when one is back. Publishing and bonding from the
  AIR wallet go through the same check. Tests: `demo/custody-list.test.mjs`.

### Changed

- **Explorer and faucet moved to Zeeve** with the RPC: `https://explorer.testnet.liteforge.zeeve.net` and
  `https://faucet.testnet.liteforge.zeeve.net`, in `contracts/deployed.testnet.json`, the arcade, the tools' output
  and the docs. Caldera's explorer answers 404 since the chain moved, which had left the arcade's Cards page and every
  explorer and faucet link dead. The new explorer serves the same API on the same chain (checked against the RPC
  head, MatchBook's address and the Rapture Cards collection); its token list takes 12 to 17 s, so the Cards page
  now waits 30 s for it, not 12.

Not in this patch: the play frames are not sandboxed yet. That could not be checked against the live titles from a
local page; it is on branch `frame-sandbox` for a preview deploy.

### Added

- **Rapture TCG in the arcade** (`cabinet/config.js`, `covers/rapture-tcg.jpg`): tcg.litvm.games in the window, with
  `login: 'arcade'` so its champion unlocks follow the player's AIR sign-in. Ruleset `rapture-duel.v11` (build
  `ebe6c8ee…`, active on TitleRegistry since 18 Nov 2026) gives it a leaderboard tab; `queue: false`, because the game
  queues ranked from its own Ranked page with its own player key and does not take an arcade-placed launch. Cabinet
  change: redeploy the arcade to list it.

## [0.12.5] — 2026-11-12 — audit P0 security fixes; litVM RPC moved to Zeeve (Caldera dropped)

Protocol 4, unchanged: no contract, result hash, heartbeat or proof level changes, so 0.12.x nodes stay peers. The node
changed (the security fixes below, from the audit of 10 Nov 2026, `audit/audit-2026-11-10.md` §3 P0) and so did the
cabinet: redeploy the arcade with the release that carries this.

### Changed

- **litVM's RPC is Zeeve's `https://rpc.testnet.liteforge.zeeve.net/`** (`contracts/deployed.testnet.json`, so the
  node, the tools, the arcade's `contracts.json` and every title that reads it). Same chain (4441), same contracts.
  Caldera's `https://liteforge.rpc.caldera.xyz/http` stopped advancing at block 69,908,990 (03:50Z, 11 Nov 2026)
  while still answering, so a node on it saw no new block, beacon or MatchBook event. Both Caldera endpoints are
  dropped, `rpcFallback` included: the node fails over when an endpoint errors, not when its head stops, so a Caldera
  fallback serves a frozen chain the first time Zeeve times out (seen on the desktop within a minute of switching). An
  install with `RPC=` or `RPC_FALLBACK=` naming Caldera in `node.env` must change it by hand.
- **The ladder's log scan sizes its range by throughput** (`nextScanRange`, `node/matchbook.js`). Zeeve answers
  `eth_getLogs` in ~2.7 s however small the range (plus ~0.02 s a block); the old rule halved past 3 s, pinned it at
  4 blocks a call and the cursor fell behind the chain within a minute. The range now grows while a bigger one scans
  more blocks a second (up to 256), steps back and holds at a knee (Caldera's ~20 blocks) for ten minutes, and halves
  past 10 s or a timeout. Zeeve times out on ranges it has not indexed yet (some of 10–11 Nov): a node whose cursor
  sits there can be moved past by setting `matchbook-cursor.json` near the head and restarting; nothing live waits on
  the scan. `sdk/court`'s `DEFAULT_RPCS`,
  the cabinet's and tools' defaults and the docs follow.

### Security

- **`update.cmd` now asks ReleaseRegistry, as the running node always has** (`tools/update.mjs`, `registryFor` in
  `node/update.js`). The manual updater built its updater with no registry, so it applied any release the release key
  had signed: the leaked-key case the registry exists for. It now reads `statusOf(zipHash)` from the install's
  `contracts/deployed.testnet.json` (or `RELEASE_REGISTRY` / `RPC` / `RPC_FALLBACK` in `node.env`) and refuses a release
  that is unregistered, pending, revoked, or whose registry cannot be read. Ungated only where the node is too: no
  registry in the install, or `OFFLINE`.
- **A key rotation is taken only from a release the registry holds active** (`node/update.js`). `rotateTo` and `retire`
  were applied as soon as the manifest's signature checked, before the registry was asked, so one leaked release key
  could add its own successor and retire the pinned key on every node within the hour without registering anything.
  Without a registry (tests, offline meshes) rotation works as before.
- **Ledger intake from the network is budgeted per caller and bounded** (`POST /ledger`).
  - Behind a tunnel every request arrives from cloudflared on 127.0.0.1, so the per-address budget was one bucket for
    the whole internet. The caller is now cloudflared's `cf-connecting-ip`, believed only on a loopback socket.
  - A submission that *claims* signatures, a relay or a court skipped the budget, though the claim is only checked
    after the replay. Such submissions now have their own budget (`LEDGERS_PER_MIN`, default 60 a caller; unsigned
    stays at 10).
  - At most `MAX_REMOTE_INTAKES` (8) network submissions are in the sandbox or waiting on it at once; the next gets
    503. Open intake can no longer queue ahead of the replays this node owes as a witness.
  - Unplaced replayable results that players (not a relay, not a court) signed are counted against a store quota,
    `CASUAL_STORE_MB` (default 1024). Past it a network caller gets 507 until the operator makes room; placed,
    relay-signed and attested results are never counted or refused. `/health.settlement.casualStore` reports it.
  - The operator's own machine has no budget, cap or quota, as before.
- **A witness advert is followed only to the address its host's signed heartbeat carries** (`node/litnode.js`).
  Adverts arrive unsigned in any gossip message; each one this node was drawn for made it GET an address the advert
  named, loopback and LAN included, and buffer whatever came back. Now: no heartbeat from that host at that address,
  no request; two adverts are worked at once with a queue of 64 (8 a host), the rest dropped until the host
  advertises again; a peer's delta, ledger, log and build are read through `fetchCapped`, which stops at a size.
- **`POST /update` and `POST /chat` refuse other sites' pages.** Both were loopback-only but took any `Origin`, and
  CORS here is open: a page in the operator's browser could roll the node back and restart it, or speak with its key.
  They now answer this machine's own pages (any port on localhost, so the cabinet and the Control Plane), the hosted
  arcade, and callers with no `Origin`; `/restart` and `/bond-proof` already did.
- **`POST /air/bond` answers this machine only.** Through the tunnel, any AIR account could have its node-custodied
  proxy bind an unbonded node's key and stand as its operator.
- **A host pays a MatchBook commit only for a placement the mesh could have made** (`absorbMatch`, `commitIfHost`).
  One bonded key could sign ranked placements of its own invention naming any host, and that host committed each one:
  its purse spent a commit at a time. Now a ranked placement naming this node is adopted only when its id is what its
  beacon derives for its two players, and a placement another key computed is committed only when its beacon is this
  node's own for the bucket, from the same source. A peer that pinned another beacon is still adopted into the book
  (the earlier placement stands for the players) and shows `commitSkipped` on `GET /match`, so the players' pages
  launch casual at once; its seats would have refused that descriptor on the same check.
- Tests: `demo/hardening.test.mjs` (six new cases), `demo/update.test.mjs` (the gate and the rotation),
  `demo/air.test.mjs`, `demo/matchbook-node.test.mjs` (the forged placement costs no commit).

Not in this patch (same audit, P1): the AIR token is still a bearer credential any seed can replay; `cabinet:init`
still posts the AIR email to every framed title; no CSP; transactions are not retried; the verifier child keeps
`process`. An existing install whose scheduled task was registered elevated stays elevated until re-registered.

### Added

- **Cards are live litVM testnet NFTs** (`cabinet/nfts.js`). `#/cards` reads a wallet's tokens from the explorer, counts
  them on chain (`balanceOf`) and describes each (`tokenURI` / ERC-1155 `uri`), with IPFS art and gateway fallback.
  Whose cards: `#/cards/0x…`, a typed address, the profile or AIR wallet, or "My wallet" (`eth_requestAccounts` only);
  with none, the newest Rapture Cards mints. The explorer's index lag against `balanceOf` is shown. The Home panel and
  the profile tile use the same data; Cards is no longer "coming soon".
- **Login and account menu.** Signed out, the header shows LOGIN; signed in, the avatar, name and level open an account
  menu (address with copy and explorer link, Profile / My cards / Ranks / Rename, Sign out). The login dialog offers
  AIR, a device already bound to a wallet, or the player's own wallet. No player info is shown while signed out.

### Removed

- `cabinet/roster.js` (the Agent Fighter sample deck): nothing has imported it since Cards read the chain.

### Docs

- README, `cabinet/README.md`, SPEC §3–4 and `docs/DATA-OWNERSHIP.md` brought up to date: build hashes as registered on
  TitleRegistry (Pickle Brawl verifier `e9e95239`, FLOOD CONTROL ruleset `aec46ce9`, AFC registered), Rapture Chess and
  RO3 in the roster, the cabinet's views and files, `arcade.litvm.games` as the deploy, 69 test suites.

## [0.12.4] — 2026-11-07 — witnesses re-run attested results with the title's verifier; the arcade's #/ro3 page; bonded-only /ro3/hosts

Protocol 4, unchanged: 0.12.0 through 0.12.4 nodes are peers. The heartbeat gains an optional `verifiers` field,
which older nodes forward as part of the signed envelope. No contract, result hash or proof level changes. The
cabinet changed: redeploy the arcade with this release.

### Added

- **The verifier runner: witnesses and custodians re-run an attested result's log** (`node/verifier.js`,
  `node/verifier-child.mjs`; docs/SETTLEMENT-ARCHITECTURE.md Amendment 1, step B1). Until now a node only checked
  that a court's verifier bundle was registered (that earned `checkable`); nobody ran it.
  - **What a witness does now:** for an attested result whose report names a log, a `finalHash` and a verifier, it
    holds the log (fetched from the host if needed), fetches the verifier by hash, runs `verify(log, report)` and
    compares the `finalHash` with the court's. Agreement co-signs, marked `verified: 'verifier'`. A different hash,
    or a log the verifier refuses, is a **signed dispute** with reason `verifier: …`, on the custody path and on the
    MatchBook seats alike. Anything it can't check (no log, no verifier, untrusted, over budget, a run killed at its
    deadline) co-signs on the attestation alone, as before.
  - **Protocol 4, unchanged:** no result hash or proof level changes, so a node without the runner co-signs as
    before and one with it can only add disputes. Raising a re-run result's proof level is protocol 5 (0.13.0).
  - **Bundles travel like server bundles:** held by hash under `<DATA_DIR>/verifiers/`, never evicted, served at
    `GET /verifier/<rulesetId>?build=<hash>`, advertised in the heartbeat (`verifiers`, an optional field older
    nodes forward). A node fetches one only when the title's publisher registered it on TitleRegistry (or
    `VERIFIERS` accepts it), and checks that again before every run. The publisher's node serves its own file with
    `VERIFIER_BUNDLES=<rulesetId>=<file.verifier.tgz>`.
  - **Isolation:** each `verify()` runs in its own process with the permission model on (read access to the
    bundle's directory only), an empty environment, network builtins refused at resolve time (`import` and
    `require` alike) and the network globals removed, the manifest's `runtime.memoryMb` / `timeoutS` (defaults
    512 MB / 120 s, ceilings 2048 MB / 900 s; a bundle asking for more is refused). One run at a time;
    `VERIFY_BUDGET_MIN` (60) caps a day's runs in minutes, `0` turns the runner off. `/health.settlement.verifiers.runner`
    reports runs, agreements, disagreements, skips and the day's budget.
  - **FLOOD CONTROL first:** its registered verifier `56cfff04` reproduces a real Storm of the Day run's `finalHash`
    under the runner (about 26 s on the desktop) and disputes a forged one. Its runs are re-checked once a node
    serves the bundle (`VERIFIER_BUNDLES` on the publisher's node, a user step).
  - Tests: `demo/verifier.test.mjs` (the judge, the ceilings, the child's isolation, the budget and trust gates, a
    two-node mesh that co-signs an honest result and disputes a forged one, and the real FLOOD CONTROL bundle on
    `demo/fixtures/flood-control-run.json` when the game checkout is present, `FC_ROOT`).
- **The arcade's `#/ro3` page, for the RO3 on LITNODE launcher** (`cabinet/ro3.js`). The launcher opens
  `#/ro3?return=<port>&state=<32 hex>` and gets the player back on `http://127.0.0.1:<port>/ro3/return` with public
  facts only (profile name, number, address). No AIR token or key leaves the page.
  - **Sign in:** the arcade's own AIR flow.
  - **Link an RO3 account** (`&realm=…&serverId=…`): only on a server this page's node lists at `/ro3/hosts` with
    the same node id and address, named from that listing. The server's challenge must carry the aud
    `ro3.<first 32 hex of its node id>` before the page signs its `key` proof (`ro3.v1`). The name and password go
    to that server only. https only.
  - **Buy premium currency with zkLTC** (`&shop=1`, litVM testnet): only from a listed server whose price list names
    chain 4441. The payment's data is the page's player key, so it credits only that profile. The wallet's chain is
    re-checked and pinned (`chainId`) at the moment of paying; a wallet switched to another network sends nothing.
    The server credits once per transaction (`/ro3emu/shop/claim`), and the page keeps the hash for "Claim again".
  - No node, protocol or contract change. It goes live with the arcade deploy, and needs the bonded-only
    `/ro3/hosts` below on the node the arcade uses.
  - Tests: `demo/ro3-launcher.test.mjs`, and `demo/key-proof-vectors.test.mjs` (test vectors for the `key` proof
    that RO3Emu's C# verifier checks byte for byte; `tools/key-proof-vectors.mjs`).

### Changed

- **`/ro3/hosts` lists RO3Emu servers from bonded nodes only.** (Fixed after 0.12.3, which was cut from `34f4c12`.)
  - **Bonded hosts only:** with NodeStake, `/ro3/hosts` lists a peer's server only once the chain shows that peer
    bonded. Until its standing is read, it is not listed. Players log in to the server they pick, so a node that
    staked nothing can't advertise a lookalike. A dev mesh with no chain lists everyone, as its snapshot does.
  - **Telling servers apart:** each entry carries `operator` (the node's label) and `wallet` (its staking wallet),
    so two servers with the same name can be told apart.

## [0.12.3] — 2026-10-28 — host an RO3Emu server through the node's own tunnel; AFC joins the mesh; arcade key proofs

Protocol 4, unchanged: 0.12.0 through 0.12.3 nodes are peers. The heartbeat gains an optional `ro3` field, which
older nodes ignore and forward as part of the signed envelope. No contract or bundle hash changes; one new ruleset,
`afc.v1` (`e3725bd2…b6a4`). The cabinet changes; redeploy it with this release.

### Added
- **AFC (Robot Fighting Championship) joins the mesh as `afc.v1`, an attested title** (`titles/afc.adapter.js`,
  the AFC session's hand-back, unchanged apart from its court key). Ruleset build `e3725bd2…b6a4` (display URL
  `https://rfc.litvm.games`; the earlier `6371d0f6…42fc` was never registered). Casual only: a bout against the
  house bot has one participant (`teams [[p], []]`). The court is a dedicated key,
  `040bc3d9…c5b5`, pinned in `attestors`; its private half lives only in the AFC Vercel project's env, where the
  court's function re-simulates, pays and signs. `validate()` checks rounds, ticks, hp, the KO/decision rules, each
  seat's `loadoutHash`, the `hmc-match@2` commitments, and stats against the result. Stats: `kos`, `roundsWon`,
  `damageDealt`, `hits`, `parries` (sum), `maxCombo` (max), `fastestKoTicks` (min). Its verifier,
  `14336181…e8e9`, reproduces a bout's StreamHash from the match file the node holds; once it is registered, AFC
  results settle `checkable`. The arcade lists AFC as attested with arcade sign-in at
  `rfc.litvm.games`, with no Find match (`queue: false`, new) until its PvP bundle and ranked ship.
  `demo/afc.test.mjs` settles a real AFC bout on test nodes. Both builds are registered on TitleRegistry under the
  publisher `0x04bE…a378`: the ruleset has been active since 27 Oct 18:42Z, the verifier since 18:43Z.
- **RO3Emu hosting through the node's own quick tunnel** (`node/ro3.js`, off unless `RO3_PORT` is set).
  - **Hosting:** an operator who runs RO3Emu with `--tunnel-port 5480` sets `RO3_PORT=5480` (and optionally
    `RO3_NAME`). The node runs a free Cloudflare quick tunnel to that loopback port. That port is RO3Emu's
    "tunnel front", which serves only the player paths and never the admin tools.
  - **Verify, then advertise:** the URL goes into the heartbeat as `ro3: { url, name }` only after
    `GET /ro3emu/status` answers through it, the same check the node and relay tunnels get.
  - **Watch:** the node withdraws the URL after 3 failed checks and restarts cloudflared for a fresh hostname after
    6. A name that never verifies is rotated after 5 minutes.
  - **Finding a server:** `GET /ro3/hosts` lists the RO3 servers that peers advertised in the last 60 s, plus this
    node's own (`self: true`). A player's `RO3Emu.exe join litnode[:name]` asks its own node there at start and
    again whenever the tunnel stops answering, so a host restart (a new trycloudflare name) is followed without
    anyone copying a link.
  - `/health` `tunnel.ro3` reports the state, URL, last check and rotations. The new section in
    `docs/OPERATORS.md` covers it, and `demo/ro3.test.mjs` tests it.
- **`cabinet:sign-key`: a player proves its arcade key to the title's own service, outside a match.**
  - **What the shell signs:** `{ aud, nonce, player, rulesetId }`, under the `key` tag. Only the launched title's
    `rulesetId` goes in, so a proof made for one title never verifies for another, and `aud` names the service that
    issued the nonce.
  - **Checking it:** `verifyKeyProof` in `protocol/challenge.js`.
  - **Why:** Pickle Brawl's API can now mint a matchmaker ticket that seats the key rather than the AIR id (PB
    hand-back 11). Before this, `cabinet:sign-seat` refused anything outside a launched match, so tickets carried no
    key.

### Changed
- **Pickle Brawl's matchmaker config drops `AIR_*`** (`gauntlets/pickle-brawl.services.json`). The matchmaker no
  longer sees a player's AIR token. It verifies the API's 10-minute ticket instead.

## [0.12.2] — 2026-10-25 — a ranked ledger outlives its host; seats expire unfed escalations; the arcade counts wallets; a node holds one stored secret

Protocol 4, unchanged: 0.12.0, 0.12.1 and 0.12.2 nodes are peers. No contract, ruleset, placement or result-hash
change. Gap 3 of `handoff/mesh-gaps/REPORT.md` (options a, b and e), the arcade's operator count, and phase 1 of the
secrets rule.

### Added
- **Custody before settle** (`node/matchbook.js`). A ranked host no longer sends `settle` the moment the players'
  ledger arrives. It names the match in a new gossip field, `custody` (in its pushes and its `/gossip` replies, so a
  seat behind NAT sees it too). Each seat pulls the delta and the ledger outbound, checks them, keeps them under
  `<DATA_DIR>/custody/` and sends a signed receipt to the new `POST /custody`. The host settles at the second receipt.
  The Settled event's `custodians` are now the host and the seats that hold the ledger, not every seat by default.
  - **Bounded:** the host settles anyway after `custodyHold` (120 s; `matchBookWindows.custodyHold`), never later
    than the settle window less 30 s. Seats that die mid-match cannot stall it.
  - **Mixed fleet:** only seats whose heartbeat carries `custody: 1` (0.12.2 and later) count. With 0.12.0 or 0.12.1
    seats the host needs none and settles at once with `custodians = [host, ...panel]`, exactly as before. A 0.12.1
    host never asks, and 0.12.2 seats witness it from the Settled event as before.
  - While the host holds a settle for custody, the player's `POST /ledger` answers at once. It does not wait for
    the receipts or the settle transaction.
  - `/health` `matchBook.custody` reports `{ hold, waiting, held }`: the hold in seconds, the settles held now, and
    the custody copies this node keeps as a seat. `matchBook.windows` still lists only the contract's windows.
- **Any-holder fetch.** A seat witnessing a settled match takes the delta and the ledger from its own custody copy,
  then the host, the custodians on the Settled event and the other seats, each with a 15 s timeout. The ledger must
  hash to the chain's `ledgerHash`, so any source is as good as the host. A seat keeps what it verified and serves it
  at `GET /ledger/<id>` and `/delta/<id>`; `/delta/<id>?chain=1` annotates a custody copy with the chain's status as it
  does the node's own results, so a results screen (Agent Fighter's `proof.ts`) asking a seat sees "final", not a bare
  delta. Its custody copy also feeds `escalate()` and the anchored stats of a final
  match. Copies go when a match ends void, 48 h after it goes final, and after a week in any case.
- **`GET /peers` names each key's staking wallet and witness eligibility** (`wallet`, `witnessEligible`): the
  chain's word, beside the `operator` label the node chose for itself.

### Fixed
- **A host that dies after settling no longer strands its match** (gap 3). Its seats held the ledger only if the
  host served it to them after settle, so a crash, a power cut or a withheld ledger left the panel unable to attest
  or to feed the escalation. Now they hold it before the host settles, and attest from their own copies
  (`demo/gap-3-ledger-host-only.test.mjs`).
- **Seats expire unfed escalations.** `drive()` voided an unsettled commit but had no branch for an escalation that
  nobody fed. The match sat in Escalating, and on every seat's duty list, until an outsider called `expire()`. Now
  the host, then each seat a stagger later, calls `MatchBook.expire()` once the feed window has passed or the seed
  block is older than 256 blocks. Nobody is slashed, as the contract has it.
- **The arcade's "Ranked plays casual-only" notice counts staking wallets** (`cabinet/quorum.js`). It counted the
  distinct operator labels nodes choose for themselves, so four nodes under one wallet read as four operators while
  MatchBook refused the panel. It now applies the commit's rule: a host and three witness-eligible witnesses with the
  title, on this node's protocol, under four different wallets. Against a node older than 0.12.2 it falls back to
  labels and says so.

### Added (since 0.12.1, before the mesh-gaps work)
- **The secrets rule** (`node/secrets.js`, docs/SETTLEMENT-STANDARD.md §18, settlement architecture rev 2 §11). A
  litnode install holds one stored secret, the node's own key, and nothing else.
  - **Services and gauntlets:** one whose environment carries a secret-shaped name (`*_SECRET`, `*SERVICE_KEY`,
    `DATABASE_URL`, `SUPABASE_*`, a key-file path such as PB's `COURT_IDENTITY`, …) is reported in the log and
    `/health.secrets`. With `SECRETS_POLICY=strict` it is not started. Season 0 runs strict; the default stays
    `warn`.
  - **`npm run host -- doctor`** gets a `secrets` check. It lists every secret-shaped name in `node.env`, the
    services' env files and configs, and the gauntlet configs. It also lists every key or credential file in the
    data folder other than `identity.json` and `announcer.json`, including the AIR proxy wallets under `proxies/`.
  - **`npm run pack`** refuses a staged release that carries a key file, an env file or credential content.
  - **Reporting:** findings are reported by name and path, never by value. Per-run secrets (`${secret}`,
    `LITNODE_GAUNTLET_TOKEN`) are exempt.
- **`sdk/court` carries the placement descriptor.** `envelope()` and `attest()` take an optional `descriptor`, the
  placing node's signed envelope (`GET /match` `envelope`, or the arcade's `cabinet:init.match.descriptor`). It rides
  outside the attested body, so the court's signature does not change, and `checkEnvelope` refuses one that names
  another match or ruleset. Before, `envelope()` kept a fixed field list and dropped it silently; Pickle Brawl's court
  added it back after `attest()`. **Courts: re-vendor `sdk/court` and pass `descriptor` to `attest()`.**
- **Each hosted match's process output is kept** (`node/gauntlet.js` `openProcessLog`). A gauntlet server's stdout
  and stderr go to `<DATA_DIR>/gauntlet-logs/<rulesetId>/<matchId>.log`, each line stamped and tagged `out|` or
  `err|`, with a header and the exit code. The node kept only the last line, so a court's tick-health and settlement
  lines from a live match were lost (Pickle Brawl follow-up, 23 Oct 2026). Bounded: 4 MB per file
  (`GAUNTLET_LOG_MAX_MB`), the newest 100 per title (`GAUNTLET_LOG_KEEP`); `GAUNTLET_LOGS=0` keeps none. The gateway's
  `/gateway` status names each running match's `log`. The child's environment, which holds the seat secret, is never
  written.

### Changed
- **Publisher services inherit only the OS basics of the node's environment** (`node/publisher-services.js`), the
  same allowlist gauntlet servers have had since 0.12.0 (`INHERITED_ENV`). Before, a service got every variable the
  node had (`AIR_*`, RPC URLs, tunnel settings). **Operators:** if a service read a `node.env` value, list its name in
  the bundle's or the service's `inheritEnv`.
- **docs/STANDBY-HOST.md is rewritten:** nothing secret is copied to a second machine. The old page copied AF's
  `.env` (with `SUPABASE_SERVICE_KEY`), PB's `.env` files and PB's court key to m16. m16 now runs only its node and
  the AF ranked bundle, and the page lists the undo steps. docs/SECOND-RELAY.md is withdrawn for the same reason.
- **The settlement standard** adds three rules: no stat repeats a report field (§9.2), register the verifier before
  promoting a build (§11), and §18 Secrets.

### Fixed
- **The Agent Fighter relay task no longer inherits the node's settings** (`portable/run-af-relay.cmd`). It loaded
  every `node.env` variable before `AF_ROOT\.env`, so the node's `AIR_PARTNER_ID` (the arcade's partner, for the
  node's own login) pinned the relay's AIR guard to the arcade and every agentfighter.wtf sign-in got a 401 (23 Oct
  2026). It now takes only `AF_ROOT` and `RELAY_PORT` from `node.env`, the same rule as `INHERITED_ENV` for gauntlet
  servers; the relay's own values live in `AF_ROOT\.env`. Ships with the next update (the script is in CODE).

## [0.12.1] — 2026-10-23 — Pickle Brawl forfeits, POST /restart, RPC fallback, Agent Fighter relay glue removed

Protocol 4, unchanged: 0.12.0 and 0.12.1 nodes are peers. The release carries Pickle Brawl's ruleset `866bb9eb…974d`
(registered on TitleRegistry 23 Oct 13:37Z), so an updated node settles forfeits.

### Added
- **`POST /restart`: restart a node without admin.** A node started elevated outlives `schtasks /End` (which ends
  only the wrapper) and an ordinary `taskkill`, and kept :7801 so the next wrapper never took over. Now it can be
  asked to exit: accepted from this machine only, and refused when the request carries another site's `Origin`
  (a page in the operator's browser also connects from loopback). `restart-node.cmd` tries it first and falls back
  to the PID in `node.pid`; the task wrapper takes over within a minute.
- **`rpcFallback` in the deploy record and the cabinet's `contracts.json`** (Caldera's `/http` ran out of bandwidth on
  23 Oct 2026). The cabinet's chain reads now go through one client (`rpcCall`, `cabinet/chain.js`) that falls
  through to the next provider on a network error, an HTTP error or a rate limit and stays with the one that
  answered; a JSON-RPC error is the chain's answer and is not retried. `sdk/court` discovery tries an arcade
  `contracts.json`'s `rpcFallback` after its `rpc`, before its built-in list. Agent Fighter's client already reads it.

### Fixed
- **Pickle Brawl forfeits settle.** A side that leaves after both had gathered loses by forfeit, whatever the score;
  the adapter refused those results (`a won game reaches at least 11`). The court (Pickle Brawl `16b2a7b`) now
  signs `forfeitTeam: 0|1`: `validate` requires `winnerTeam` to be the other side and skips the to-11, win-by-2 and
  higher-score checks; `scores` raises the side that stayed to one past the quitter, so it is ranked ahead. Ruleset
  build `866bb9eb…974d` (`npm run bundle:title -- titles/pickle-brawl.adapter.js`), not yet registered; nodes keep
  `98d23e4e…90d1` until it is.

### Removed
- **litnode's Agent Fighter relay glue.** Agent Fighter's always-on relay is casual play and its results stay in
  Agent Fighter's own database; they no longer come to the mesh. The only Agent Fighter intake is the gauntlet in
  bundle mode: `GAUNTLET_SERVERS=agent-fighter.v1`, the per-match server fetched by hash
  (`gauntlets/agent-fighter.server.json`). Gone: `tools/af-watch.mjs` (the studio-database watcher),
  `tools/af-import-ledger.mjs`, `tools/lib/af-submission.mjs`, the bridge's `agent-fighter` adapter
  (`sdk/bridge/adapters/agent-fighter.mjs`; `jsonl` and `http` remain), `portable/run-af-watch.cmd`, the
  `import:af` / `watch:af` scripts (source and operator zip), and `gauntlets/agent-fighter.json`, the checkout-mode
  gauntlet config. `install-task.cmd` no longer registers the `litnode-watch` task; `litnode-relay` is still
  registered when `AF_ROOT` is set. `RELAY_KEYS` is unchanged: it is the generic relay-provenance setting.
- The tests that run Agent Fighter's server from a checkout (`demo/af-gauntlet.test.mjs`,
  `demo/publisher-offline.test.mjs`) build the same config inline in `demo/lib/af-bot.mjs`.

### Operators
- **The `litnode-watch` task retires itself.** An update replaces `tools/`, so a `litnode-watch` task left from an
  earlier `install-task.cmd` would keep restarting a watcher that is gone (a failed start logged every 5 s). The
  update now ships `run-af-watch.cmd` as a stub: the running loop ends at the new end of file, and the next start
  tries to delete its own task and otherwise exits 0. Running `install-task.cmd` again (administrator prompt)
  removes the task. `af-watch.log` is never touched by an update; delete it when you no longer need it.

## [0.12.0] — 2026-10-22 — settlement v4: proof levels, court logs, stats on chain, sdk/court (protocol 4)

One pipeline for every title — PLAY → REPORT → VERIFY → RESULT HASH → RECORD — with a proof level the node derives
and records on every result. `docs/SETTLEMENT-STANDARD.md` is the canonical contract, with every deviation from the
shared prompt listed in §15. **Protocol 4**: protocol-3 and protocol-4 nodes exclude each other; see "Upgrading" below.

### Added
- **Proof levels** (`protocol/result.js proofOf`). `verified` (players signed a replayable log), `checkable` (a relay
  signed it, or a court's report whose log this node holds and whose verifier bundle is registered and active),
  `attested` (an authorized court's report, checked against the rules), `host` (one node's word). Derived from
  evidence, committed in the result hash, never taken from a submitter and never upgraded. `isOfficial` is unchanged.
- **The result commitment is versioned** by the delta's own protocol: protocol 4 adds `proof`, `stats` and
  `statsSchema`; a protocol-3 delta recomputes with its old field set, so custody of history never breaks.
- **Court commitments and logs** (`node/settle.js`). `report.commitments = { logFormat, inputsHash, finalHash,
  verifierHash }` is checked and lifted into the delta; the envelope's `log` (canonical base64, ≤ 512 KiB, sha256 =
  `inputsHash`) is held at `<dataDir>/logs/<hash>` and served at `GET /log/<hash>`; the stored ledger never carries it.
- **Custody for results that never reach MatchBook** (`node/litnode.js`). Casual, attested and unplaced results are
  advertised again — bounded: the 64 newest of the last day under three co-signatures — and the k = 3 nodes whose
  `h('custody', matchId, nodeId)` sorts lowest (fresh, running the title, not the host's operator) fetch the delta,
  the ledger and the log with timeouts, recompute the result and co-sign or dispute.
- **Verifier bundles** (`node/server-bundle.js`): a third hashed artifact, `sha256('verifier' NUL tar)`, packed by
  `npm run bundle:verifier`, registered with the existing `setBuild` (`publish:title` accepts `.verifier.json`).
  The node checks the hash is registered and active (or `VERIFIERS=<rulesetId>:<hash>`); it does not run it yet.
- **Stats** (`protocol/stats.js`, vendored). `services.stats.schema: { name: 'sum'|'max'|'min'|'last' }`; a replayable
  title exports `stats(state, participants)` (run in the sandbox, recomputed by every witness), an attested one
  `stats(report, participants)` (default `report.stats`). `/stats`, `/leaderboard` and `/progress` fold them
  (`DERIVE_VERSION` 3, `PROGRESSION_VERSION` 2).
- **Stats on chain.** The anchored hourly root is `pair(resultsRoot, statsRoot)`: the FINAL MatchBook set as before,
  paired with every player's season line through that hour. A node recovers a final match's stats from a delta whose
  recomputed `resultHash` equals the chain's (host, custodian or panel seat), and proposes an hour only when every
  final match is accounted for. `GET /proof/stats?ruleset=&player=[&epoch=&scope=chain|local]` returns a Merkle path
  `EpochAnchor.verifyInclusion` accepts unchanged; results proofs gain the extra step. Local roots pair the same way.
- **`sdk/court`**: a zero-dependency court client (`signReport`, `attest`, `makeCommitments`, `inputsHash`,
  `findSettler` with RPC fallback, bounded concurrency and 429 back-off, `settle` that attaches the log only to a
  protocol-4 node and reports `settled | already | refused | unreachable`), with `.d.ts`; `npm run bridge` signs,
  resolves and settles through it (`submit --log`). Extracted from FLOOD CONTROL's court client.
- **Court keys in the manifest**: a title's `attestors` authorize its court on every node with no `COURTS` entry
  (tested); `COURTS` stays an override. An id already settled answers with `existing: true`.
- **Conformance** checks the stat schema, `stats()` presence, integer values and determinism; the title template
  keeps a pulls counter, exports `stats`, and serializes every field `step()` reads.
- **Harness**: `doctor` reports `settlement` (this code's protocol vs the running node's), `log-storage`,
  `verifiers`, and checks the clock against the chain head when there are no seeds; `status` has a settlement stage.
- **Cabinet**: a proof badge per title and per match; "settled by" derives from the title's level, not its id; a title
  without a ruleset says "not on the mesh" (AFC) and the Arcade header counts what the mesh settles.
- **Titles**: Pickle Brawl names its court in `attestors` and declares a stat schema (build `d7233fa3…`); FLOOD
  CONTROL declares its schema and derives stats from the integers its reports already carry (build `e0d71ba1…`).
  Both rebuilt sidecars are unsigned until the publisher signs or registers them.
- **Skills** state the build-a-title / host-a-title discriminator, cover the v4 paths, and are checked by
  `demo/skills.test.mjs`; `npm run skills:sync` keeps `.agents/skills` identical.

### Generation-4 contracts (source and tests; not deployed — `contracts/MIGRATION.md` "Generation 4")
- **NodeStake**: `bond(nodeKey, amount, sig)` binds a node key only with the key's own ed25519 signature over
  `"litnode-bond-v1" ‖ 0x00 ‖ chainId ‖ NodeStake ‖ operator` (88 bytes) and at least `minStake`, verified on chain by
  `contracts/Ed25519.sol` (RFC 8032, strict; 564,839 gas per bond); `stake()` only tops up a bound key; `version()` = 4.
  Closes the one-wei key squat (audit §4.2 finding 1).
- **NodeDirectory**: announcing needs an active bond of at least `minStake`; `keysPage(offset, limit)`; readers page
  with a `keys()` fallback (node, cabinet with at most 4 calls in flight, sdk/court, the bridge).
- **MatchBook**: enrolment needs witness eligibility and room under `maxPool` (256, cap 1024); anyone may `prune` a key
  no longer active; `expire` voids an `Escalated` match after twice the escalation window, so a reverting `resolve`
  cannot pin it.
- **EpochAnchor**: `propose` refuses an hour that has not ended.
- Callers detect the generation with `version()` and keep `stake()` on generation 3. **`GET /bond-proof?operator=`**
  (loopback; only the node's own page, the hosted arcade or a caller with no Origin) signs the proof the Nodes page
  sends; `tools/bond-node.mjs --sign` does the same in a terminal.

### Upgrading
1. Publish and register 0.12.0, and register the two rebuilt rulesets (or sign them) in the same window.
2. Every operator applies it within the hour; `npm run host -- doctor` must show `settlement` true.
3. Courts keep posting v3-shaped reports (they settle at `attested`) until they move to `sdk/court`.
4. Redeploy the arcade once the desktop node runs 0.12.0 (the cabinet's vendored protocol is version 4).

### The title hand-backs (22 Oct: Agent Fighter, Pickle Brawl, FLOOD CONTROL)
- **Agent Fighter's adapter on af-core-9** (`titles/agent-fighter.adapter.js`; it builds to `290200cf…7691`). The
  committed `rulesets/agent-fighter.v1.js` stays the release-signed af-core-8 build until Agent Fighter deploys its
  af-core-9 client and relay together, because the relay refuses other engines and peers load only signed or
  registered builds. Match pins live on
  the state (`createGameState(seed, bounds, { chars, items, pets })`), so the process-global pins and `exclusive` are
  gone. `stats(state)` reads the engine's integer counters with `core.STATS_SCHEMA`: kos, roundsWon, perfectRounds,
  damageDealt, maxCombo, supersLanded, throwTechs, fastestKo.
- **FLOOD CONTROL's adapter from its repo** (buildHash `b16bc0a2…1977`): court `f82a5ef3…da87` in `attestors`; stats
  checked against the report they sit in; `keptDry` in whole percent.
- **Pickle Brawl** `seats()` names a proven key as itself (`98d23e4e…90d1`). `POST /gauntlet/direct` passes a seat's
  proven `key` through to `LITNODE_SEATS` and the seat ticket.
- **The relay is casual-only** (`tools/af-watch.mjs`, `tools/lib/af-submission.mjs`; Agent Fighter ADR 0014). A relay
  row settles unplaced, under the relay's own id, with no player signatures. A row the gauntlet archived is skipped.
- **Bundle hashes are machine-independent.** `tools/bundle-server.mjs` bundles from the checkout's directory
  (`absWorkingDir`), and keeps the git commit out of the hashed manifest (it moves to the sidecar), for servers and
  verifiers. Pickle Brawl's verifier must be repacked; Agent Fighter's af-core-9 server builds to `101661fb…dd62` from
  any directory.
- **A title's process inherits an allowlist** of the node's environment (`INHERITED_ENV`: OS and runtime basics),
  plus what its config names in `inheritEnv`. It was a denylist of four operator keys.
- **`sdk/court`:**
  - `settle(…, { oversizeLog: 'skip' })`.
  - With `node: 'auto'`, settle remembers the settler for `cacheMs` (5 min) and falls through up to `fallbacks`
    (2) other candidates.
  - `signRun` / `verifyRun` / `RUN_TAG`.
  - `Fetch` takes the global `fetch`.
- **The arcade signs single-player runs:** `cabinet:sign-run { body: { rulesetId, inputsHash } }` →
  `cabinet:run-signed`, only under the launched title's ruleset.
- **Node routes.** `GET /delta/<id>?chain=1` carries `chain` / `official` (opt-in: witnesses read the bare delta), and
  `GET /deltas?player=<id>` filters by player.
  `contracts.json` names the `explorer`.
- **Conformance** recognises stat counters serialized as 32-bit hex words.
- **The verifier contract is settled in SETTLEMENT-STANDARD §11:** async `verify`; a throw counts as "does not
  reproduce"; standard optional manifest fields; `runtime` ceilings `memoryMb ≤ 2048`, `timeoutS ≤ 900`; bytes
  travel by hash from peers like server bundles (the route lands with the phase-2 runner); results settled before a
  verifier is active stay attested.

### Not built (designed in docs/SETTLEMENT-STANDARD.md)
- Running a verifier on challenge in the escalation panel (§11), which is what makes L2 prize-eligible.
- Serving verifier bundles by hash (`GET /verifier/<id>?build=`, `VERIFIER_BUNDLES`), with that runner.
- Anchoring L1/L2 results and their stats on EpochAnchor (§12): v4.0 anchors L3 and its stats; off-chain titles'
  stats prove against a node's local root.

### Tests
- `demo/settlement-v4.test.mjs` (pure rules, verifier bundles, a court authorized by `attestors` alone with v3- and
  v4-shaped reports, the log held/served/custodied, checkable vs attested, refusals, stats proofs, a replayable
  title's `stats(state)`), `demo/court.test.mjs`, `demo/skills.test.mjs`; `demo/pack.test.mjs` fails when a suite is
  left out of `npm test`. Version literals in tests use the constants.
- Hand-backs: `demo/court.test.mjs` (settle with `node: 'auto'` reuses the settler with no chain read and falls through
  when one stops answering; `oversizeLog: 'skip'`; `signRun` byte-equal to `protocol/keys.js`, bound to the title) and
  `demo/gauntlet.test.mjs` (the env allowlist with `inheritEnv`, operator keys never; a proven direct-seat key reaches
  `LITNODE_SEATS` and the ticket).
- `demo/hydration.test.mjs`: the mock chain is deterministic (block n has one timestamp and hash; `latest` follows
  the clock), so host, client and witness derive the same beacon; it had started failing "match not finished"
  about 3 runs in 7 under v4's extra gossip work (0 in 6 before v4, 0 in 6 after this fix).

## [0.11.32] — 2026-10-22 — whole release zips, an unelevated service, hermetic tests

Audit `audit/audit-2026-10-21.md` §4.4 (findings 1 and 2) and §4.5. No protocol change, no contract change. Built in
parallel with 0.11.31 (the placement-binding fix, below) and merged with it on 22 Oct 2026.

### Fixed
- **Release zips are whole** (`tools/lib/pack-plan.mjs`, `tools/pack.mjs`). The scripts map each zip ships is now the
  one source of what it holds: every script's entry is copied with the closure of its relative imports, and the
  staged folder is checked before it is zipped — every script resolves, everything reachable from it resolves, every
  bare import is a builtin or a declared dependency — or `npm run pack` exits 1. 0.11.29's portable zip shipped
  `tools/bond-node.mjs` without the `tools/lib/rpc.mjs` it imports; its operator zip's package.json named `delegate`,
  `enroll`, `authority` and `release:registry` whose files were never copied. Both kinds now ship `bond` and declare
  `ethers` (CLI bonding still needs `npm install` once); the operator zip adds `delegate`, `enroll`, `announcer`,
  `authority`, `fleet`, `rewards`, the AF import/watch tools. Maintainer tools (`deploy:testnet`, `release:registry`,
  `anchor`) stay in the source checkout: no operator runs them.
- **The scheduled task runs unelevated** (`portable/install-task.cmd`, `npm run host -- install-service`). It was
  registered `-RunLevel Highest`, and the node runs server bundles fetched from the mesh (`GAUNTLET_SERVERS`), so a
  publisher's code ran elevated on every opted-in operator. Registering a task still needs an administrator prompt;
  running it does not. **Operators: re-run `install-task.cmd` (or `install-service`) once to replace an elevated task.**

### Tests
- `demo/pack.test.mjs` (new): both kinds stage whole; the check catches a missing file, a missing import and an
  undeclared package, and ignores an import inside a comment.
- `npm test` now lists every suite on disk: `demo/beacon.test.mjs` (the 0.11.10 exact-first-block invariant) and
  `demo/air.test.mjs` (the `/air/session` flow) had never been listed.
- No suite reaches the internet: `stop()` clears the first update check (a node stopped within 5 s still fetched
  `release.json`), and the host harness test runs its detached daemon with `LITNODE_NO_UPDATE=1`.
- `demo/protocol.test.mjs` asserts the anchor selectors against ethers instead of logging a stale "spec constant".
- `demo/conformance.test.mjs` scaffolds into its temp folder (`npm run create-title -- <id> <name> --out <dir>`),
  never into the repo's `titles/`.
- Disjoint port ranges: server-bundle courts 7870–7879, gauntlet 7890–7899, gauntlet-direct 7900–7905 and 7910–7915,
  the host CLI test 7920–7949, orphan 7951.
## [0.11.31] — 2026-10-21 — a ranked ledger binds to the placement the client was served, not to the host's memory of it

Audit `audit/audit-2026-10-21.md` §4.1 finding 5, both halves, and the `hydration.test.mjs` race the same review traced.
No protocol change, no contract change; a client on 0.11.30 still settles while the host's book holds the placement.

### Fixed
- **Host-side binding outlives the match book** (`node/settle.js` `bind`, `node/litnode.js`). The host bound a ranked
  ledger only to the placement in its in-memory `matchBook` — gone once an earlier rival for the same players replaced
  it (the mesh-wide tie-break: same bucket, smaller id wins), once its 15 minutes ran out (a long gauntlet match), or on
  a restart — while the witness path already accepted the signed descriptor envelope stored with the ledger. A match
  the host had paid to commit was refused with "ranked: no placement descriptor". Now `GET /match` serves each
  placement's signed envelope (`envelope`, awaited when the placement was computed that very tick), the client sends it
  back as the submission's `descriptor` (`sdk/client.js` `settle({ descriptor })` and `recorder.submission`, the
  cabinet's `cabinet:init` `match.descriptor`, `demo/lib/mesh.mjs`), and when the book no longer holds the placement
  the host binds to the envelope the way a witness does. Two checks now guard BOTH paths, since a client-supplied
  envelope is as untrusted as a gossiped one: the id must be what the beacon derives for the two players
  (`protocol/pairing.js` `matchIdFor`), and the beacon must be this node's own for that bucket when it holds one from
  the same source (the chain, or the offline mesh's local string) — a bonded key cannot sign a placement for a seed of
  its choosing. A refused envelope is logged with its reason.
- **The placing key is checked at the pinned block** (`node/chain.js` `standingAt`, `verifyDescriptor`). A placer no
  heartbeat reaches any more (it restarted; the placement outlived the book's TTL; its bond moved since) was absent
  from the live stake table and its descriptor refused — the witness half of finding 5. Its standing is now read at
  the descriptor's `beaconBlock`; an RPC that holds no state that far back answers at `latest`, labelled; reads are
  cached per key and block.
- **Where a result goes once the book let its placement go** is the chain's call, not the book's. A commit on chain
  under the ledger's id (the host committed before the book lost it: after a restart the `Committed` event is replayed
  from `matchbook-events.jsonl`; after the TTL the commit simply stands) is settled on chain as before. No commit under
  that id, and the result settles on the host only, logged. A commit under a *rival* id for the same players — the book
  replaced the placement after a client had already fetched it — is never settled and expires on its own: the seats
  void it with `expire` after the settle window, as a commit the host never settled always has. The `matchBook` is
  deliberately NOT persisted across restarts: the ledger carries the proof of placement and the chain carries the
  commit, and a book written back would re-adopt placements whose rivals and TTLs had moved on.
- **`demo/hydration.test.mjs` is deterministic across nodes.** Its mock chain minted a fresh block on every
  `eth_getBlockByNumber`, so the host and the witness pinned different "first blocks after the bucket end", derived
  different match ids for the same pair and bucket, and the witness's smaller id replaced the host's placement after
  the client had fetched it — the flake that only showed in full runs. One block per height now: the height a function
  of the clock, hash and timestamp a function of the height, a block asked for by number the same block whoever asks.
  Ten runs in a row green.

### Tests
- `demo/binding.test.mjs` (new, in `npm test`): a placement an earlier rival replaced in the host's book — without the
  envelope the ledger is refused as before, with a ground envelope (an id its beacon does not derive) it is refused,
  with the envelope the client was served it binds to the placement it played and the witness co-signs; a host restart
  empties the book and the ledger still binds and is co-signed, both results official; on a stake-backed chain a placer
  no heartbeat reaches binds when it was bonded at the pinned block and the standing is read at that block, a key bonded
  at no block does not; `chain.standingAt` reads at the block, falls back to `latest` on a pruned-state error, caches,
  and is null offline.

## [0.11.30] — 2026-10-21 — hardening: the six high findings of the 21 Oct audit

The end-to-end audit (`audit/audit-2026-10-21.md`, atlas `audit/atlas-2026-10-21.html`) found six paths any key on the
mesh could take against a node or a cabinet. All six are closed here; no protocol change, no contract change.

### Fixed
- **A gossiped peer address is an origin or it is refused** (`node/litnode.js`, `peerOrigin`). A heartbeat's `addr`
  was stored raw and pushed to as `${addr}/gossip`, so `addr: http://127.0.0.1:7801/update?x=` steered the node's
  own push at its loopback-only updater, and `isLoopback` saw 127.0.0.1 with no forwarding headers. Now an `addr`
  that is anything but a bare `http(s)://host[:port]` refuses the whole heartbeat (`/health.gossipLimits.refused.heartbeat.badAddr`),
  a delta advert's address is checked the same way, and every gossip push carries `x-litnode-from`, which
  `isLoopback` treats like a forwarding header: a request the node sent itself is never the operator.
- **An oversize body is cut off, not accumulated** (`readText`). The 4 MB cap rejected the promise and left the
  closure concatenating until the string limit; the socket is now destroyed at the cap, and a declared
  `content-length` past it is refused before a byte is read. The inline `/gossip` reader is the same function.
- **A queue entry is typed and for a known title before it is held** (`POST /queue`). `bucket` must be an integer
  (`Math.abs(undefined - n) > 2` was false, and an entry with no bucket sat in the table for good), `rulesetId` must
  be a title this node or a peer runs, and the envelope is kept only once `mergeQueue` accepted it.
- **Unsigned ledgers have a budget per address** (`POST /ledger`). A submission nobody signed (no players, no relay,
  no court) settles casual as `host` and costs a sandbox process and a file; a stranger's address now gets ten a
  minute (`429` past that), the operator's own machine has no budget. Unsigned, unplaced deltas are **pruned after a
  day** with their ledgers (`settlement.prune`, at start and hourly): never official, never witnessed, kept for the
  casual tables, then gone.
- **Sandbox children are counted against a ceiling** (`node/sandbox.js`, `SANDBOX_MAX_CONCURRENT`, default 4;
  `status().active/queued`). Every replay is a process of up to `SANDBOX_MEMORY_MB`, and the intake routes are open to
  the network; the rest of a burst now waits in order.
- **The cabinet escapes what the node and its peers hand it** (`cabinet/app.js`). The Ranks podium printed the
  full `/leaderboard` player id raw and `short()` sliced ids without escaping, while the player's key lives in this
  origin's storage; both go through `esc()` now. A peer's title `display` block is checked against the shape each
  field must have before it reaches `GAMES`: `accent` a colour literal or the default, `url` and `cover` http(s)
  URLs or null, `controls` and `modes` arrays of strings, `rulesetId` a `[\w.-]` name; a malformed `url` no longer
  throws inside the poll tick.

### Tests
- `demo/hardening.test.mjs`: `peerOrigin` cases; a path-bearing addr refused and counted while a bare origin is
  learned; `POST /update` with the node's own push header is 403 from loopback; a 5 MB body is cut off and the node
  answers the next request; no bucket, an object bucket and an unknown title are 400 and a typed entry is 200; the
  eleventh unsigned ledger from one forwarded address is 429 while loopback has no budget; with one sandbox slot the
  second job waits and `active` never exceeds one; a two-day-old unsigned casual delta is dropped at start with its
  ledger while a fresh one and a player-signed one stay.
- `demo/gossip-limits.test.mjs`: the 80 forged keys each name their own loopback address (127.0.0.2…) instead of a
  path on one, since a path-bearing addr is now refused; `demo/orphan.test.mjs` queues a title the node runs
  (`tug.v1`) instead of one it never loaded.

## [0.11.29] — 2026-10-21 — node chat: one public line between operators, over the gossip

### Added
- **Node chat** (`protocol/chat.js`, `node/litnode.js`; docs/NODE-CHAT.md). One global, public, plain-text line between
  the mesh's operators, with no server, no account and no contract: a message is one more signed envelope
  (`seal('chat', { v, at, text }, nodeKey)`) on the gossip every node already pushes each tick, verified with the same
  cache as a heartbeat before it is held or forwarded, and derived-id'd over signer, time and text so the same line
  from two peers is one line. Every table a stranger can add to has a ceiling, as the queue's do: 280 characters,
  a ring of 200 lines or 24 hours in memory, three lines per key per fifteen seconds (over the lines' own timestamps,
  so every node refuses the same flood whatever order gossip delivered it in), a day's clock window, 64 envelopes
  looked at per message; with NodeStake a bonded key is forwarded, an unbonded key is held at a cap of 16 and never
  forwarded, a key the stake table never listed is dropped. Refusals are counted under `/health.gossipLimits.refused.chat`.
  A tick pushes the last two minutes plus `chatNewest`; a reply carries the whole ring to a pusher that is further
  behind than that, so a restarted node is caught up in its first round trip. `seenBy` counts the peer nodes that
  echoed a line back: the sender's receipt, and the only one. `POST /chat { text }` on loopback speaks from the
  node's own key (`403` when the node is not bonded); `/fleet.chat` serves the ring under the signed digest; each
  line held is an event of type `chat` on the Logs stream. `npm run fleet` prints the last five lines.
- **Ledger `meta`** (`node/settle.js`). The ledger a host stores and serves (`/ledger/:id`, the bytes `ledgerHash`
  commits to on chain) now carries a `meta` section beside the match: the submission's own `meta` if it sent one, plus
  `meta.chat = { hour, root, newest, count }`, this host's chat ring at settle time. Host-asserted, chain-timestamped
  through the `Settled` event, custodied by the drawn witnesses for the season, and **outside the result**: replay and
  `resultFields` never read it, so a witness holding a different ring agrees on the same match (`demo/settle.test.mjs`).
  Old nodes ignore the extra key; old ledgers have none.

### Tests
- `demo/chat.test.mjs`: the pure parts; a line travels three nodes and comes back as its receipt, under the signed
  `/fleet` digest; forgeries, oversize, future-dated, padded and burst lines refused and never forwarded; the ring's
  ceiling and the catch-up rule; with a mocked NodeStake, bonded travels, unbonded is held but not forwarded, a
  stranger is dropped, an unbonded node cannot speak. `demo/fleet.test.mjs`: `chat` in the exact key set.

## [0.11.28] — 2026-10-19 — server bundles: a gauntlet title's match server travels the mesh by hash; reward points no longer refund gas

### Added
- **Server bundles** (`node/server-bundle.js`, `node/litnode.js`). A title whose match server is a process (Agent
  Fighter's `gauntlet-server.ts`, Pickle Brawl's court) shipped as a machine-local `gauntlets/<id>.json` pointing at a
  checkout the operator cloned by hand, so it was publisher-less only on nodes whose operator did that (audit of 19
  Oct; `docs/SETTLEMENT-STANDARD.md` §7). Now the server is the title's second hashed artifact: one deterministic tar
  (`manifest.json` + the server bundled to plain JS by esbuild + the data files it reads), hashed as
  `sha256('server' NUL tar)`, registered under the SAME `TitleRegistry` token with the existing `setBuild` (no contract
  change: the kind is in the hash domain, a server hash can never verify as a ruleset), advertised in the heartbeat
  (`servers`), served by any node that holds it (`GET /server/<id>?build=<hash>`), kept under
  `<dataDir>/servers/<hash>/` and never evicted. An operator opts in with `GAUNTLET_SERVERS=<id>` in `node.env` and
  needs no checkout: the node fetches the bundle peers advertise, verifies the hash and the publisher's word
  (TitleRegistry says registered and active, or a `TRUSTED_PUBLISHERS` signature; `TITLE_TRUST=open` does not apply,
  a server is a trusted process with a port and the network, not a sandboxed replay), unpacks it, and runs it through
  the gauntlet machinery for the matches it hosts. The publisher serves its own file with
  `GAUNTLET_SERVERS=<id>=servers/<id>.server.tgz`. A refused bundle is remembered (for good when its bytes are wrong,
  a minute when the chain said no); a cached one is re-held on restart with no peer. `/health.gauntletServers`.
- **`npm run bundle:server -- gauntlets/<id>.server.json`** (`tools/bundle-server.mjs`): packs a server from a checkout
  (spec: entry, data files to include, externals, runtime floor, the gauntlet settings) and prints the serverHash.
  `gauntlets/agent-fighter.server.json` packs Agent Fighter's server with `@af/core` and `ws` inlined and the
  character, stage and pet JSON beside it: 31 files, 1.6 MB, 160 KB gzipped, no change needed in its repository.
  `npm run publish:title -- set-build servers/<id>.server.json` registers the hash; `npm run sign:build --
  servers/<id>.server.tgz` signs it for nodes without a registry. `servers/` is build output (gitignored).
- **`GAUNTLET_STATE_DIR` / `${stateDir}`** (`node/gauntlet.js`): a per-title directory on the node a server may keep a
  key or a cache in between matches; `GAUNTLET_SERVER` names the bundle's hash to the process.
  `npm run host -- doctor` and `init --gauntlet-servers` know the new key.
  Tests: `demo/server-bundle.test.mjs` (the tar, the manifest and the hash; an in-process mesh where the operator's
  node fetches the stand-in server from the publisher's node, hosts a placed match with it, a node without the
  opt-in never fetches, an unvouched bundle is refused unwritten, a restart re-holds from disk; and, with an Agent
  Fighter checkout, the real tool packs the real server and a second node plays a match with the title's bots).
  Docs: `docs/OPERATORS.md` step 6, `docs/BRING-YOUR-BACKEND.md` §6a, `docs/SETTLEMENT-STANDARD.md` §7,
  `docs/HOST-A-NODE.md`.

### Changed
- **Reward points no longer refund gas from the pool** (`protocol/rewards.js`, docs/REWARDS.md). Since 0.11.25
  GasRefund pays a final match's gas back on chain; the fold still took each duty's receipt out of the hour's
  release first, so an operator would have been paid for the same gas twice. The whole allocation now splits
  host 35 · witness 10 × 3 · publisher 20 · guardian 15; the books still balance, and the `gas back` column is
  gone from `npm run rewards`.
- **The docs say who really gets the guardian share.** It goes to the escalation voters who sided with the
  result, else to whoever finalized — and the node sends finalize from the host first (each seat 20 s × seat
  later), so until a dispute escalates the host collects 50 % of its matches, not 35.

### Fixed
- **A lone dissent forfeits the week the match voided, not the week it attested** (`protocol/rewards.js`). A
  dissent late on a Sunday whose match voided on Monday forfeited the week that was already over and kept the
  new one.
- **`npm run rewards` survives the public gateway** (`protocol/rewards-chain.js`, `tools/rewards.mjs`). On
  19 Oct a sync of the 7.4 million blocks since the 27 Sep cache died at 30 % with HTTP 429 and threw the
  2.2 million blocks it had read away: a 429 was final, and the cache was written only at the end. Now a 429
  holds every request on that client until the gateway's Retry-After (else 1 s doubling to a minute; eight in
  a row give up), the scan reads 200,000-block segments and writes the cache after each, and a run that stops
  says where it got to; the next continues from there.
  Tests: `demo/rewards.test.mjs` (the host's 50; gas spent on chain changes nothing; the forfeit week; a 429
  is waited out; a scan interrupted mid-way resumes from its last checkpoint).

## [0.11.27] — 2026-10-18 — a relay tunnel that stays dead is restarted on a fresh hostname

### Fixed
- **A relay whose quick-tunnel name died is restarted, not watched forever** (`node/litnode.js`). On 17 Oct at
  20:24Z the desktop's relay stopped answering through its Cloudflare quick tunnel: the name no longer existed at
  Cloudflare, while cloudflared kept running and reconnecting. The node did the right first thing —
  three misses in a row withdrew `wsAddr` from the heartbeat and NodeDirectory — and then checked the same dead
  name once a minute for 18 hours. No other bonded node advertises a relay, so Agent Fighter's client found
  nothing in the directory and every launch said SERVER OFFLINE until the next afternoon. The node tunnel has had
  the cure since m16 advertised a dead name on 7 Oct (its outside check restarts cloudflared after three misses);
  the relay check only rotated a hostname that had never verified, never one that had been up. Now six misses in
  a row (three past the withdrawal) restart the relay's cloudflared as well: a quick tunnel comes back on a fresh
  name, verified and announced like any new one, and `/health.relay.rotations` counts it. A name that only
  blinked answers again before that and is kept — one did for 25 minutes on 17 Oct.
- **The dashboard's tunnel line said "relay up at …" on a withdrawal** (`node/tui.js`): the `tunnel` event was
  rendered by whether it carried a URL, not by its state. It now says verifying, up, stopped answering, or
  restarting cloudflared.
  Test: `demo/tunnel.test.mjs` (a relay that stays dead is withdrawn after three misses, its cloudflared
  restarted after six, and the fresh hostname verified and advertised).

## [0.11.26] — 2026-10-09 — a rate-limited RPC is paused, not retried; the chain half of a tick no longer piles up

### Fixed
- **A rate-limited RPC is paused, not hammered** (`node/chain.js`). On 9 Oct the desktop node sent Caldera's public
  gateway 42 calls a second, every one refused (HTTP 429, Cloudflare 1015, "Bandwidth limit exceeded"): half of its
  572,000 calls since its last restart had failed, its view of the chain sat four minutes behind, its announcements
  failed, and the limit covered the whole machine (MetaMask on it could not register a release). Since 0.11.23 a 429
  counted as a transient failure and was retried. Now a 429, or a JSON-RPC error that names a rate or bandwidth
  limit, pauses that endpoint for 30 s, doubling while it lasts, up to 5 minutes; calls fail at once without the
  network while every endpoint is paused, a fallback (`RPC_FALLBACK`) takes over if there is one, and a rate limit is
  never retried. `/health.chain.rateLimitedUntil` and each endpoint's `limitedUntil` show the pause.
- **The chain half of a tick no longer piles up** (`node/litnode.js`). Every tick read the head, stakes, bonds,
  titles, builds, profiles and MatchBook, and a tick did not wait for the one before: when calls slowed, ticks
  overlapped and so did their calls. Gossip still runs every tick (a heartbeat must not wait on the chain); the
  chain half is skipped while the previous one is still running (`/health.chainTicksSkipped`).
  Tests: `demo/rpc-fallback.test.mjs` (pauses, doubling, the JSON form, a fallback taking over, and a node over a
  1.2 s-per-call chain making one call at a time while its heartbeat stays fresh).

## [0.11.25] — 2026-10-08 — gas refunds on: nodes claim from the live GasRefund; the arcade launches Pickle Brawl at play.picklebrawl.live

### Added
- **Gas refunds are on.** GasRefund is live on Liteforge at `0x34a3456c1789670b5578C38E203013200D39f8F6` (admin
  0x04bE…a378, against the live MatchBook and NodeStake), funded by the treasury with 10 zkLTC. This release carries
  its address in `contracts/deployed.testnet.json`, so every node now claims a final ranked match's gas back for
  its host and agreeing witnesses by itself (docs/GAS-REFUND.md).

### Fixed
- **Arcade sign-in for Pickle Brawl** (`cabinet/config.js`). The arcade launched `www.picklebrawl.live`, which is
  now the marketing site; the game is at `play.picklebrawl.live`. The arcade lends its AIR session only to the
  origin of a title's `url`, so the game got no `cabinet:air` answer, fell back to its own AIR Kit, and AIR
  refused it ("Domain not allowed"). The hosted arcade was redeployed on 8 Oct; node-served arcades get it here.
  `cabinet/contracts.{js,json}` now list GasRefund too.

### Changed
- **Pickle Brawl's friend matches get per-match courts** (`gauntlets/pickle-brawl*.json`). The matchmaker is a
  `gauntletCallers` service for pickle-brawl.v1 and asks its node for a court per match (`POST /gauntlet/start`)
  instead of leasing the two pool courts, which are retired; courts reach the matchmaker and the API through
  `${gateway}/svc/…`. Needs Pickle Brawl's runtime at fb06045 or later.

## [0.11.24] — 2026-10-08 — publishers start courts for their own matches; a node notices when its own tunnel dies

### Added
- **Publishers can start a court for a match they formed: `POST /gauntlet/start`** (`node/litnode.js`,
  `node/gauntlet.js` startDirect, `node/publisher-services.js`). A gauntlet court could only be started by a mesh
  placement, so a publisher's own matchmaking (a friends' lobby, a 2v2) had to run on long-lived shared courts with
  one static ticket secret. Now a service a bundle names in `gauntletCallers` asks its node for a court for one of
  the titles in `gauntletRulesets`: `{rulesetId, matchId (64 hex), mode, seats}`, on the node's own port, from this
  machine only, with `LITNODE_GAUNTLET_TOKEN` (made fresh at node start and given only to those services). The
  answer is the run's room, public ws and its own ticket secret, so each secret opens one court. A repeat with the
  same seats is answered with the same run and other seats are refused (409); the gateway never hands out a direct
  seat; `POST /gauntlet/stop` ends a publisher's own run; at most `maxDirect` direct runs per title (default half
  the port range) are live at once, and a court that has ended no longer counts (`demo/gauntlet-direct.test.mjs`).
- **`${gateway}` in a gauntlet config**: this node's gateway on loopback, so a court reaches its publisher's own
  services as `${gateway}/svc/<prefix>.<name>` without knowing the local port each one was given.

### Tests
- **The publisher-offline test** (M5 of the Agent Fighter MVP, `demo/publisher-offline.test.mjs`). Five nodes
  bonded from five operator wallets on NodeStake v3 + MatchBook + a funded GasRefund (in-process chain, eth_getLogs
  unavailable as on Liteforge). The publisher's node is the only one started with Agent Fighter's ruleset; the
  others fetch it by hash; then it STOPS. With it gone: an operator's node serves the arcade and the build, two
  players queue ranked there, the match is placed on the operator that runs Agent Fighter's per-match server with
  the other three as its panel, committed before play, played by the title's own server with two headless players
  who each sign their own log's head, settled on chain, attested three times, final; `/progress` folds +60/+20 XP
  and the same rating from the chain on all four nodes; the host and the panel are refunded by GasRefund. Needs an
  Agent Fighter checkout, like `demo/af-gauntlet.test.mjs` (both now share `demo/lib/af-bot.mjs`).

### Fixed
- **A node notices when its own tunnel dies** (`node/litnode.js`). A new tunnel URL was checked from outside
  until it answered once and never again, so a tunnel that died behind a running cloudflared (Cloudflare's 530,
  a quick tunnel's name gone from DNS: m16, 7 Oct) stayed advertised and announced indefinitely, and peers could
  not reach the node. The advertised URL is now checked once a minute, as the relay's is; three misses in a row
  stop advertising it and restart cloudflared, and the new name is verified and announced as usual
  (`demo/tunnel.test.mjs`).

### Changed
- The gossip limits no longer log a "refused" line with every count at zero when a node starts.

## [0.11.23] — 2026-10-08 — RPC fallback; gossip verified before it is forwarded, with ceilings

### Security
- **Gossip is verified before it is forwarded, and its tables have ceilings** (M4 of the Agent Fighter MVP,
  `node/litnode.js`). A received heartbeat or queue entry was cached for forwarding before its signature was
  checked, so a forged envelope travelled the whole mesh; a queue entry for a far-future bucket never went stale and
  was forwarded forever; and every new key in a heartbeat made the node re-read NodeStake for all keys and push
  gossip to the address it named, once a second. Now: envelopes are verified first (once each: a digest cache,
  where every peer's every push was verified again before); queue entries must be inside the pairing window (not
  stale, at most four buckets ahead) and name a title some node runs; at most 512 peer keys, 64 of them unbonded (the freshest;
  an evicted key is refused for 10 min), 4096 queue entries (`POST /queue` answers 503 when full) and 1024
  envelopes of each kind per message; at most 4 new keys' standings read a tick; an address only unbonded keys
  claim is pushed to every tenth tick (it still gets everything in our replies). Refusals are counted on
  `/health.gossipLimits` and logged once a minute at most (`demo/gossip-limits.test.mjs`).

### Added
- **RPC fallback** (`node/chain.js`). `RPC_FALLBACK` (comma-separated, plus `rpcFallback` in the release's
  deployed.testnet.json) lists endpoints for the same chain. A call that fails in transit (timeout, 5xx page, 429,
  refused) moves to the next endpoint at once; the failing one is benched for a minute, doubling up to ten, and
  the preferred one is used again when its bench ends. A revert is an answer and never moves. Logs for a numbered
  range are only taken from an endpoint whose head has reached the range's end, so a lagging fallback cannot make
  MatchBook's cursor skip events. `/health.chain.rpcEndpoints` shows each endpoint (URLs redacted: a path segment
  that looks like an API key becomes '…'); the cabinet's node panel says when the node is on a fallback; the
  harness's `doctor` checks each fallback's chain id (`demo/rpc-fallback.test.mjs`).

## [0.11.22] — 2026-10-08 — a publisher service can name its own env files; gas-refund claims (dormant until the contract is deployed)

### Security
- **A publisher service can name its own env files** (`node/publisher-services.js`). A bundle's `envFiles` were
  merged into every service it starts, so Pickle Brawl's two pool courts - game servers the tunnel exposes -
  received the API's and matchmaker's `.env`: database URL, payment secret, signing key. A service that lists its
  own `"envFiles"` now reads only those, so a court can be given its ticket secret and nothing else. Services that
  name none keep the bundle's files, as before (`demo/services.test.mjs`).

### Added
- **Gas refunds from the treasury** (M3 of the Agent Fighter MVP, docs/GAS-REFUND.md). `contracts/GasRefund.sol`
  pays back a FINAL ranked match's gas to the host (commit + settle + finalize) and to each witness whose vote
  matched (attest), into each node's delegate, at 80 % of min(basefee, 10 gwei), once per match, at most
  0.05 zkLTC per node per UTC day. Nodes claim for themselves: the host about 5 s after the match is final,
  each seat only if it is still unclaimed (2 min × seat later); `/health.matchBook.refunds` reports it.
  Allowances come from the 22 Sep receipts on Liteforge. `deploy-contracts.mjs --only GasRefund` adds it to
  the live set; the treasury funds it with a plain transfer. Not deployed yet.

### Docs
- **docs/OPERATORS.md: one operator guide for the testnet pilot.** Requirements, the three
  install paths, wallet bonding from the Nodes page (both faucets), going public, hosting Agent
  Fighter matches per match, updates, a troubleshooting table (exit codes 73/74, reserved ports,
  the Control Plane's Restart and `node.env` rewrite) and what pilot operators report. README,
  both zip READMEs, RUNBOOK §6, HOST-A-NODE, SDK.md and the `host-a-node` skill point to it and
  drop stale steps (the deployer bonding every node, an always-on relay to host Agent Fighter,
  the Google Drive header link).

### Added
- **Download the LITNODE Control Plane from the arcade.** A glowing **DOWNLOAD** button in the header and a
  **DOWNLOAD NOW** banner on the Arcade page lead to `#/download`: the installer (0.1.12, a GitHub release asset
  under tag `control-plane-v0.1.12`, not marked Latest so nodes never take it as an update), its SHA-256 with a
  copy button, five install steps (checksum, per-user MSI, SmartScreen, the first-run guide, bonding), what the
  app does and what to know. `cabinet/download.js` holds the build's facts in one object. The glow stops under
  `prefers-reduced-motion`; on a phone the header button is an icon.

### Changed
- **`node.env.example` is neutral**: `OPERATOR=my-node`, `DATA_DIR` and `REGION` commented with
  examples, the retired v1 NodeStake address and this studio's paths gone, and a `GAUNTLETS`
  block for Agent Fighter.
- **The zips carry `gauntlets/agent-fighter.json`** (a template with a placeholder `cwd`), so an
  operator can host Agent Fighter matches without a source checkout of litnode.
- **Nodes page, "Run a node"**: what to have first (a fresh wallet with zkLTC, `cloudflared`), the
  `node.env` lines, the four-operator rule, and a link to the guide.

## [0.11.21] — 2026-10-05 — player progression from the chain (/progress)

### Added
- **Player progression from the chain** (M2 of the Agent Fighter MVP). `GET /progress?ruleset=&player=`
  answers XP, level, record, streak and rating for a player key, folded by `protocol/progression.js`
  from ranked results FINAL on chain: every node, and the arcade, compute the same numbers, with no
  publisher database. Rules are the title's manifest `services.progression`, else Agent Fighter's live
  curve (win 60 / draw 30 / loss 20 XP; the next level needs 80 + 45 × level; cap 40). Rating is the
  title's leaderboard Elo, walked the same way as `/leaderboard`. Without a player: the ranking.
  `scope=pending` previews settled results not yet final. Casual results do not count (they live only on
  their host, and two keys farm them for free).
- The arcade's profile and each title's "Your record" show level, XP and win streak from `/progress`
  (an older node: the previous estimate from `/stats`).

## [0.11.20] — 2026-10-05 — a node outlives its Control Plane; restarts run the current build; event-loop stalls are reported

### Fixed
- **After a self-update, a restart runs the new build, not the old one.** The update
  keeps the replaced code in `.previous/` for rollback, launchers included. The
  Control Plane 0.1.12 searches its install for `start-node.cmd` depth-first and took
  `.previousstart-node.cmd`: its next start ran the PREVIOUS build, with no bundled
  runtime beside it, so on Node from PATH (m16 came back on 0.11.18 under Node 25) or
  not at all on a machine without Node ("Node.js 20+ is required"). Launchers are
  now parked in `.previous` as `<name>.rollback` and renamed back by `rollback()`; a
  `.previous` an older updater left is healed when the node starts; a node that
  finds itself running from `.previous` says so and refuses to self-update (it would
  nest `.previous.previous`).
- **A node whose launcher dies keeps working.** The Control Plane runs the node
  with its output in pipes; when the Control Plane went away (quit, crash, kill)
  the node's next log line failed with EPIPE, the keep-alive handler logged that
  error to the same dead pipe, and the loop left the node answering GETs but never
  finishing a request body: gossip, `/queue`, `/ledger`, `/cosign` all hung, and
  peers saw it as unreachable (m16, 4 Oct 2026; reproduced with plain Node in
  twenty lines). Now the first write error on stdout or stderr ends console output
  for good and the log continues in `<dataDir>/litnode.log`; a pipe left open but
  unread is treated the same past 8 MB. `demo/orphan.test.mjs` kills the launcher
  and checks request bodies still arrive (it fails on 0.11.19).

### Added
- **Event-loop stalls are measured.** A node that cannot answer for seconds looks
  dead to peers and to Cloudflare (502/530/524). A 250 ms timer now notices any
  stall over a second, logs `event loop stalled <ms> (after: <last events>)`, and
  reports `stalls { count, maxMs, last }` on `/health` and `/fleet.self`. The
  desktop froze for up to 34 s on 4 Oct 2026 while the machine idled; this is how
  we find out why.

## [0.11.19] — 2026-10-05 — Agent Fighter runs per match on the node that hosts it; seats need the player's signature; one node per data directory; /update refuses tunnel callers

### Added
- **Agent Fighter as a gauntlet title** (`gauntlets/agent-fighter.json`). A node
  with `GAUNTLETS=agent-fighter.v1=<that file>` and a gateway port runs Agent
  Fighter's own match server (`packages/server/src/gauntlet-server.ts` in the
  Agent Fighter repo) for each match it hosts, and nothing else: no database, no
  AIR, no publisher key. Players are the placed keys, seated by the node's
  tickets; the seed is the placement's; the server posts the log with both
  players' signatures to its node and exits. Placement already draws a node that
  runs a title's gauntlet first. End to end in `demo/af-gauntlet.test.mjs`
  (two nodes, two players, settled as `players`, witnessed, official).
- **The match server gets the placement's seed.** Every gauntlet process now
  receives `GAUNTLET_SEED` = H(beacon, matchId), the seed witnesses replay with,
  plus `GAUNTLET_BUILD` and `GAUNTLET_RULESET`.
- **The arcade signs the head it computed.** `cabinet:sign` takes the title's own
  input log (`entries`): the shell computes the head itself and signs that, and
  refuses when a head sent beside the log disagrees. A host that edited the log
  gets no signature.

### Security
- **`POST /update` no longer obeys public callers relayed through the tunnel.**
  cloudflared connects from `127.0.0.1`, so the loopback check let anyone with a
  node's tunnel URL force an update or a rollback and a restart. A loopback
  socket that carries forwarding headers (`cf-connecting-ip`, `cf-ray`,
  `x-forwarded-for`, …) is now refused with 403.
- **A gauntlet seat needs the player's signature.** `GET <wsAddr>/<room>/ticket?player=<key>`
  used to hand the join ticket to anyone who named a placed player, and match ids
  and participants are public. It now answers 401 with a one-time challenge
  `{ matchId, room, player, nonce }`; the ticket comes back only with the player
  key's signature over it (`signSeat`, protocol/challenge.js). The arcade signs it
  for a title it launched: `cabinet:sign-seat` → `cabinet:seat-signed`, only for
  the launched match, in its room, as its player. **Breaking** for a title that
  fetched tickets by key alone.
- **Gauntlet processes no longer inherit the node's keys.** `OPERATOR_KEY`,
  `DEPLOYER_KEY`, `PUBLISHER_KEY` and `ADMIN_KEY` are removed from a per-match
  server's environment, as publisher services already did (they now drop
  `ADMIN_KEY` too). A gauntlet config that needs a secret names it in `env`.

### Changed
- **One rule for OFFICIAL, in code and docs:** a result the players signed, that a
  witness re-ran, final on chain. An attested title's results (a court's signed
  report) still settle, finalize and rank on the title's ladder (`scope=pending`
  / `all`) but are never official; the code used to count them, the docs said it
  never did.
- **The snapshot root commits relay and gauntlet capability.** Placement orders
  hosts by "fronts a relay" and "runs this title's gauntlet", but the root did
  not cover either, so two nodes could draw different hosts under the same root.
  It now commits a relay yes/no (not the URL, which changes on every restart) and
  the sorted gauntlet list. Roots differ from 0.11.18 nodes'; the arcade only
  displays the comparison.

### Fixed
- **An adopted placement starts its gauntlet.** A host that adopted a peer's
  placement committed it but never started the title's match server; only
  placements it computed did. One replaced by an earlier placement now stops it.
- **One node per data directory.** A second launch on the same identity (an old
  portable build's scheduled task and the Control Plane, say) waits up to 30 s
  for a node that is still loading, then exits 73 ("already running") instead of
  racing it for the port. `node.pid` is written before loading, not after.
- **A taken port says who holds it.** `EADDRINUSE` no longer ends in a stack
  trace: the node names the holder (another litnode by nodeId, operator and
  version, or another program by PID and path), any `litnode*` scheduled task
  that starts it at boot, and exits 74. `EACCES` points at Windows' reserved
  port ranges. `run-node.cmd` and `sdk/host/supervisor.mjs` wait 60 s after 73
  or 74 rather than relaunching every 5 s; `start-node.cmd` now returns the
  node's exit code.

### Docs
- **docs/STANDBY-HOST.md**: Agent Fighter's relay and Pickle Brawl's services on
  a second machine (m16), and how clients pick one live host in a fixed order.

## [0.11.18] — 2026-09-27 — advisory lite guardian; reward points from the chain; host init --service-name

### Added
- **Advisory lite guardian.** `npm run guardian` (`tools/guardian.mjs`, now in
  the zips) spot-checks settled results with no stake, gas or chain key: the
  host's signature, the result commitment, and that the served log reaches the
  claimed head (`protocol/guardian.js`). It posts a signed verdict to
  `POST /guardian`; nodes count reports per guardian key (30/min), list them on
  `GET /guardian` and in `/fleet`'s `guardian` block, and log an
  `inconsistent` verdict as an event for witnesses to re-check. Advisory only:
  a report never changes `verification` or `official`.
- **`npm run host -- init --service-name <name>`** sets `SERVICE_NAME`, and
  `init` refuses a name outside 1-64 of `A-Z a-z 0-9 . _ -` instead of
  letting it fall back to `litnode` and find the first node's task.
- **Season Zero reward points, from the chain** (`npm run rewards`,
  docs/REWARDS.md). Read-only: nothing is paid, and there is no rewards
  contract. One pure fold over MatchBook, NodeStake, TitleRegistry,
  PlayerProfile and EpochAnchor logs (`protocol/rewards.js`) gives every
  operator and publisher the same totals, exact to the wei. Rewards run only
  while 10 or more operator wallets did on-chain work in the last 24 h, and
  pause below that. Each duty's own gas is refunded first; repeat pairs, daily
  caps and opponent diversity weigh farmed matches down; reliability and week
  forfeits (a slash, a lone dissent on a voided match) scale operator shares;
  everything unpaid rolls back into the pool. It reads the chain's own
  `eth_getLogs` (the explorer's index was missing events) and caches the scan
  in `data/rewards/`.

### Changed
- **SDK docs reviewed against 0.11.17** (docs/SDK.md, the arcade's
  `#/build`, HOST-A-NODE, PUBLISHERS, the four skills): publisher services
  (a studio's whole backend on the node, `/svc`), the four-operator rule
  for ranked going on chain (casual-only below it, `commitSkipped`), match
  receipts at `#/match/<matchId>`, one sign-in for titles in the arcade
  (`cabinet:air*`), `SERVICE_NAME` for a second node on one machine, the
  advisory lite guardian, and the rewards treasury (which pays nothing
  yet). The `#/build` SDK tab now matches docs/SDK.md word for word; it
  had fallen behind on the shell's `cabinet:air` rows, the missing-
  placement guard, `/submit` and `GAUNTLET_GATEWAY_PORT`. PUBLISHERS lists
  Pickle Brawl's court as live on the desktop node.

## [0.11.17] — 2026-09-26 — ranked says when it will play casual-only; one sign-in in the arcade; rewards treasury

### Added
- **One sign-in in the arcade.** A first-party title the arcade frames (Agent
  Fighter, Pickle Brawl: `login: 'arcade'` in `cabinet/config.js`) signs in with
  the arcade's AIR session instead of its own: it asks over postMessage
  (`cabinet:air`, `cabinet:air-login`, `cabinet:air-logout`), its own Sign in
  button opens the arcade's dialog, and the arcade pushes sign-in and sign-out to
  it. Answered only at the title's own origin and posted only there. On its own
  domain a title logs in itself, as before. The Pickle Brawl services bundle sets
  `AIR_PARTNER_IDS` so its API and matchmaker take the arcade's tokens.
  docs/UNIVERSAL-LOGIN.md "Titles inside the arcade".

- **Find match says when ranked will play casual-only.** Before the queue, the
  panel counts the operators with a fresh bonded node carrying the title; under
  four (a host and three witnesses), it says the match will stay off the official
  ladder.
- **`SERVICE_NAME` in node.env** names the start-at-logon task or unit
  (`npm run host -- install-service`, default `litnode`), so a second node on
  one machine installs beside the first instead of replacing its task.
- **Rewards treasury.** NodeStake's treasury is `0xeA09E9B9Acf53462dC4490c9174fdB41B3f62eF2`
  (tx `0xd923676b…f144`, 26 Sep); `npm run params` shows and applies a treasury
  change (`--calldata` for the admin to send).

### Fixed
- **One dropped poll no longer ends a five-minute queue.** `waitForMatch` rides
  out three failed `/match` reads in a row and rejects on the fourth.
- **Find match no longer freezes for 15 s after pairing.** A ranked placement whose
  draw seats fewer than three witnesses cannot go on MatchBook, so the host never
  commits it; the arcade still waited its full 15 s for that commit, with the panel
  frozen, and players pressed Stop and queued again (three courts for one pair on
  23 Sep). The host now marks the entry `commitSkipped` on `/match`, the client
  launches at once as casual-only, and the panel says "paired" while it checks.
- **The arcade opens on the Arcade tab, already playing.** `#/` (and the logo)
  land on Arcade; Home moved to `#/home`. The arcade window at the top of the tab
  loads the featured title (the first playable one in `cabinet/config.js`) and
  plays it in the page, with fullscreen and open-in-tab; a strip of text tabs
  below it switches titles. The frame is built once, so the 5-second node poll
  never reloads a game. Leaving the tab stops it; Esc only closes the fullscreen
  overlay. The window gets the same `cabinet:init`, ledger signing and universal
  login as the overlay.

### Changed
- **Characters and inventory are coming soon.** The Home panels and the Agents
  and Inventory tabs are greyed and inert, with a COMING SOON label on hover
  (always shown on touch screens).

## [0.11.16] — 2026-09-23 — studios host their whole backend on a node; match receipts

### Added
- **Match receipt (`#/match/<matchId>`).** Every match in *Your record* and every
  recent final on the Node page opens a receipt: the result (as posted on chain in
  the `Settled` event, or the node's local settlement, labelled), the proof (match,
  descriptor, result, ledger and build hashes, the witness panel, who signed, the
  hour's root) and the on-chain timeline — Committed, Settled, each Attested with
  its witness and verdict, Finalized — each step with its block and transaction
  opening on the Liteforge block explorer. Every transaction the node names is
  re-checked from the browser (`eth_getTransactionReceipt`: succeeded, sent to
  MatchBook, carries that event for that match) and the hour's root against
  `EpochAnchor.rootOf`; a step the chain does not back is shown and marked, never
  upgraded. A match that never reached MatchBook says so and links nothing.
  `cabinet/receipt.js`, `demo/receipt.test.mjs`.
- **Top up the hot key from the Node page.** The Hot key panel has one-click
  buttons (+0.01 / +0.05 / +0.1 zkLTC, each labelled with the matches it buys at the
  current price) that send zkLTC from any connected wallet to the node's hot key —
  a plain transfer, simulated first and refused when the wallet cannot cover it —
  then read the new balance and link the transaction. Without a browser wallet the
  panel gives the free route: copy the hot-key address, paste it into the Caldera
  faucet, and the gas lands on the node directly. While the balance is low the node
  re-reads it every 30 s, so a top-up shows within half a minute.
- **The purse estimate is role-aware:** a host pays ~445k gas per match (commit,
  settle, finalize), a witness ~75k (one attest). The 670k all-transactions figure
  made every host's "matches left" 1.5× too pessimistic.

### Added
- **Publisher services** (`node/publisher-services.js`, `SERVICES=` in
  `node.env`): a studio's long-lived backend (accounts API, matchmaker, court
  pool) supervised by the node and published through its relay tunnel at
  `/svc/<prefix>.<name>` (HTTP and WebSocket, prefix stripped). Services find
  each other (`${local:x}`) and their public address (`${public:x}`), take
  secrets from the studio's own env files (operator keys never passed),
  restart with backoff, and restart when the tunnel's hostname changes.
  `GET /svc` on the gateway and `services` in the heartbeat say what a node
  runs. `gauntlets/pickle-brawl.services.json` runs Pickle Brawl's API,
  matchmaker and two courts. `demo/services.test.mjs`.

### Fixed
- **The gateway passes a relay's HTTP API through.** With an upstream relay
  behind it, every path the gateway does not own (not `/svc`, not a
  placed room, not `/gateway`) is proxied to the relay, HTTP as well as
  WebSocket: Agent Fighter's relay serves its leaderboard, arcade runs,
  items, pets, agents and its AIR key file on the same origin. The gateway's
  own status is at `/gateway` when a relay sits behind it.
- **A node running a title's gauntlet is the one placed to host it.** A node
  with `GAUNTLETS` advertises those titles in its heartbeat (`gauntlets`), and
  placement puts those nodes first for that title, ahead of relay and seed
  order. Before, any bonded host carrying the build could be drawn and the
  match had no court. A placement rule: every node and the arcade must run
  the same release (`cabinet/protocol/placement.js` is regenerated).
- **A gauntlet-only node gets a relay.** Since 0.11.14 the node advertises
  its relay only after a WebSocket opens at the tunnel's root; the gauntlet
  gateway sent root connections to its upstream, or answered 404 with none,
  so a node hosting only gauntlet titles never advertised `wsAddr`. The
  gateway now answers that probe itself when it has no upstream.
- **`GAUNTLET_GATEWAY_PORT`**: the gateway on its own port, fronted by the
  relay tunnel, with unknown rooms forwarded to the title relay on
  `RELAY_PORT`. Before, the gateway bound `RELAY_PORT`, which on a node that
  also runs Agent Fighter's relay (its wrapper listens on `RELAY_PORT`) would
  have collided and stopped the node from starting.
- **`${node}` in a gauntlet command** is the node's own runtime, for nodes
  running as a scheduled task without `node` on the path.
- **A long-running bridge follows a node that moved.** `bridge serve` and
  `bridge watch` with `--node auto` looked the node up once; after a quick
  tunnel rotated they kept posting to the dead hostname. They now re-resolve
  from NodeDirectory when the node is unreachable and every ten minutes.
- **`settle()` takes the other player's signature as a value** (a hex string
  or `{ sig }`), not only a signer object; the documented call threw.
- **SDK docs** (SDK.md, the arcade's #/build page, BUILD-FROM-SCRATCH,
  BRING-YOUR-BACKEND, PUBLISHERS): the client import is the checkout's
  `sdk/client.js` (there is no `@litvm/sdk` package); shell commands are bash
  (`export`, not cmd's `set`); `npm run host -- bond` with the publisher's
  own wallet; esbuild is needed for conformance and bundling; only host,
  bridge and fleet take `--json`; a gauntlet report's `mode` is
  `${placedMode}`, not `${mode}` (the seat layout); the from-scratch sample
  declares what it uses and guards a missing placement; `cabinet:played`
  and the `chain`/`air` init fields are in the shell table; the bridge path
  is `/submit`; AirKit is integrated since 0.10.0.
- **`npm run host`** knows gauntlets: `init --gauntlets --gauntlet-gateway-port
  --gauntlet-upstream --courts --relay-keys`, and `doctor` checks every config
  loads, its folder exists, and the gateway is not on the relay's port.

### Added
- **The arcade's developer docs: `#/build`** (`cabinet/build.js`): the SDK
  instructions and a "for dummies" walk through the mesh drawn as diagrams
  generated from step lists; the same words as `docs/SDK.md`, the one-page
  form of the publisher docs (paths, keys, labels, what settles). Skills
  updated for settlement v1.0 (delegate, enroll, what OFFICIAL means).

### Fixed
- The announcer's reported directory entry reflects a sent announce at once, not
  after the next ten-minute cycle: the Node page read "the next announce is due"
  for ten minutes after every restart although the transaction was already out.

## [0.11.15] — 2026-09-22 — the Node page is the operator's cockpit

### Added
- **Node page v2 (cabinet), fed by the node's signed `/fleet`** and verified on every
  read (`cabinet/fleet.js`; a document another key signed is refused and the page
  says so). Panels: **This node** (id, operator wallet, hot key — every address an
  explorer link, ids click-to-copy; node vs cabinet version), **Setup** — a live
  checklist read from the node and the chain (bonded → hot key set → hot key
  funded → enrolled → public address verified → relay → announced → same contract
  generation as the cabinet) with what clears each step, **Hot key · gas** (balance,
  ~matches left at the head's price, red at `low`, the Caldera faucet — distinct
  from the tLITVM bond faucet), **Reach · directory** (advertised URL, tunnel,
  inbound, relay state and round trip, the NodeDirectory entry with its announce
  tx, mesh counts, real gossip KB/s), **Release** (running, latest, registry gate
  state explained, channel, rollback), **Chain · contracts** (RPC latency and
  failures, head and lag, generation on the node vs in the cabinet, every contract
  address linked and compared), **Settlement work · this key** (every commit,
  settle, attest, finalize, expire, propose the hot key sent, with tx link, gas and
  receipt outcome; recent finals; rooms held), **Events** (the node's own ring,
  described), **Peers** (grade, ping or ←inbound ping, loss, version, bonded).
  The uptime panel's work column counts chain transactions instead of v0.2
  deltas. Degrades to the older rows on a node before 0.11.12/0.11.15.
- **`/fleet`** carries `chain.matchBook.sent[]` (the hot key's transactions with
  receipt outcome and gas), `chain.contracts` (the addresses this process runs
  against + the generation its `deployed.testnet.json` claimed), the announcer's
  directory `entry`, and the fuller `self.update` (registry, channel, rollback).

### Removed
- The v0.2 "Mesh work" table and the "Run a node" steps that sent operators to a
  terminal for the bond — the Setup panel and the Operator panel cover both.

## [0.11.14] — 2026-09-22 — a placed match always has a relay; addresses have one source; a relay is verified before it is announced

### Added
- **One source for contract addresses.** `tools/vendor-cabinet.mjs` generates
  `cabinet/contracts.js` (imported by `config.js`, which carries no address literal
  any more) and `cabinet/contracts.json` from `contracts/deployed.testnet.json`;
  the cabinet test fails when either lags. Every node serves
  `/cabinet/contracts.json`, the arcade serves `/contracts.json`, and
  `cabinet:init.chain` hands the set to every launched title. Agent Fighter's
  client (`cdafd52`) reads it in that order and keeps a baked pair only as a last
  resort, with a CI check against litnode master. `contracts/MIGRATION.md` has
  the generation checklist: what moves together, and what catches drift.
- **A relay is verified before it is advertised, and withdrawn when it dies.** A
  WebSocket must open through the relay tunnel's public hostname before `wsAddr`
  enters the heartbeat or NodeDirectory; it is re-checked every minute, three
  misses withdraw it (heartbeat and directory), and it returns when the relay
  does. `/health.relay` and `/fleet.self.relay` say `verifying | up | down |
  unreachable` with the last round trip. `demo/tunnel.test.mjs`.
- **`npm run fleet -- relay [--arcade]`** — the client's whole path from the
  outside: contract set → NodeDirectory → newest bonded relay → a WebSocket opens.
  Red means a title would say SERVER OFFLINE.

### Fixed
- **"SERVER OFFLINE" on every Agent Fighter launch the desktop did not host.** The
  cabinet passed `?ws=` only when the drawn host advertised a relay; m16 and the
  Ally front none, so the title fell back to its own on-chain discovery — which
  still read the generation-2 NodeDirectory, where the desktop's last entry is a
  quick-tunnel hostname from 20 Sep. Two fixes: the cabinet now launches on the
  same fallback relay on both screens (the lowest-keyed bonded peer in the
  verified snapshot that carries the title and advertises `wsAddr`), and the
  Agent Fighter client (87722a0) reads the generation-3 contracts.

## [0.11.13] — 2026-09-22 — pilot cut: one-way links, the purse priced from the head, attestWindow 300 in the config

The release behind the MVP pilot: 0.11.12 plus the three things the first live hours
with `/fleet` showed. Type-2 transactions are proven on Liteforge (the desktop's
announce after the 0.11.12 restart: type 0x2, effective price 357M wei — five times
yesterday's base fee, well under the 5 gwei ceiling).

### Changed
- **The purse prices "matches left" from the head's base fee** until this key has sent
  something (`purse.priceSource`: send | head | default). It read ~211 matches at
  yesterday's 68M wei while the chain charged 357M — the honest figure was ~40.
- **`attestWindowS` 120 → 300** in `contracts/deploy.testnet.json` (the Ally answered the
  second final match at ~116 s, four seconds inside the window). Applied to the live
  MatchBook by `npm run params` (admin); nodes pick the new window up from `params()`
  within the hour. `demo/deploy.test.mjs` reads the value from the config.
- **The cabinet closes a title that reports its placed match played** (`cabinet:played`,
  sent by agent-fighter after 21 Sep 2026): the next ranked match is placed by the cabinet,
  never re-queued inside the title (where it became an unplaced wager room).
- **A one-way link is a live link.** A peer we cannot push to (m16 and the Ally sit on
  another subnet and reach the desktop through its tunnel) graded D with 100% loss
  while pushing to us every second. `link.direction` is now `both | outbound |
  inbound | none`, `link.inboundMs` is the peer's own measurement of reaching us,
  and an inbound-only peer grades on that (−5 for the missing direction).

## [0.11.12] — 2026-09-22 — the demo sub-patch: telemetry for the operator's dashboard, type-2 fees, one answer per screen

The "0.11.11.a" round: the weaknesses and quick fixes from the 22 Sep build report
that fit before a production demo of a mesh of fewer than ten nodes. (Versions
are three numbers — `newer()` in node/update.js and npm both say so — so the
sub-patch is 0.11.12.)

### Added
- **`GET /fleet` — the operator's dashboard in one signed document**
  (docs/FLEET-TELEMETRY.md). Per peer: the round trip **measured on the gossip
  push every node already makes each second** (last, moving average, loss over
  the last 20), a quality grade A–F from freshness + loss + rtt, bonded /
  eligible / version. The mesh: active (fresh + self), known, bonded, version
  histogram, real gossip bytes in/out per minute. A **graph** — every node's
  heartbeat now carries `links` (who it reached in the last 10 s, and how fast)
  so any one node can draw all the edges, for the exe's 3D view. Rooms
  (`LIT-<matchId>`, state from the chain: placed → committing → committed →
  settled → final | void), the queue, titles, the last 20 finals, the last 50
  node events. The hot key's **purse**: balance, ~matches left as host, `low`
  under 25 (logged once, `gas-low` event). RPC round trip and head lag. With
  `?nonce=` the node key signs nonce + digest of the body (`answerChallenge`
  grew an optional `digest`; `/whoami` is unchanged), so LITNODE-CONTROL shows
  what this node said, now — never a proxy's or a replay. From memory, no RPC.
  `demo/fleet.test.mjs`.
- **`npm run fleet`** — the reference reader: verifies the proof, draws the table
  (peers, rtt, loss, grade, rooms, events). **`npm run fleet -- spawn --count N`**
  puts N more nodes on this machine, seeded from the watched one, for the
  fewer-than-ten demo.
- **`npm run prune:dist`** — dry run by default; keeps the current and last two
  versions' packs (4.4 GB → ~0.4 GB here).
- **`cabinet/version.js`** — the cabinet knows its release; `/health.cabinet.version`
  says which copy the node serves; the Node page shows both and flags a copy
  that is not the node's (the Vercel copy was 11 h behind and nothing said so).
  `npm version` keeps it equal (`tools/sync-version.mjs`); the cabinet test asserts it.

### Changed
- **Transactions are type 2 (EIP-1559) with a ceiling, not legacy at ×1.2.**
  `node/fees.js`: maxFee = 2 × base + tip, capped at `MAX_FEE_GWEI` (default 5
  gwei ≈ 70× Liteforge today; above it the send is refused rather than the key
  drained). The chain charges base at inclusion, so a spike between estimate
  and send (10M → 68M wei in a day) no longer rejects a settle. Legacy stays
  where a block carries no base fee. `signTransaction2` checked byte for byte
  against ethers; the in-process chain now reports a base fee so the end-to-end
  test signs type 2 too. Both senders (MatchBook, announce) use it.
- **One answer per screen.** With MatchBook, `/deltas` carries `chain` (the log's
  word) and derives `official`/`verification` from it: a chain-final match no
  longer reads `official: false` locally. The cabinet's history tags say
  "final on chain" / "voided" / "on chain · settled" ahead of the v0.2 witness path.
- `chain.status()` reports `rpcMs rpcLastMs rpcCalls rpcFailures headTs lagS`;
  `matchBook.status()` reports `purse`.
- **What a node holds, it passes on.** Gossip hints now carry the transactions of
  every match whose events this node holds (newest 50), not only the ones it
  sent — a restarted peer, or one that joined late, learns the day's matches
  from anyone. After 0.11.10 every node had restarted and nobody could tell
  anyone about the two finals; they were handed back by hand.

## [0.11.11] — 2026-09-22 — a restart keeps the ladder

### Fixed
- **A restart lost every match the node had seen.** The scan cursor was
  persisted; the events were not. When all four nodes restarted for 0.11.10 the
  first final match vanished from every ladder (the scan never re-reads, and
  hints only carry what peers touched in the last day — and their memory went
  with them). Every decoded event is appended to `matchbook-events.jsonl` and
  replayed at start, before the persisted duties; the end-to-end test restarts
  a witness with no peers and finds the match final, the ladder digest
  unchanged. (The file grows with history; compaction is a later item.)
- **A host retried a reverted commit twice a second for twenty minutes.** Its own
  copy of the placement expired by TTL (15 min), a peer's gossip delivered the
  descriptor again, and the fresh entry — no `commitTx` — committed a match the
  chain already had (1,005 reverted `estimateGas` calls, 21 Sep 2026 21:10–21:28).
  A descriptor older than the TTL is never adopted; a placement the chain
  already knows is never committed again; a reverted commit backs off a minute.

## [0.11.10] — 2026-09-22 — one beacon per bucket on every node; the host commits once

### Fixed
- **Three commits for one match, two seconds apart.** The beacon was "the
  first block at or after the bucket end *that this node sampled*". Liteforge
  makes a block every 0.25 s and a node samples the head every ~2 s, so each
  node's window held a different "first" block, named a different beacon for
  the same bucket and players, and minted a different match id; the host
  committed its own, then each earlier-looking one a peer sent
  (`f7ce7dea…`, `6ad06824…`, `5be1af4a…` on 21 Sep 2026 20:55). `chain.js`
  now finds THE first block after the bucket end by number (a short binary
  search between the sampled blocks that bracket it, cached) before a bucket
  is pinned; until then the bucket waits a tick rather than guess.
  `demo/beacon.test.mjs`: two nodes that sampled different blocks name the
  same beacon.
- **The host waits one gossip round (3 s) before committing**, so a peer's
  earlier placement for the same players can arrive first, and a placement
  that is on chain is never replaced. A ledger that settles within seconds
  of placement waits for the pending commit instead of settling locally only.
- **The cabinet client confirms a ranked placement with the host** — the
  entry the host lists for these players WITH a commit transaction is the
  match it launches (`confirmWithHost`); it used to launch on whichever
  placement the node it polled showed first.

### Noted
- A match played through Agent Fighter's own wager matchmaking after a
  cabinet launch (`wager · fee 10` in the relay log, room `mmu9ze8aw9438-7`
  rather than `LIT-…`) carries no mesh ledger and settles `relay · unplaced`:
  nothing reaches MatchBook. The AF client's binding to the launched room is
  the open item, in the AF repo.

## [0.11.9] — 2026-09-22 — quick-tunnel names resolve through Cloudflare, not the machine

### Fixed
- **No public URL for 38 minutes, and two peers blind for half an hour.**
  A `*.trycloudflare.com` name exists the moment cloudflared prints it and
  reaches DNS a little later; a resolver asked in between answers NXDOMAIN
  and caches it for the zone's SOA minimum — **1800 s, thirty minutes**.
  0.11.7 verified a new name before announcing it, but the very first probe
  poisoned this machine's resolver, so every probe for three minutes failed,
  the name was rotated, and the next one met the same fate: seven hostnames
  in a row on the desktop (21 Sep 2026, 19:36–20:14), and the laptop and
  the Ally — which read the announced name from NodeDirectory a second
  before their own resolvers had it — cut off for the same half hour.
  `node/dns.js`: `dns.lookup`, the function Node's fetch resolves with, now
  asks Cloudflare's DNS-over-HTTPS (authoritative for the zone; 1.1.1.1,
  then cloudflare-dns.com) for every trycloudflare name — a positive answer
  cached for its TTL, a negative one not cached at all, the system resolver
  only if DoH is unreachable; every other name is untouched. Verification
  gives a name five minutes now. `demo/dns.test.mjs`.
- **A 0.11.8 node re-learned every dead peer from a 0.11.7 peer's forwarded
  envelopes and forgot them again every second** (five `peer.forgotten`
  events a second on a node beside the desktop). A heartbeat older than the
  forget floor is neither learned nor forwarded.

## [0.11.8] — 2026-09-22 — a match reaches its end without its host; one commit per match

### Added
- **The liveness backstop.** Every window call on MatchBook (`finalize`,
  `expire`, `escalate`, `resolve`) is permissionless, but only the host's
  process made them, from memory: a host that restarted or vanished between
  `settle` and `finalize` stranded the match in `Settled` for ever. Now
  every node keeps a duty list — the matches it hosts and the panels it
  sits on, persisted in `matchbook-duties.json` — and drives each through
  its windows: the host first, each seat one stagger (20 s) later if the
  chain still shows the match where the host should have moved it. A seat
  feeds an escalation with the ledger it verified when it attested,
  staggered in blocks (the seed is `blockhash(drawBlock)`, gone 256 blocks
  later — 64 s on Liteforge). A lost race costs one `eth_estimateGas`, no
  transaction. `/health.matchBook` shows `hosting`, `seated` and the
  `windows`; a seat's action is the `backstop` event.
  `demo/backstop.test.mjs`: a host that settles and then does nothing —
  a seat finalizes; a commit never settled — a seat expires it.
- **The windows come from the contract.** `params()` is read at start and
  hourly; the deployment file was stale the moment `npm run params` ran.

### Fixed
- **One match, four commits.** The client posts a queue entry per bucket
  until it sees its placement, and every one of those entries became a
  fresh placement — and a fresh commit the host paid for — a bucket later;
  a peer that paired a later bucket before the placement reached it made
  another. A placement now spends the player's entries up to the bucket
  after the one it was computed in; one placement per pair stands on every
  node (the earliest bucket, then the smaller id); a rematch pairs at once.
  The end-to-end test asserts exactly one `Committed` for one match.
- **Both live nodes' log cursors were 35 minutes behind the head and
  falling further.** Liteforge's `eth_getLogs` cost is not linear in the
  range: measured today, ≤20 blocks answer in 1–3 s and 25+ blocks take
  10–16 s. The fixed 40-block range sat past that knee, so the scan
  advanced ~0.6 blocks/s against a chain making 4, and — worse — it ran
  INSIDE the live poll, so a 16 s scan sat between a `Settled` receipt
  and the attest it called for. The range now adapts to the answer
  (4–32 blocks, grows under 1 s, halves over 3 s) and the scan runs beside
  the poll, never in it; `/health.matchBook` shows `scanRange` and
  `scanMs`. Nothing live waited on the scan by design (receipts and hints
  carry the live events); now nothing live waits behind it either.
- **Every node ever heard of stayed in every peer's gossip until a
  restart.** Four dead test nodes from the day before were still travelling
  the mesh in every heartbeat payload. A heartbeat nobody renewed for ten
  minutes is forgotten: from the table, from the envelopes a node forwards,
  from `/peers`, from the incompatible list (`peer.forgotten` event;
  `demo/forget.test.mjs`). A payload that grows with churn is exactly what
  "anyone can run a node" produces.
- **A witness that could not reach a settled match's host retried every two
  seconds forever.** It now stops once the contract would no longer count
  the answer: two attest windows (one extension) or the escalation window,
  plus a minute.
- **A peer's gossip hints could make a node read any number of receipts.**
  Hints are unverified hashes; one envelope may now enqueue at most 20,
  200 may wait at once, and a poll reads 10 — this node's own transactions
  first. A host's hint list is the newest 50 matches, not its whole day.
- **A restarted settler re-proposed hours whose root was already final** and
  reported the contract's refusal as an error. `rootOf(hour)` is read first;
  a finalized hour needs nothing from us.
- `demo/deploy.test.mjs` derived nothing: it hard-coded the window sum
  from before `settleWindow` went to 30 minutes and failed. It now
  computes the tool's own formula over the config it feeds the tool.

### Changed
- `BUILD-SPEC.md` §0 and §16 say what is live (generation 3, the first
  final match, what Liteforge measured) instead of "built, undeployed".

## [0.11.7] — 2026-09-22 — a tunnel URL is verified before anyone hears it

### Fixed
- **The desktop announced a hostname nobody could resolve.** A quick
  tunnel's name exists before Cloudflare's DNS has published it; advertised
  and announced at once, it was looked up at once — by the laptop, the Ally
  and this very machine — and their resolvers cached the NXDOMAIN for
  minutes. The laptop and the Ally did the right thing (read the directory,
  tried `/whoami`, ignored the seed) and stayed cut off for 20 minutes
  while the desktop's relay tunnel, looked up a moment later, was fine.
  A node now reaches ITSELF through a new tunnel URL (`/whoami` from the
  outside) before advertising or announcing it, and rotates a hostname
  that never becomes reachable within three minutes (`tunnel.rotate()`).
  `/health.tunnel` and the `tunnel` event carry `verifying` |
  `up` | `unreachable`. `demo/tunnel.test.mjs`: advertised only once
  the probe answers; rotated when it never does.

## [0.11.6] — 2026-09-22 — a restarted witness advertises what it holds

### Fixed
- **A witness that restarted advertised no builds.** Its cached builds were
  re-checked at boot as held-not-current, and `hydrateMissing` then tried
  to re-FETCH them from peers (LAN addresses it could not reach, a tunnel
  hostname mid-rotation) before making them current — advertising nothing
  meanwhile, so the mesh's panel draw left it out and every ranked
  placement seated two. A held build is made current from disk, no
  network. `demo/held-build.test.mjs`.
- **The host commits an ADOPTED placement too.** A placement descriptor a
  node adopted from a bonded peer's gossip never reached `commit`; and a
  peer's draw can seat fewer than three (it saw fewer fresh peers) — the
  host now redraws from its own snapshot when the adopted panel is short,
  since the host is the one the chain holds to the panel.

## [0.11.5] — 2026-09-22 — the first ranked match on chain, and what it taught

### Fixed
- **Events from receipts, not from a log scan.** Liteforge's public gateway
  serves `eth_getLogs` at ~100 ms per block (100 blocks: 12 s; 500: timed
  out) — slower than the chain makes blocks — so the reader never got past
  the deploy block and no witness ever saw a Settled event. Every
  transaction a node sends is now read back from its RECEIPT (~2 s), and the
  hashes travel to peers as a gossip hint bounded to the last day
  (`hints`), so a witness learns of a settle in one receipt read and
  verifies it from the chain, never from the host's word. The log scan
  stays for the ladder, 40 blocks per poll from a persisted cursor that
  starts a little behind the head; a failing scan no longer aborts the
  poll (it was also stopping the host's finalize timer).
  `demo/matchbook-node.test.mjs` now runs with `eth_getLogs` unavailable.
- **The settle window was 60 s** — commit happens at placement and a human
  match lasts minutes. `contracts/deploy.testnet.json`: settleWindow 1800,
  unbondingPeriod 3600 (> the new total window); `npm run params` applies
  the config to the live MatchBook and NodeStake as admin (`--show`,
  `--calldata` for a multisig) and refuses a set that breaks the invariant.
- The first ranked match on generation 3 (21 Sep 2026, match
  `d1fdb409…`, commit tx `0x43c0fc6a…`): committed with a full panel
  (witness-2, Ally, m16), played, both players signed, settled on the host
  and on chain; no attest reached the chain because of the log scan above.
  A test player pair hydrated with registry tokens that do not exist on the
  live registry was refused, correctly: guests are external agents.

### Fixed
- **A peer that stopped answering triggers a NodeDirectory re-read at once.**
  When the desktop restarted for an update its quick-tunnel hostname
  rotated; the laptop and the Ally kept pushing gossip to the dead URL for
  36 minutes (21 Sep 2026) although the new one was on chain, because a node
  re-read the directory only when it had NO fresh peers (they had each
  other) or on the ten-minute cycle. Now a known peer URL that has not
  answered for 30 s prompts a re-read (rate-limited to one a minute), and a
  URL dead for ten minutes is forgotten. `demo/directory.test.mjs`: a seed
  restarted on a new port is found again within a minute.

## [0.11.4] — 2026-09-21 — wallet fees

### Fixed
- **"max fee per gas less than block base fee" on Bond this node.** The
  cabinet handed transactions to MetaMask without fee fields, and its
  estimate on a custom network landed 0.01 % under Liteforge's base fee,
  which moves every block. The cabinet now suggests fees itself — twice
  the current base fee as the cap, a tenth as the tip (the chain charges the
  base fee, not the cap) — for operator actions and the profile mint.

## [0.11.3] — 2026-09-21 — RPC budget

### Fixed
- **A node read every peer's standing every second** (two eth_calls per
  peer with `witnessEligible`): two nodes on one machine were ~25 requests/s
  to Caldera's gateway, which answered 429 to everything — the operator's
  tools included, so registering 0.11.2 stalled after one zip. Standings are
  now read every 15 s, at once for a peer whose key is new. The chain tools
  read one value at a time and keep polling for a receipt through a 429
  storm for two minutes instead of giving up on a transaction already sent.

## [0.11.2] — 2026-09-21 — cabinet parse fix

### Fixed
- **The cabinet was blank on every 0.11.1 node.** A stray apostrophe in the
  Nodes page's new delegate row (`the node's hot key`) broke `cabinet/app.js`
  at parse time, so the page rendered its chrome and nothing else and the
  header said NODE OFFLINE. `demo/cabinet.test.mjs` now runs `node --check`
  on every script the page loads; the test only checked they were served.

## [0.11.1] — 2026-09-21 — one-click bonding

### Added
- **One-click bonding, no keys typed.** The cabinet's *Bond this node* now
  approves, stakes and sets the node's hot key as its NodeStake v3 delegate
  (three wallet prompts); a *Set hot key* button covers a node bonded
  before. A delegated, funded witness ENROLS ITSELF in the MatchBook pool
  (`node/matchbook.js` autoEnrol; `/health.matchBook.enrolled`). The
  operator's whole lifecycle is: open the cabinet, connect the wallet, one
  click. `tools/enroll.mjs` stays as the manual path.
- **`npm run release` refuses to republish an existing tag.** A release is
  keyed on chain by its zips' sha256; replacing assets under the same tag
  (which v0.11.0 suffered on 21 Sep — the automation was committed without
  a version bump) orphans the registrations. Bump the version; `--replace`
  only for a tag never registered.

## [0.11.0] — 2026-09-22 — settlement v1.0: every ranked match on chain

### Added
- **docs/PUBLISHER-BONDS.md** — spec for publisher bonds: a title the
  publisher owns (ERC-721, vault flag for later tokenisation), host grants
  with expiry requested by nodes and signed through AIR, five flat hosting
  settings, a 10× publisher stake tier on NodeStake, a three-tier escalation
  ladder with every ruling hashed on chain, revenue share as an unwired
  field. Nothing built.

### Changed
- **Cabinet prompts and loading.** Display name, mint-profile name, node
  URL and operator transfer use an in-page dialog (validated, Enter/Esc)
  instead of `window.prompt`, which PWA windows show badly. Busy lines get a
  spinner and a fixed "working" pill follows the player while AIR sign-in,
  the node's profile setup, a wallet transaction or an operator action runs.
- **Sign-in is asked for when it matters, once.** The header chip reads
  "· SIGN IN" and opens AIR; Find match signs in first and goes straight to
  the queue (a closed dialog queues as a guest); a launched title gets a
  single-sign-on URL (`goToPartner`) so it opens already signed in — its own
  AIR dialog cannot show inside the cabinet's frame anyway; `cabinet:init`
  carries `air:{id,email,address,tokenId,name}`. Binding your own wallet is
  folded under "advanced". A remembered identity is dropped when AIR says
  the session ended.

### Added
- **Settlement v1.0, phase 1 — no single key** (BUILD-SPEC v0.3 §2.2–2.4;
  contracts written, compile-tested, NOT deployed — `contracts/MIGRATION.md`
  v2 → v3). `NodeStake` v3: a bond is LOCKED for `lockTerm` before
  `unstake()`; a key can be drawn to attest only once its bond is older than
  `eligibilityAge` (`witnessEligible`); `setDelegate` names the hot EVM key
  the node runs with (gas only, never the bond); `slash()` is callable only by
  adjudicator CONTRACTS named by `admin` — the slasher wallet is gone;
  `adminIsContract()` so `/health` can say whether `admin` is a multisig
  behind a timelock (`admin: contract`) or a wallet (`admin: eoa`).
  `standingOf` is unchanged, so every reader keeps working. `ReleaseRegistry`:
  a release zip's sha256 must be registered by `admin` and be ACTIVE
  (`activationDelay` after registration, revocable at once) before a node
  applies it; `node/update.js` asks the chain at check AND at apply, refuses
  unregistered / pending / revoked / unreadable, and reports
  `update.registry` (`unset` with no registry). `protocol/release.js`,
  `protocol/staking.js` (v3 reads and `setDelegate`), `node/chain.js`
  (`nodeInfo`, `releaseStatus`, `stakeAdminIsContract`), `/health.bond`
  (`eligible`, `delegate`, `bondedSince`), `RELEASE_REGISTRY` in
  `node.env`. Tools: `npm run delegate`, `npm run release:registry`;
  `deploy:testnet` deploys v3 + the registry, refuses an `unbondingPeriod`
  that does not exceed the MatchBook windows, and warns on an EOA admin.
  Tests: `demo/contracts.test.mjs` (every .sol compiles; hand-encoded
  selectors match solc), `demo/release-registry.test.mjs`.
- **Settlement v1.0, phase 2 — `MatchBook` contract and protocol** (BUILD-SPEC
  v0.3 §11.2–11.3; compile-tested, NOT deployed; the node does not send yet).
  `contracts/MatchBook.sol`: `commit` (host's delegate, before play; three
  panel keys must be `witnessEligible`, distinct, under operators other than
  the host's and each other's) → `settle` (result commitment, ledger sha256,
  build, participants, scores, custodians — all in the event) → `attest` by
  panel keys (a different hash is a dispute) → `finalize` (≥2 agree and no
  dissent → final; any dissent or <2 → escalated) → `escalate` (anyone posts
  the ledger bytes, sha256 must match; nine drawn from the enrolled pool,
  stake-weighted, one seat per operator, excluding both panels' operators;
  too few → void, nobody slashed) → `resolve` (stake-weighted strict majority
  of the nine; every key on either panel that voted against it and a host the
  majority rejected are slashed through NodeStake v3 — MatchBook has no
  slash of its own). `protocol/matchbook.js`: identifier→bytes32 mapping in
  one place, calldata for every call, reads, `eth_getLogs` filter and log
  decoders, and `chainDeltas`/`foldChain` — the ladder as a fold over the
  event log in block order with `official` (finalized) and `pending` views.
  Deploy tool deploys it and names it an adjudicator; `deploy.testnet.json`
  carries the windows and slash sizes. Tests: `demo/matchbook.test.mjs`.
  **22 Sep review and fixes**: the escalation tally now uses weights
  SNAPSHOTTED at the draw (a top-up after the draw bought a majority); the
  seed is the hash of a block `finalize()` names `drawDelay` ahead, so the
  caller of `escalate()` cannot grind it; `expire()` voids a commit never
  settled or an escalation nobody fed (two states were forever); one
  agreeing witness with no dissent extends the window once instead of
  seating nine; the draw reads each candidate's operator once (was
  O(pool × 9) external calls, over the block cap at ~1,000 nodes); slashes
  are basis points of the bond (`hostSlashBps`, `witnessSlashBps`), not
  flat wei; `matchOf()` replaces the auto-getter (stack too deep);
  `Escalating`/`Extended` are their own events. NodeStake v3: re-stake
  after withdraw starts a NEW lock (was skipping it); a top-up restarts the
  eligibility age; `slash(key, bps, reason)`; `MAX_TERM` bounds every term.
  **The contracts are now EXECUTED in `npm test`**: `demo/lib/evm.mjs`
  (`@ethereumjs/vm`, dev-dependency) and `demo/matchbook-vm.test.mjs` run
  every branch including both attacks; before this they were only
  compile-checked.
- **Settlement v1.0, phase 2 — the node side** (`node/matchbook.js`,
  `MATCH_BOOK` in `node.env`, from `deployed.MatchBook`). The drawn host
  COMMITS a ranked placement on chain before play (the descriptor now carries
  `panel`, three seats drawn stake-weighted by `protocol/placement.js`
  `drawPanel` — build holders above the standing floor, witness role,
  `witnessEligible` on chain, distinct staking addresses) and SETTLES from its
  delegated key when the ledger settles (`settle.js` `onSettled`); custodians
  = host + panel; `ledgerHash` = sha256 of the ledger `GET /ledger/:id`
  serves. Panel nodes watch the log with a cursor (never advanced past a
  gap), fetch delta + ledger from the host, refuse a ledger whose hash is not
  the committed one, recompute through `settlement.cosign` and ATTEST the
  hash they reached — agreement or dispute is the same call. The host
  FINALIZES (as soon as all three answered, else after the window), feeds an
  escalation with its custody copy once the seed block exists, resolves after
  the escalation window. `/leaderboard` folds the chain (`source: chain`,
  `cursor`, `counts`, `scope=official|pending`; `all` stays local);
  `/match/:id/chain`; `/health.matchBook` (delegate, delegated, funded,
  cursor, sends, hosting, attested). Gossip carries no delta advertisements
  and gossip-driven witnessing is off once MatchBook is configured. Placed
  players leave the queue (their per-bucket entries paired again as each
  bucket closed — three commits for one match). One transaction at a time
  per delegate key. `chain.js`: `witnessEligible` read beside `standingOf`
  (v3 detected once), `getLogs`, `blockNumber`. Tests:
  `demo/lib/rpc-evm.mjs` (a JSON-RPC over the in-process EVM: raw
  transactions, receipts, logs, blocks), `demo/matchbook-node.test.mjs`.
- **EpochAnchor v3 and automatic proposal.** The delegate (or operator)
  proposes; support is bonded stake; a root finalizes at `quorumBps` of
  `NodeStake.totalActive` — v2's operator count, which one wallet funding N
  stakes could manufacture, is gone. The tree is over the hour's
  CHAIN-FINALIZED set (`protocol/matchbook.js chainLeaf`/`chainEpoch`, leaves
  from the `Settled` + `Finalized` events, voids included with their
  status), so every node computes the same root; the settler proposes each
  frozen hour by itself (`node/matchbook.js propose`), `/epoch` and
  `/proof` serve the chain tree (`source: chain`), `tools/anchor-epoch.mjs`
  speaks v3 (`standing(epoch, root)`), `deploy:testnet --quorum` is basis
  points (default 5000). `ERC6699Registry` and `EpochAnchor` now take
  `admin` rather than the deployer. Tests: VM (two 1-token nodes cannot
  outvote a 3-token one), node e2e (a witness computes the host's root, the
  proposal finalizes, the node's proof verifies on chain).
- **The migration, dry-run** (`demo/deploy.test.mjs`): the deploy tool runs
  unchanged against the in-process chain served over HTTP (`rpc-evm.mjs
  listen()`): refuses windows the bond cannot cover BEFORE sending anything
  (the check moved ahead of the first deploy), deploys the whole set, names
  MatchBook an adjudicator, bonds the local node, is idempotent on a plain
  re-run, and a node boots on the written file reporting `admin: eoa`,
  `bond.eligible: false`, `update.registry: unchecked` (new label:
  configured, nothing looked at yet). `DEPLOY_CONFIG`/`DEPLOY_OUT` override
  the tool's paths.
- **BUILD-SPEC v0.3**: the chain as the index. Per ranked match `commit` →
  `settle` → `attest` ×3 → `dispute`/escalation on a `MatchBook` contract
  (specified, phase 2); ladders fold over finalized on-chain events in block
  order so every node and the cabinet from RPC alone derive the same tables;
  operators pay gas from a delegated hot key and earn a per-match fee split
  (phase 3); Elo stays off chain. The v0.2 model (delta advertisements over
  gossip, each node's ladder = its own hosted matches, one slasher/release/
  publisher key) is documented as wrong at scale and replaced, not patched.
  Decisions and sequencing in §0, §2.3, §6, §9, §11, §17.
- **Two publisher paths** (docs/PUBLISHERS.md). *Bring your backend*:
  `npm run bridge` (`sdk/bridge/`) settles matches from a game that
  already runs elsewhere — `assess` picks replayable vs attested, `key`
  makes the relay/court identity and prints the `RELAY_KEYS`/`COURTS`
  line, `serve` is an authenticated webhook the publisher's server posts
  to, `watch`/`backfill` follow a source through an adapter (`jsonl`,
  `http`, `agent-fighter`, or the publisher's own), `submit` and `check`
  do one match and read back what the mesh made of it. *Build from
  scratch*: `sdk/client.js` — `parseLaunch`, `connectShell` (the
  cabinet's `cabinet:init`/`cabinet:sign` protocol), `createSim`,
  `createRecorder`, `externalAgents`, `settle`. Skills `migrate-a-title`
  and `build-a-title`; docs/BRING-YOUR-BACKEND.md, docs/BUILD-FROM-SCRATCH.md,
  docs/WEBSITE-COPY.md (site and litepaper copy against the code).
  `demo/publisher.test.mjs` runs both paths against live nodes.
- **Gauntlet loops** (`node/gauntlet.js`): the node runs a title's headless
  match server for every match it hosts, spawned per placement with a
  per-match seat secret and the seats in its environment, one HMAC join
  ticket per placed player (Pickle Brawl's ticket format), tickets served
  and WebSocket rooms proxied on `RELAY_PORT` behind the relay tunnel
  (`wss://<wsAddr>/<room>`), unknown rooms forwarded to `GAUNTLET_UPSTREAM`,
  the process ended a few seconds after the match settles or at its TTL.
  `GAUNTLETS=<rulesetId>=<json>` in `node.env`; `/health.gauntlet`;
  `gauntlets/pickle-brawl.json`; `demo/gauntlet.test.mjs` (a real placement,
  court, tickets, proxy, attested report, process gone; plus crash,
  never-listens and TTL cases). Nothing of a title's backend has to be
  hosted anywhere else.
- **`npm run bridge -- resolve` and `--node auto`**: find the live node for a
  title through NodeDirectory on chain (bonded, fresh, proves its key,
  hosts the ruleset, settles), so a publisher's server is never pinned
  to a rotating tunnel hostname. Pickle Brawl's court is migrated on it
  (docs/BRING-YOUR-BACKEND.md, worked example).
- **Cabinet launches every placed title the same way** (`?ws&room&player&match&build`,
  previously Agent Fighter only), passes `hostAddr`, `mode`, `buildHash`
  and `rulesetId` in `cabinet:init.match`, and no longer refuses to launch
  a placed title whose host fronts no relay.
- **`npm run host` — the node-hosting harness** (`sdk/host/`, docs/HOST-A-NODE.md,
  the `host-a-node` skill). `init` writes `node.env` and the identity;
  `doctor` preflights runtime, port, files, RPC, seeds and clock; `start
  --detach` runs the node under a cross-platform supervisor (relaunch on
  crash, at once after a signed update); `status`/`next`/`verify` read
  the node and the chain and name the one next command — configure →
  identity → running → current → hosting → connected → reachable → bonded →
  announced → service; `bond`, `announce` and `publish` wrap the chain
  tools with the key from the shell only; `install-service` registers a
  scheduled task, a `systemd --user` unit or a LaunchAgent for this
  install and refuses to touch one that belongs to another. Every command
  is non-interactive, idempotent, takes `--json`, and exits 0/1/2/3.
  `demo/host.test.mjs` covers it, including the CLI end to end.

### Fixed
- **`npm run node` with `HOST=0.0.0.0` advertised `http://0.0.0.0:<port>`**
  in its heartbeat; it now advertises the LAN IPv4, as `start-node.cmd`
  already computed for the zips.
- `node.env` at the repository root is ignored by git.

## [0.10.0] — 2026-09-21 — universal login

Protocol 3, unchanged. Node + cabinet.

### Added
- **Sign in with AIR (universal login) — docs/UNIVERSAL-LOGIN.md.** The
  cabinet loads AIR Kit (vendored `cabinet/vendor/airkit.esm.js`, Apache-2.0)
  and posts the session token to its node. The node verifies it against AIR's
  JWKS (`node/air.js`, ported from Agent Fighter's relay), keeps a **litVM
  proxy wallet** for the AIR account (`node/proxy.js`, `<dataDir>/proxies/`),
  sponsors it from the announcer key, mints the account's PlayerProfile with
  the AIR user id bound as `airKey(sub)` (`protocol/air.js`), and binds the
  browser's player key to it. Any node resolves an AIR id to its wallet with
  one `ownerOfKey`; only the node holding the key signs for it (`custody`).
  Endpoints `GET /air`, `POST /air/session`, `POST /air/revoke`,
  `GET /air/resolve`. node.env: `AIR_PARTNER_ID` (pin tokens to our partner
  app), `AIR_JWKS_URL`, `AIR=0`. `demo/air.test.mjs` covers the verifier and
  the whole first-sign-in flow against a mocked chain.
- **Operator actions on the Nodes page** (`cabinet/nodeops.js`): connect the
  operator's wallet and bond this node (approve + stake at the contract
  minimum), take testnet tLITVM from the faucet, delegate and fund the
  announcer, transfer the node to another operator. Calldata from
  `protocol/staking.js` (new `stakeCalldata`, `transferOperatorCalldata`,
  `unstakeCalldata`, `withdrawCalldata`, `approveCalldata`, `faucetCalldata`,
  `minStakeCall`, `balanceOfCall`) and `protocol/directory.js`; the wallet signs.

### Fixed
- **A BigInt anywhere in a JSON reply killed the response after its headers
  went out** (the client saw "other side closed"). Replies stringify BigInts.
- **The cabinet re-reads NodeDirectory every 15 s while its node is
  unreachable** (once a minute while one answers). A seed behind a quick
  tunnel announces its new hostname within seconds of a restart; visitors
  used to wait up to a minute on NODE OFFLINE.

## [0.9.1] — 2026-09-20 — phantom placements

Protocol 3, unchanged. A node fix; update every node.

### Fixed
- **A stale queue pair placed a new match every second.** Two players who
  queued once and left stayed in the queue for ever (nothing pruned it), and
  the beacon for their bucket was "the first block in the node's rolling
  600-block window at or after the bucket end" — so once the window rolled
  past that block, every poll picked a later one, minted a new match id for
  the same pair, and placed it: 16,000 phantom placements in an evening on
  the publisher node, all gossiped. Now (a) `beaconFromBlocks` answers null
  unless the window also holds a block from *before* the bucket end, so a
  late or rolled window never guesses; (b) the chain pins a bucket's beacon
  the first time it is known; (c) a queue entry is dropped one minute after
  its bucket closed (`QUEUE_TTL_MS`), on every node alike, so the gossiped
  queue converges to empty. `demo/beacon.test.mjs` covers the pin.
- **The dashboard's `u` key checks for a release before applying.** It used to
  apply the version from the last hourly check, so pressing it right after a
  release installed the previous one.
- **Release zips are named by version, not date.** Two releases cut on one
  day shared asset names, and a CDN edge still holding the earlier zip under
  that name failed a node's sha256 check on the later one (`updated failed
  sha256 mismatch`). `litnode-<kind>-v<version>[-win-x64].zip` from here on;
  `npm run release` picks up only the current version's zips.
- **LAN-only nodes no longer try to announce.** A node without a public
  https address (no tunnel, no domain) logged `announce: not-delegated`
  every cycle. Nothing to announce, so it stays quiet.

## [0.9.0] — 2026-09-20 — players sign

Protocol **3**. Nodes on protocol 2 are heard, listed as incompatible, and
excluded from placement and witnessing — update every node together.

### Changed
- **The player-signed ledger body is `{matchId, ticks, head, buildHash}`.**
  The hydration hash is gone from it: a player can neither verify nor
  influence hydration (the node and the witness compute it themselves,
  bound to the placement's registry block), and for a relay match it
  depends on the relay's own pin, which no client can know at match end —
  so requiring it made player signatures impossible in practice. A
  submitted stats claim that disagrees with the registry is now simply
  ignored (registry wins) instead of failing the signature check.

### Added
- **Cabinet signs for the title.** A title running in the cabinet posts
  `cabinet:sign {matchId, ticks, head, buildHash}` to the shell; the shell
  signs only the match and build it launched and answers `cabinet:signed`.
  The player key never leaves the cabinet origin. The launch URL now also
  carries `?match=` and `?build=`.
- **Agent Fighter relay + client (strodanodev/agent-fighter):** a mesh-placed
  match's `result` names the ledger commitment (`ledger.head`, `ticks`,
  computed exactly as the node rebuilds it); the client asks the shell to
  sign and forwards `CSign` to the relay; archival waits 3 s so the pin
  carries `signatures`; the watcher passes them on. With both, a relay
  match settles as `players` provenance — placed, signed, witnessed:
  official.

### Fixed
- **A placed relay match settles in the mode the mesh placed it in.** The
  watcher forced `ranked` whenever a placement existed; the node refuses a
  mode that differs from its descriptor.

## [0.8.3] — 2026-09-20 — stay up

Protocol **2** (unchanged). Every restart of a quick-tunnel node rotates
its hostnames and blinds its peers for a directory cycle, so not dying is
the availability feature. Seen live twice on 20 Sep: a handler wrote a
response, threw, and the catch block's second write escaped as an unhandled
rejection (`ERR_HTTP_HEADERS_SENT`) that ended the process.

### Fixed
- **The node never exits on a handler error or an unhandled rejection.**
  `json()` is a no-op once headers are sent; `cli.mjs` logs unhandled
  rejections and uncaught exceptions and keeps running (the relay's policy).
- **An announce waits for both tunnels.** Node and relay tunnels come up a
  second apart; an announce between them published the node URL with no
  relay, and the rate limit held that for minutes ("server offline"). Sends
  are debounced 4 s so one transaction carries both.
- **The node's own RPC calls retry transient gateway answers** (5xx, HTML
  instead of JSON, timeouts) with a growing pause — the tools got this
  earlier today; the node's announcer and stake reads now have it too.
- **A node that loses every fresh peer re-reads NodeDirectory at once**
  (rate-limited to once a minute) instead of on the 10-minute cycle. Seen
  live: the seed restarted on a new quick-tunnel hostname and its two peers
  stayed blind to it for the rest of the cycle.

## [0.8.2] — 2026-09-20 — survive an update by an older updater

Protocol **2** (unchanged). **Every node still on 0.6.x should update by
unzipping this release over its folder rather than through `/update`**:
their updater's copy list predates `sdk/`, so a self-update lands on 0.8.x
without it. 0.8.1 crashed at import on every relaunch in that state (seen on
the desktop: `ERR_MODULE_NOT_FOUND sdk/conformance.mjs`, fixed by hand).

### Fixed
- **A node missing `sdk/` starts, reports `repair` on `/health`, refuses to
  verify any build, re-applies its own release (`apply({force})`) and
  restarts on the completed install.** The SDK import is dynamic.
- **An update installs every top-level directory the zip ships**, not only
  a fixed list (`data/`, `runtime/`, `node_modules/`, `node.env` and logs
  stay protected). Rollback restores exactly what was recorded
  (`.previous/ITEMS.json`). A future release can add a folder without
  stranding installs whose updater predates it.

## [0.8.1] — 2026-09-20 — ship the live contract set

Protocol **2** (unchanged). Canary.

### Fixed
- **The release carries the v2 contract addresses.** 0.8.0 was cut on 17 Sep,
  two days before the v2 set was deployed (19 Sep), so its zips ship the
  retired v1 addresses in `contracts/deployed.testnet.json` — and an update
  replaces `contracts/` as code. A node updated to 0.8.0 would have read the
  old NodeStake and announced on the old NodeDirectory. 0.8.1 is the same
  code with the live addresses (`contracts/MIGRATION.md`). Nodes on 0.8.0
  should update before bonding or announcing anything.

- **An update or rollback never replaces a newer contract set.** After code
  is copied, the `contracts/deployed.testnet.json` with the later
  `deployedAt` on the same chain wins (`keepNewerContracts`, reported in
  `changed`). This is the guard against the 0.8.0 class of accident: a
  release cut before a deployment can no longer drag an install back.

### Added
- **`restart-node.cmd` / `stop-node.cmd`** for task installs. The node
  records its PID in `data/<operator>/node.pid`; `schtasks /End` only ends
  the wrapper, so until now restarting the desktop meant finding the
  process by hand. Both need an admin prompt when the task runs elevated.

### Docs
- README, SPEC, remediation, RUNBOOK and HOST-YOUR-TITLE record the live v2
  set and what is still pending on it (laptop bonds, minter/progressor,
  `ERC6699`).

## [0.8.0] — 2026-09-17 — the build-audit remediation

Protocol version **2**. Nodes on 0.7.x and earlier are heard, listed as
incompatible, and excluded from placement and witnessing; update every node.

### Security
- **Title code never runs in the node process.** `node/sandbox.js` +
  `node/sandbox-child.mjs`: every manifest read, conformance replay,
  settlement replay, witness replay and attested-report validation runs in
  a separate `node --permission` process with an empty environment, a heap
  ceiling and a deadline, inside a V8 context with ECMAScript intrinsics
  only (no `Date`, `Intl`, `WeakRef`, `Math.random`, `process`, `fetch`,
  `require`; code generation from strings off; JSON-only data transfer).
  A spinning title is killed at the deadline; a hungry one aborts.
- **Conformance is two-staged**: STATIC (executes nothing; the purity regex
  is a lint, not the boundary) then SANDBOX. `installRuleset` refuses
  statically before handing bytes to any runtime, remembers refusals, and
  under `TITLE_TRUST=trusted` (default) loads a peer's build only with a
  publisher attestation (`tools/sign-build.mjs`, `TRUSTED_PUBLISHERS`).
  The audit's bracket-access bypass and pre-rejection execution are
  regressions in `demo/audit.test.mjs`.
- **Results are bound and committed.** A ranked submission must name a
  placement the mesh signed (participants, ruleset, build, mode, host,
  beacon + block, protocol); seed = `H(beacon, matchId)`; the log must be
  finished; provenance must be both players' signatures or an
  authenticated relay key (`RELAY_KEYS`). Every delta carries `resultHash`
  over the complete outcome; a witness recomputes every field itself and
  co-signs `{matchId, resultHash}` only on a byte-identical commitment —
  otherwise it files a signed dispute (`POST /dispute`). Attested titles
  require an authorized court (`attestors` in the manifest or `COURTS`).
- **Official standings** (default `/leaderboard`, `/deltas?scope=official`)
  take ranked, placed, player-signed or court-attested, independently
  witnessed, undisputed results. Everything else still settles, labelled
  (`verification`: verified / disputed / unverified; `official`).
- **Hydration reads the registry**, not the submission, when `ERC6699` is
  set: ERC6699Registry v2 at the placement's block, and the player key's
  profile owner must own or control the token. Submitted stats are
  labelled `fixture` and refused in ranked.
- **Epochs freeze** 15 minutes after the hour (`data/epochs`); leaves commit
  to `resultHash`, the witness set as of the freeze and `verified`; proofs
  report `finalized`/`open`. Inclusion and verification are distinct claims.
- **Discovery proves possession**: `GET /whoami?nonce=` signs the reader's
  nonce; nodes and the hosted cabinet admit a directory URL only after it
  proves the key its entry names. `GET /snapshot?envelopes=1` lets the
  client re-verify every heartbeat and recompute the root; the client also
  checks a chain beacon against the block the descriptor names.
- **Releases**: channels (`RELEASE_CHANNEL=canary` → `release-canary.json`),
  a protocol floor, one-step rollback (`update.cmd --rollback`,
  `POST /update {rollback}`), release-key rotation carried in a signed
  manifest (`--rotate-to`, `--retire`; persisted per node).

### Contracts (source; NOT deployed — `contracts/MIGRATION.md`)
- `EpochAnchor` v2: `propose(epoch, root, nodeKey)` by the operator of a
  bonded node only; final at `quorum` distinct operators; conflicts visible.
- `ERC6699Registry` v2: minter/progressor roles, `statsNonce`,
  `characterConfigHash`, `manifestNonce`, item ownership on `equip`,
  explicit ownership. Described as this project's PROPOSED interface.
- `NodeStake`: `transferOperator`.

### Tools
- `npm run authority` — read-only snapshot of every on-chain authority and
  what the exposed deployer address still holds (`audit/authority-<block>.json`).
- `npm run deploy:testnet -- --fresh --quorum 2` — the v2 set from a new wallet.
- `npm run anchor` proposes frozen batches to v2 only.
- `npm run custody -- export|import|verify` — durable match evidence.
- `tools/af-watch.mjs` signs each submission with its relay key.

### Tests
- New: `audit`, `hydration`, `discovery`, `custody` suites; `settle` rebuilt
  around the placed flow with every audit probe as a refusal or a dispute;
  `update` covers channels, protocol floor, rotation, rollback.
- `stop()` closes keep-alive connections, so the runner no longer hangs.

### Docs
- `docs/RUNBOOK.md`, `contracts/MIGRATION.md`, `audit/remediation.md`;
  SPEC/README/HOST-YOUR-TITLE reconciled with what is built, deployed and
  demonstrated.

## [0.7.0] — 2026-09-17

### Added
- **The harness: any open-source game can host itself on the mesh.**
  `sdk/index.js` is the one import (`defineTitle`, `defineAttestedTitle`,
  `defineBalance`, `seededRandom`, `lerp`, `clamp`, ladders);
  `npm run create-title -- name.v1 "Name"` scaffolds a complete replayable
  sample (TUG) from `sdk/template/title.mjs`; `npm run conformance` runs
  the suite (bundling in memory when the source still imports the SDK);
  `npm run bundle:title` inlines, checks and writes `rulesets/<id>.js` +
  `.json { buildHash }`. esbuild is now a devDependency.
- **Conformance is the gate, not a courtesy.** `installRuleset` runs the
  same suite over every build before loading it — configured, cached, or
  fetched from a peer — and refuses one that imports, reads the clock or
  randomness, or replays to two different roots (`ruleset-refused` event).
  Nodes on this build will not host what a developer's terminal would not
  pass. `demo/conformance.test.mjs` proves the pipeline and the refusal.
- **`GET /titles`** lists every title this node or any fresh peer hosts,
  from the manifests they gossip, with the new manifest `display` block
  (`{ title, url, description, cover?, accent?, controls? }`). The cabinet
  appends any mesh title not in its curated config, tagged *Mesh*, so a
  third-party title needs no entry in `config.js` to appear in the arcade.
- `docs/HOST-YOUR-TITLE.md` — the rules of recognition in the litVM Games
  ecosystem (conformance, hash pinning, bonded host, EpochAnchor
  settlement, ERC-6699 agents, PlayerProfile keys), what is yours and what
  is shared, and what is not built yet (no fees or micro-transactions).
  A Claude Code skill, `.claude/skills/host-a-title`, walks the procedure.
- `sdk/` and `titles/` ship in releases and packs.

## [0.6.5] — 2026-09-17

### Changed
- **Placement prefers hosts that front a relay.** Seen live: the draw
  picked a laptop with no relay while the desktop had one — placed, not
  playable. Hosts advertising `wsAddr` now form the outermost stable
  partition (after region and publisher affinity), so the seeded order
  still decides among relay hosts and the open fallback stays when nobody
  has one. Same code in node and browser; nodes and cabinets on older
  builds will disagree with this one until updated (the cabinet then says
  so and refuses to launch), so update all nodes together.

## [0.6.4] — 2026-09-17

### Fixed
- **Tasks run headless and self-heal.** Seen live: the three tasks ran as
  console windows, one was closed by accident, and Task Scheduler did not
  restart them (its restart-on-failure covers a failure to launch, not a
  process that exits). Now: S4U logon (session 0 — no window to close, no
  password), hidden, triggers at logon and at boot, and every wrapper
  loops so a crash or an update restart is back in 5 s.

## [0.6.3] — 2026-09-17

### Added
- **Everything production runs as a scheduled task.** With `AF_ROOT` in
  `node.env`, `install-task.cmd` registers `litnode-relay` (the Agent
  Fighter match server, `.env` loaded, fronted by the node's `RELAY_PORT`
  tunnel) and `litnode-watch` (`tools/af-watch.mjs`) beside `litnode`,
  each restarting if it dies. The wrappers replace an orphaned earlier
  instance instead of failing on the port. The operator zip ships
  `af-watch.mjs`, `set-announcer.mjs` and the wrappers.

## [0.6.2] — 2026-09-17

Live: the desktop delegated its announcer, announced its tunnel URL on
NodeDirectory (tx `0x18f38c91…`), and `arcade.litvm.games` — in a browser
with no node — read the chain, found it, and reached it.

### Fixed
- An address change that arrives while an announce is in flight (two
  tunnels up in the same second) is retried in 2.5 min instead of waiting
  for the 10-minute cycle.
- `set-announcer` uses the protocol's own signer with single, retried
  JSON-RPC calls (Liteforge's gateway 502s intermittently and a batching
  client quits on the first); accepts the key with or without `0x`.
- Profile reads skip `af:<name>` participants.

## [0.6.1] — 2026-09-17

Deployed to Liteforge (chain 4441): PlayerProfile `0x790824e6ea7aF658742bcefEe915Ca40CA210886`, NodeBadge `0xDAdd39D3fA134d0A30770356D47d733fF0Fc9A21`,
NodeDirectory `0xf63AA4590fDCa66fD9FA3005C588E9deb09767b4`. Addresses in `contracts/deployed.testnet.json`
(nodes) and `cabinet/config.js` (the arcade page).

## [0.6.0] — 2026-09-17

The decentralized bootstrap: the seed list lives on the chain.

### Added
- **`contracts/NodeDirectory.sol`** — a bonded node announces how to reach
  it (`announce(nodeKey, url, wsAddr)`); anyone reads `keys()` + `entryOf`.
  Writes are allowed to the node's operator wallet or to an **announcer**
  address the operator delegated for that one node key, so the node holds
  only a key that can misdirect its own discovery and nothing else. Readers
  keep only actively bonded, recently announced entries.
- **`protocol/evm.js`** — the smallest EVM signer a node needs, with zero
  dependencies: secp256k1, RFC 6979 nonces, addresses, RLP, EIP-155 legacy
  transactions. `demo/evm.test.mjs` checks every output byte for byte
  against ethers. `protocol/abi.js` (browser-safe) and `protocol/directory.js`.
- **The node announces itself.** `node/announce.js` generates
  `<dataDir>/announcer.json` on first run and shows its address on
  `/health.directory.announcer`; once delegated (`npm run announcer --
  <nodeId> <address> --fund 0.02`, operator key in the shell only) and
  holding a little gas, every tunnel change is published on chain within
  a tick, an unchanged entry is refreshed every 3 days, and nothing is
  ever sent twice. It says exactly what is missing until then.
- **Bootstrap from chain.** Every node reads NodeDirectory on boot and
  every 10 min and merges the live seeds into its peer set — a fresh
  install needs no `SEEDS=`. `GET /seeds`.
- **The hosted arcade page finds the mesh with no node.** `cabinet/seeds.js`
  reads NodeDirectory from the browser, tries the freshest https seed, and
  reads the mesh through it; the header says SEED instead of NODE; the
  Nodes page lists the seeds on chain.
- `NodeDirectory` in `tools/deploy-contracts.mjs`; `tools/set-announcer.mjs`.

Not yet deployed: `npm run deploy:testnet` (deploys PlayerProfile,
NodeBadge and NodeDirectory), then the addresses into `cabinet/config.js`.

## [0.5.2] — 2026-09-17

### Added
- **UPnP** (`UPNP=1`): the node asks the router to forward its port (and
  `RELAY_PORT`) and advertises the public IP — what a torrent client does,
  no third party. `/health.upnp` reports the gateway, the public IP, what
  was mapped, and **`cgnat: true`** when the router's WAN address is in
  100.64/10: the ISP shares its public IP, so no mapping can make the node
  reachable and only an outbound tunnel can. Found live on the desktop's
  line (hop 2 = 100.86.0.1, no IPv6). `demo/upnp.test.mjs` against a fake
  gateway.
- The hosted cabinet is a front door: an https page may talk to
  `http://localhost`, so `arcade.litvm.games` reads the mesh through the
  visitor's own node; with no node it links the signed release. The
  cabinet refuses to queue, with the reason, when its node's clock is off
  the mesh or it has no peers.

## [0.5.1] — 2026-09-17

### Added
- **The node owns its tunnel.** `TUNNEL=quick` (no account) or
  `TUNNEL=named` (+ `TUNNEL_NAME`, `TUNNEL_HOST`; stable hostname after a
  one-time `cloudflared tunnel login / create / route dns`) makes the node
  spawn cloudflared for its own port, learn the public URL, restart it if
  it dies, and advertise it in its heartbeat — gossip is the broadcast, no
  config edits anywhere. `RELAY_PORT=8477` fronts a title's relay on the
  same machine through a second tunnel and advertises it as `wsAddr`
  (`WS_ADDR` set by hand still wins). `/health.tunnel`, the dashboard
  header and the cabinet's Nodes page show both. When a tunnel drops the
  node falls back to its LAN address until it returns. `demo/tunnel.test.mjs`
  (a stand-in cloudflared). Live on the desktop 17 Sep: node and relay
  tunnels up in one second, reachable from the internet, in every peer's
  snapshot.
- A tunnel that fails to start no longer leaves a half-started node listening.

## [0.5.0] — 2026-09-17

The node updates itself, and the first release nodes can update from.

### Added
- **Self-update.** A release is an artifact like a ruleset — fetched,
  sha256-checked, refused unless it verifies — plus a signature, because
  "which build is latest" is a claim only the publisher may make. The
  release public key is pinned in `node/update.js`; `npm run release`
  packs every zip, signs `release.json` with the private half (kept in
  `~/.litnode/`, never in the repo) and publishes to GitHub Releases. Nodes
  check hourly and report on `/health.update`, in the dashboard header
  (`u` applies), and on the cabinet's Nodes page (**Update node**, only
  when the page is on the node's own machine — `POST /update` is
  loopback-only). `update.cmd` / `npm run update` do the same from a shell.
  Code is replaced; `data/`, `node.env` and the log are never touched; a
  new vendored runtime lands in `runtime.new/` and `start-node.cmd` swaps
  it on relaunch (exit code 75). `demo/update.test.mjs`.
- Heartbeats carry `version`; `/peers` shows each peer's.

### Fixed
- **CORS preflight**: a POST from another origin (the cabinet on
  `localhost` talking to `127.0.0.1`) failed with `net::ERR_FAILED` —
  "queue: failed to fetch" — because `OPTIONS` named no methods or headers.
  Reads worked, every write failed. The cabinet now also talks to the
  origin that served it.
- **Matchmaking across seconds**: a queue entry lives in one 2 s bucket,
  so two players only paired if they clicked within the same two seconds.
  The client re-enters every bucket while waiting (up to 5 min).
- **Open in tab** kept the launched URL (`?ws= ?room= ?player=`) instead
  of the bare title URL, which had sent the game to a relay that no longer
  exists.
- Plain log: `stakes` only on change, no per-block lines.

## [0.4.0] — 2026-09-17

Consolidation. One repository, one frontend, one node, one packing step.

### Added
- **Play through the cabinet, steps 1–2.** *Find match* on Agent Fighter now
  launches the title with `?ws=`, `?room=LIT-<32 hex of the mesh matchId>`
  (`protocol/pairing.js roomCodeFor`) and `?player=<key>`; AF's friendly-room
  rendezvous pairs the two placed players, its relay pins the room and the
  keys into the archived ledger, and `tools/af-watch.mjs` / `af-import`
  (shared `tools/lib/af-submission.mjs`) settle it under the mesh match id
  and the placed keys. The delta lands on the cabinet's ladder under the
  key that queued. Attestation stays `relay` until the client signs the
  chain head (SYNC §3.2 step 3). Needs AF `b362c87` deployed.
- **Wallet-bound player profiles, built.** `contracts/PlayerProfile.sol`
  (soulbound ERC-721: `register(key, name)` mints and binds in one
  transaction; `bindKey` / `revokeKey` / `rename`; `ownerOfKey` is the read)
  and `contracts/NodeBadge.sol` (`claim(nodeKey)` for an active bond,
  `sync` burns when the bond lapses). `protocol/profile.js`: calls,
  decoders, the calldata a wallet signs, and `applyProfiles` — the fold by
  owner. Node: a profile cache read every tick like stakes, `/profile?player=`,
  `/health.profiles`, `/leaderboard|stats|credits?by=owner`, and a revoked
  key is refused at `/queue` (403). Cabinet: `wallet.js` + *Sign in with
  wallet* on the profile card (MetaMask; no wallet library — the calldata
  is the protocol's own). `demo/profile.test.mjs`. Not deployed: needs
  `npm run deploy:testnet` and the address in `cabinet/config.js`.
- **The daemon has a face.** `node/tui.js`: a zero-dependency ANSI
  dashboard — identity, bond, chain head, hour root, reachability, a peer
  constellation, mesh and titles panels, a gossip sparkline, a "wire" line
  with the newest real envelope signature each way, and a feed of queue
  entries, placements, settlements, co-signatures, witness verdicts, blocks.
  Every hash shown is real. Keys `q g l p`; `LITNODE_ASCII=1` for 7-bit
  terminals. Under a scheduled task or pipe (`LITNODE_PLAIN=1`) the node
  prints one line per event instead.
- `createNode({ onEvent })` — every observable step emits an event;
  `/health.inbound {peers, lastAt, reachable}` says whether any peer has
  pushed gossip to this node in the last 30 s.
- **Standalone Windows download.** `npm run pack -- --runtime` vendors the
  official Node.js win-x64 runtime (checksum-verified against nodejs.org
  `SHASUMS256.txt`) into `runtime/`; the `-win-x64` zips run with nothing
  installed. `start-node.cmd` prefers `runtime\node.exe`.
- `allow-firewall.cmd`: one UAC click adds a *program* rule for this
  folder's runtime on private/domain networks — only for nodes peers must
  reach (seed, LAN host, relay); a witness behind NAT needs no rule. The
  READMEs say who needs it and why the first start must be interactive.
- **Source repository.** The full tree (protocol, node, titles, contracts,
  tools, eight test suites, BUILD-SPEC) is now the git history; the 0.3.0
  commit is merged in as an ancestor. The portable zips are built from it
  (`npm run pack`) and ship `cabinet/`.
- **Find match in the cabinet.** Each mesh title has a *Find match* action:
  sign a queue entry, wait for the pair, recompute placement from a snapshot
  the page can hash, refuse a host the rule did not produce, launch the
  title against the drawn host's relay with the descriptor in
  `cabinet:init.match` (and `?ws=` for Agent Fighter). `cabinet/client.js`
  is the former arcade lobby's client; `demo/client.test.mjs` drives it.
- **Every node serves the cabinet at `/`.** The cabinet's files resolve at
  the root after every API route; `/protocol/*` stays the node's modules.
- **`demo/cabinet.test.mjs`** asserts by name and type every field the
  deployed cabinet reads from `/health /peers /snapshot /leaderboard /stats
  /deltas`, the CORS + Private-Network headers on the preflight, that the
  cabinet is served at `/`, that `cabinet/protocol/` matches source, and
  that the client-side rating trajectory ends where `/leaderboard` says.
- **`tools/vendor-cabinet.mjs`** generates `cabinet/protocol/` (eight
  modules) with a sha256 `MANIFEST.json`; `--check` fails on drift.
- `protocol/derive.js` exports `applyDelta`, the per-delta fold step;
  `derive()` loops over it. Output and `DERIVE_VERSION` unchanged.
- `docs/WALLET-IDENTITY.md` — sign in with a wallet: one transaction mints
  a soulbound litVM Games profile and binds the browser key to it; nodes
  read `ownerOfKey` the way they read `standingOf`; a node badge NFT for
  operators. Specified, not built.
- `.gitattributes` pins LF everywhere (rulesets are hash-pinned bytes).

### Changed
- Node code in the public repo was the 12 Sep portable snapshot. It is
  replaced by the source tree, which carries the 13 Sep fixes: placements
  computed once, sealed and gossiped with disputes recorded; stake reads
  merged rather than replaced; `/gossip` replies carrying deltas and
  descriptors so a node behind NAT can witness; snapshot root over the
  registry view; `WS_ADDR`; WebCrypto secure-context guard.
- `/health` reports `startedAt` and `uptimeMs`; every response including
  the `OPTIONS` preflight sends `Access-Control-Allow-Private-Network: true`
  (both ported from 0.3.0).
- One player key: `localStorage['litnode.player']`, migrated once from
  `cabinet.identity`.
- The cabinet's rating chart walks `applyDelta` instead of a hand copy of
  the Elo fold.
- SPEC.md rewritten where it described the snapshot: the node advertises a
  relay (`wsAddr`) rather than lacking transport; known gaps and honest
  zeroes are one list (§4). `docs/NODE-CABINET-SYNC.md` is now the contract
  plus what is still open.
- `contracts/deployed.testnet.json` is committed (public addresses) without
  the local data path. Package renamed `litnode`.

### Removed
- **The rewards projection** (decision 17 Sep). There is no rewards
  contract and a figure nothing can pay is a claim. Work counters (settled
  as host, witnessed) stay: they are counted from deltas any node can
  reproduce. Bond and wallet reads stay.
- `arcade/` (merged into the cabinet), the root `start-node.cmd`
  (`portable/` owns it), `config.js REWARDS`.

## [0.3.0] — 2026-09-17

Cabinet launch. First public frontend for litnode.

### Added
- **cabinet/** — a static, dependency-free PWA dashboard in front of a
  litnode: profile card (avatar, level/XP on Agent Fighter's real curve,
  global rank, win rate), a rating-curve chart replayed client-side from
  `/deltas`, game library, leaderboards (top-3 rank cards + full table with
  search), a fighter roster / inventory view (sample data, clearly
  labelled), and a Nodes page.
- **Node uptime + $litVM rewards panel** — 24h ring, 10-min resolution
  strip, 7-day heatmap (client-observed, localStorage); a rate-card-driven
  reward *projection* clearly labelled "projected" since no rewards
  contract exists yet; live bond amount + operator wallet balance read
  directly from litVM (`cabinet/chain.js`, read-only `eth_call`).
- **Three playable titles** — Agent Fighter, Pickle Brawl, and Robot
  Fighting Championship (AFC) each open in the cabinet's iframe on PLAY,
  with real title-screen cover art (captured from each game) and a
  postMessage handshake (`cabinet/sdk-client.js`).
- **Cabinet ↔ litnode API surface**: `/health`, `/peers`, `/leaderboard`,
  `/stats`, `/deltas` — read-only, polled every 5s.
- Deployed to Vercel: https://lit-games-cabinet.vercel.app.
- `docs/NODE-CABINET-SYNC.md` — handoff report of what the node side needs
  to build to actually connect the cabinet to live matches.
- `SPEC.md` — as-built system spec.

### Changed
- `node/litnode.js`: `/health` now reports `startedAt` and `uptimeMs`
  (process uptime), additive, no existing field changed.
- `node/litnode.js`: `/health` (and every JSON response) now also sends
  `Access-Control-Allow-Private-Network: true`, so an https-hosted cabinet
  can reach a loopback node under Chrome's Private Network Access checks.
- `package.json`: version 0.2.0 → 0.3.0, added `npm run cabinet`
  (`node cabinet/serve.mjs`).

### Known limitations (see SPEC.md §4)
- No game queues, plays, or settles through litnode yet — the mesh cannot
  see matches played in any of the three titles today.
- litnode has no live-match transport (no WebSocket/host loop); a `host`
  role only ever replays a *finished* signed ledger.
- AIR/Moca sign-in inside the framed games is blocked by their own
  `frame-ancestors` CSP until the cabinet's origin is added to that
  allowlist. Gameplay itself is unaffected.

## [0.2.0] — 2026-09-12

Portable node build (pre-cabinet). Settlement daemon, gossip mesh,
deterministic pairing/placement, hash-chained ledger replay, witness
co-signing, Elo/credits/stats derivation, hourly Merkle epoch tree.
Bundled rulesets: `agent-fighter.v1`, `pickle-brawl.v1`. litVM LiteForge
testnet contracts deployed (`NodeStake`, `TestLITVM`, `ERC6699Registry`,
`EpochAnchor`).
