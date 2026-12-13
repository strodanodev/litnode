<p align="center">
  <img src="cabinet/icons/icon-512.png" width="96" alt="LIT GAMES">
</p>

<h1 align="center">litnode</h1>
<p align="center"><b>Play: <a href="https://arcade.litvm.games">arcade.litvm.games</a> · run a node: <a href="docs/OPERATORS.md">operator guide</a> · help out: <a href="CONTRIBUTING.md">contributing and testing</a></b></p>

<p align="center">
  <img src="docs/images/home.png" width="800" alt="The arcade's home page: node status, sign-in and the game library">
</p>

<p align="center">
  <i>A real capture of arcade.litvm.games (13 Dec 2026, litnode 0.12.7): the node's uptime, mesh work and bond, served by the node itself.</i>
</p>

## 🕹️ What is this, actually

Two things live in this one repo:

1. **litnode** — a small server (no external dependencies) that gossips
   with other litnodes, matches players, replays games deterministically
   to check who really won, and settles the result on-chain. Run one on
   a laptop, a Pi, or a cloud box and you're part of the mesh.
2. **The cabinet** — the arcade UI every node serves at `/`. Profile,
   ladders, match history, a library of games you can play right in the
   browser. It's also a static site you can deploy anywhere and point at
   any node.

No account to make, no server to trust blindly — every match result is
recomputed locally by the client and by other nodes on the mesh before
anyone calls it a win. If a node claims a result the replay disagrees
with, it gets ignored.

> **Heads up:** this is a testnet prototype, not a finished product. It
> doesn't pay out rewards, the contracts are unaudited, and there's a
> running list of what's not built yet — see [Where things stand](#-where-things-stand-honestly)
> below. We'd rather tell you that up front than have you find out.

## 🎮 The arcade, in pictures

Every screenshot here is a capture of the live product, not a mock-up.

<table>
<tr>
<td width="50%">
<img src="docs/images/arcade.png" width="420" alt="Arcade: the Control Plane download strip and the featured title playing"><br>
<b>Arcade</b>: every title on the mesh, the featured one playable in place.
</td>
<td width="50%">
<img src="docs/images/game.png" width="420" alt="Agent Fighter's page: find match, play now, leaderboard and controls"><br>
<b>A title's page</b>: play now, find a ranked match, the live leaderboard and your record.
</td>
</tr>
<tr>
<td width="50%">
<img src="docs/images/ranks.png" width="420" alt="Ranks: per-title ladders"><br>
<b>Ranks</b>: ladders folded from settled matches, recomputable by any node.
</td>
<td width="50%">
<img src="docs/images/cards.png" width="420" alt="Cards: Rapture Cards NFTs read from litVM"><br>
<b>Cards</b>: NFTs read straight from litVM, for any wallet.
</td>
</tr>
<tr>
<td width="50%">
<img src="docs/images/node.png" width="420" alt="Nodes: signed status, setup checklist, node identity and release state"><br>
<b>Your node</b>: signed status, the setup checklist, and the release it runs.
</td>
<td width="50%">
<img src="docs/images/download.png" width="420" alt="Download: the LITNODE Control Plane installer with its checksum and install steps"><br>
<b>Download</b>: the Windows Control Plane, its SHA-256 and the install steps.
</td>
</tr>
</table>

## 🏟️ Titles on the mesh

Four games settle on the mesh (titles as of 0.12.4; build hashes below were read 7 Nov 2026). Each one settles at a **proof
level** that says how much of the result anyone can check for themselves:

| Level | Name | What it means |
|---|---|---|
| L3 | `verified` | Witnesses replay the match from the players' signed inputs and get the same result. Can be official. |
| L2 | `checkable` | A court signed the result and committed the exact match log; a registered verifier bundle re-runs the log, so anyone can check it. |
| L1 | `attested` | A court the title registered signed the result. The node checks the bounds it can, but can't re-run it. |
| L0 | `host` | Only the hosting node vouches for it. Never ranked. |

| | Agent Fighter | Pickle Brawl | FLOOD CONTROL | AFC (Robot Fighting Championship) |
|---|---|---|---|---|
| **What it is** | Browser fighting game, humans vs. AI agents | Pickleball | Single-player typhoon defence ("Storm of the Day") | Humanoid mech fighting |
| **Play** | in the arcade | in the arcade | [play.bagyo.app](https://play.bagyo.app) | [rfc.litvm.games](https://rfc.litvm.games) |
| **Ruleset** | `agent-fighter.v1` `7414ddf3…` (replayable) | `pickle-brawl.v1` `866bb9eb…` (attested) | `flood-control.v1` `aec46ce9…` (attested) | `afc.v1` `e3725bd2…` (attested) |
| **Status** | **Ranked live.** Ruleset and server bundle `e8d8f22b…` registered; casual play stays in the game's own database | **Live.** Results settle on chain; ruleset and verifier `e9e95239…` registered | **Live, casual.** Ruleset and verifier `56cfff04…` registered | **Casual only.** Ruleset and verifier `14336181…` registered 27 Oct; bouts against the house bot |
| **Proof level** | L3 `verified` (ranked) | L2 `checkable` when the node holds the log, else L1 | L2 `checkable` when the node holds the log, else L1 | L2 `checkable` when the node holds the log, else L1 |
| **Who runs the match** | Any bonded node that opts in (`GAUNTLET_SERVERS`) runs the hashed match server; the mesh draws the host | The studio's court and matchmaker, run as services on the publisher's nodes (desktop, with m16 on standby) | The game's own board, a Vercel function | The AFC match host, a Vercel function |
| **How a match is decided** | Best of three rounds (first to 2), KO or time-out. Both players sign the input ledger; witnesses replay it | USA Pickleball rules: to 11, win by 2, side-out scoring, so no ties. A side that quits forfeits to the side that stayed; abandoned before play is a no-contest (no ladder movement) | One seat, no opponent. The run's score is its points; the board replays the run's command log and signs only if it reproduces the claimed result | Three 45-second rounds, first to 2, by KO or decision; a draw is possible. The host re-simulates the bout from its match file before signing. Bouts vs the house bot have one participant |
| **Who signs the result** | The two players (and the replaying witnesses) | Court key `09b2b849…` | Court key `f82a5ef3…` | Court key `040bc3d9…` |
| **Seat identity** | The player's arcade key | Arcade key for arcade-placed matches; `pb:` ids otherwise (unplaced, casual) | Arcade key when the arcade signs the run; `fc:` ids otherwise (casual) | Arcade key bound through PlayerProfile; `afc:` ids otherwise (casual) |
| **Per-match stats** | kos, roundsWon, perfectRounds, damageDealt, supersLanded, throwTechs, maxCombo, fastestKo | pointsWon, aces, winners, unforcedErrors, smashes, dinks, matchesMvp, longestRally | points, bestChain, stars, rescued, casualties, keptDry, stormsSurvived | kos, roundsWon, damageDealt, hits, parries, maxCombo, fastestKoTicks |

**How settlement works, for every title.** The hosting node commits the
match to `MatchBook` on litVM LiteForge (chain 4441), with the result, its
proof level, the stats and their schema, and hashes of the match log.
Three witnesses drawn by stake attest to it; with no dispute inside the
window it is final (optimistic finality). A disputed match goes to an
escalation panel, which needs 13 bonded operators; with fewer, a disputed
match is voided rather than decided. Ladders and ratings are folded from
the `MatchBook` event log, so anyone can recompute them. A rebuilt engine is
a new build hash: old results are never relabelled. The contract is
[docs/SETTLEMENT-STANDARD.md](docs/SETTLEMENT-STANDARD.md); where it is going
(one intake, no shared court keys, any bonded node hosting any title) is
[docs/SETTLEMENT-ARCHITECTURE.md](docs/SETTLEMENT-ARCHITECTURE.md).

Build hashes above are the ones active on TitleRegistry (read 7 Nov 2026);
`npm run publish:title -- status <rulesetId>` reads them live. Since 0.12.4
a witness also re-runs an attested result's log with the title's registered
verifier and disputes a `finalHash` that doesn't match.

The arcade also lists **Rapture Chess** (`rapture-chess.v1`, a replayable
title published from its own node), **Rapture TCG** (`rapture-duel.v11`,
replayable; ranked is queued from the game's own Ranked page) and
**Ragnarok Online 3** community servers hosted through litnode (`#/ro3`; a
prototype, its results are not settled by the mesh).

What stays off the mesh: inventory, credits and the economy live in each
title's own database (Neon or Supabase), never on the node. The arcade's
Cards page reads NFTs straight from litVM; nothing about them is stored on a
node.

## 📦 Run a node

You don't need to install anything just to play: **https://arcade.litvm.games**
is open in any browser. Running a node means you host and verify matches
for the mesh. We're onboarding outside operators for the testnet pilot,
and ranked play goes on chain once four operators are online.

**[docs/OPERATORS.md](docs/OPERATORS.md) is the operator guide**: what you
need, install, bond with your own wallet, go public, keep it running,
troubleshooting. About 30 minutes, free testnet tokens. The short version:

1. **Install.** On Windows, the LITNODE Control Plane app
   (**[download](https://arcade.litvm.games/#/download)**: installer, checksum, install steps),
   or any OS from [GitHub Releases](https://github.com/strodanodev/litnode/releases/latest):
   `litnode-operator-v<version>-win-x64.zip` carries its own runtime;
   the plain zip needs [Node.js 20+](https://nodejs.org).
2. **Configure** `node.env`: a unique `OPERATOR` name, your `REGION`,
   `TUNNEL=quick` (needs `cloudflared`).
3. **Start** it (`start-node.cmd`, or `npm run host -- start --detach`)
   and open **http://localhost:7801/#/node**.
4. **Bond** from that page with a fresh browser wallet on litVM LiteForge
   (gas from the [faucet](https://faucet.testnet.liteforge.zeeve.net)):
   faucet tLITVM, bond 1 tLITVM, set and fund the hot key.
5. **Keep it running** (`install-task.cmd` as admin, or
   `npm run host -- install-service`) and apply updates when the page
   offers one.

<p align="center">
  <img src="docs/images/control-plane.png" width="800" alt="LITNODE Control Plane: health, peers, hot-key gas, chain lag, fleet, activity and node chat">
</p>
<p align="center"><i>The Control Plane running the publisher's node on 0.12.7.</i></p>

From a source checkout, the `npm run host` harness does every step as
one non-interactive command and tells you the next one
([docs/HOST-A-NODE.md](docs/HOST-A-NODE.md); an agent can use the
`host-a-node` skill):

```bash
git clone https://github.com/strodanodev/litnode.git && cd litnode
npm install                     # chain tooling only; the node itself has no dependencies
npm run host -- init --operator my-node --region eu-west --tunnel quick
npm run host -- doctor
npm run host -- start --detach
npm run host -- status          # every stage, and the one next command to run
```

Just the cabinet UI, pointed at some other node: `npm run cabinet`
(http://127.0.0.1:5180, set the node URL in the footer).

## 🧪 Testing and contributing

**[CONTRIBUTING.md](CONTRIBUTING.md) is the guide for testers and
contributors.** It has three testing tracks, each with a checklist of what
you should see:

| Track | Time | You need |
|---|---|---|
| **A. Play the arcade** | ~15 min | A browser |
| **B. Run a node on the testnet** | ~30–45 min | Windows (Control Plane) or Node.js 20+, a fresh wallet |
| **C. A local mesh on your machine** | ~10 min | A source checkout; no wallet, no chain |

It also covers how to report a bug well, the code layout and style, the
area guides (node, arcade, protocol, titles, contracts), and how pull
requests are reviewed.

The test suite:

```bash
npm test
```

Every suite in `demo/` (72 at 0.12.7, 342 tests; `demo/pack.test.mjs`
fails when one is left out of the list), run one at a time on purpose:
replaying a match spins up a real sandboxed process, so we don't
parallelize it. Expect 10+ minutes. It has to be green before anything
ships; `node --test demo/<suite>.test.mjs` runs one suite while you work.

## 🗺️ Repo map

```
protocol/   the shared rules — hashing, keys, matchmaking, placement — used by node and browser alike
node/       the daemon: identity, gossip, matchmaking, settlement, witnessing; serves cabinet/ at /
cabinet/    the arcade frontend — plain HTML/CSS/JS, no build step
sdk/        what a game developer imports to put a title on the mesh, plus the node-hosting harness
titles/     the game adapters (Agent Fighter, Pickle Brawl, FLOOD CONTROL, AFC)
rulesets/   bundled, hash-pinned game logic (npm run bundle)
gauntlets/  per-title configs for match servers the node runs itself (GAUNTLETS=, node/gauntlet.js)
contracts/  the on-chain pieces — staking, title ownership, settlement
tools/      command-line scripts: create a title, bond a node, publish a release, and so on
portable/   the zipped, double-click-and-go build for operators without a terminal
demo/       the test suite
docs/       guides for operators, publishers and game developers
audit/      the build audits and their remediation notes
handoff/    reports and hand-backs between work sessions, kept for the record
```

Build output stays out of git: `dist/` (release zips, `npm run pack`),
`servers/` and `verifiers/` (bundles; their hash is what gets registered),
and `data/` (node identities and ledgers — private keys live there).

## 📚 Building something on top of it

| I want to… | Start here |
|---|---|
| Understand the whole thing in one page, with pictures | [docs/SDK.md](docs/SDK.md) (the arcade serves it at arcade.litvm.games/#/build) |
| Put my existing game (with its own backend) on the mesh | [docs/BRING-YOUR-BACKEND.md](docs/BRING-YOUR-BACKEND.md) |
| Build a brand-new game against the SDK | [docs/BUILD-FROM-SCRATCH.md](docs/BUILD-FROM-SCRATCH.md) |
| Understand the node's API and the cabinet's architecture | [SPEC.md](SPEC.md) |
| Run a node as a pilot operator | [docs/OPERATORS.md](docs/OPERATORS.md) |
| Operate a node long-term: keys, releases, evidence | [docs/RUNBOOK.md](docs/RUNBOOK.md) |
| See what's built vs. still spec | [BUILD-SPEC.md](BUILD-SPEC.md) |
| Test the product or send a change | [CONTRIBUTING.md](CONTRIBUTING.md) |
| Sign in players with a wallet | [docs/WALLET-IDENTITY.md](docs/WALLET-IDENTITY.md) |

The full docs index, endpoint list, and mesh-config reference used to
live inline here — they've moved to [SPEC.md](SPEC.md) so this page
could stay a page you'd actually want to read.

## ✅ Where things stand, honestly

Kept in one place and updated with every release:
[SPEC.md §4 — Known gaps and honest zeroes](SPEC.md#4-known-gaps-and-honest-zeroes).
The short version right now: matches replay and settle for real, nodes
gossip and bond for real, but there's no rewards contract (Season Zero is
points only, [docs/REWARDS.md](docs/REWARDS.md)), a disputed match is voided
until 13 operators can form an escalation panel, the publisher-independence
story isn't fully demonstrated yet, and the contracts haven't been through a
third-party audit.

Live arcade if you just want to look around first: **https://arcade.litvm.games**

---

<sub>Apache-2.0 · questions and contributions welcome: start with <a href="CONTRIBUTING.md">CONTRIBUTING.md</a>, or open an issue.</sub>
