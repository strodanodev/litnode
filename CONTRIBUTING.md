# Contributing and testing

Thanks for helping. This guide is for two kinds of people, and most of you
will be both at some point:

- **Testers** play the arcade, run a node, and tell us what broke. You need
  no code and, for the first track, no install.
- **Contributors** change the code: the node, the arcade (the "cabinet"),
  the SDK, the contracts or the docs.

Everything here runs on **litVM LiteForge**, a testnet (chain ID 4441).
Tokens are free and worthless, contracts are unaudited, and parameters can
change with a release. Please don't use a wallet that holds anything real.

**Contents**

1. [How the pieces fit](#1-how-the-pieces-fit)
2. [Testing tracks](#2-testing-tracks)
   - [Track A: play the arcade (no install)](#track-a-play-the-arcade-no-install)
   - [Track B: run a node on the testnet](#track-b-run-a-node-on-the-testnet)
   - [Track C: a local mesh on your own machine](#track-c-a-local-mesh-on-your-own-machine)
3. [Reporting a bug](#3-reporting-a-bug)
4. [Setting up to contribute](#4-setting-up-to-contribute)
5. [The test suite](#5-the-test-suite)
6. [Making a change](#6-making-a-change)
7. [Area guides](#7-area-guides)
8. [Pull requests](#8-pull-requests)
9. [Security](#9-security)
10. [Where to ask](#10-where-to-ask)

---

## 1. How the pieces fit

```
  player's browser                         other litnodes
 ┌──────────────────┐   HTTP/JSON    ┌──────────────────────┐   gossip    ┌─────────┐
 │ cabinet (arcade) │ ─────────────▶ │ litnode              │ ◀─────────▶ │ litnode │ …
 │ signs with the   │                │ matchmaking, replay, │             └─────────┘
 │ player's key     │                │ witnessing, settling │
 └──────────────────┘                └──────────┬───────────┘
                                                │ JSON-RPC (hot key pays gas)
                                     ┌──────────▼───────────┐
                                     │ litVM LiteForge      │  NodeStake · MatchBook ·
                                     │ (chain 4441)         │  TitleRegistry · ReleaseRegistry ·
                                     └──────────────────────┘  NodeDirectory · PlayerProfile
```

- **litnode** (`node/`) is a Node.js server with no runtime dependencies. It
  serves the arcade at `/`, gossips with peers, matches players, replays
  matches in a sandbox, and commits and attests results on chain.
- **The cabinet** (`cabinet/`) is the arcade: plain HTML, CSS and ES
  modules, no build step. Every node serves it, and it is also deployed as
  a static site at [arcade.litvm.games](https://arcade.litvm.games).
- **protocol/** holds the rules both sides share: hashing, keys,
  matchmaking, placement. The cabinet carries a generated copy of it.
- **The LITNODE Control Plane** is the Windows app that installs a node and
  runs it in the tray. It is built from a separate repository and bundles a
  signed litnode release; this repository only links to it.

The whole design, and what is built versus still a plan, is in
[BUILD-SPEC.md](BUILD-SPEC.md); the known gaps are in
[BUILD-SPEC.md §16](BUILD-SPEC.md#16-honest-zeroes). Read §16 before
reporting something as a bug: it may already be a known gap.

---

## 2. Testing tracks

Pick the track that fits the time you have. Each one ends in a checklist
with what you should see; anything different is worth a report.

### Track A: play the arcade (no install)

About 15 minutes. You need a desktop browser. A wallet is optional.

Open **https://arcade.litvm.games**. The arcade talks to one node; the pill
at the top right says which and how it is doing.

<p align="center"><img src="docs/images/home.png" width="760" alt="Arcade home: node status, sign-in and the game library"></p>

| # | Do this | You should see |
|---|---|---|
| A1 | Load the home page | The header pill reads `… BONDED · N PEER`. **Node status** shows uptime, mesh work and the bond. The game library on the right lists the titles with a proof badge (`verified`, `checkable`, `attested`) |
| A2 | Open **Arcade** | `7 titles · N settled on the mesh`, the Control Plane download strip (current version and size), and the featured title playing in a frame |
| A3 | Open **Agent Fighter** from the library, press **Play now** | The game loads and you can fight the house bot. Controls are listed on the page |
| A4 | On the same page, press **Find match** | Either you are queued, or a notice explains why ranked is casual-only right now (it needs a host and three witnesses under four different staking wallets). Both are correct; a spinner that never ends is not |
| A5 | Open **Ranks**, click through the title tabs | Each tab shows a ladder folded from settled matches. A title with no settled matches shows an empty table, not an error |
| A6 | Open **Cards**, then paste any wallet address and press **View** | The newest Rapture Cards mints, read live from litVM, then the cards that wallet holds |
| A7 | Open **Nodes** | The node's signed status: setup checklist, node ID, version, release state (`0.x.y is the latest · active on ReleaseRegistry`) |
| A8 | Open **Download** | The Control Plane version, file name, size and SHA-256, plus install steps |
| A9 | Press **Login** and sign in (Google, email or a wallet) | Your level and match history follow you to another browser after signing in there |
| A10 | Resize the window to phone width | Navigation stays usable; nothing overlaps or scrolls sideways |

<table>
<tr>
<td width="50%"><img src="docs/images/game.png" alt="Agent Fighter's page: play, find match, leaderboard"><br><b>A3–A4</b>: a title's page.</td>
<td width="50%"><img src="docs/images/ranks.png" alt="Ranks: per-title ladders"><br><b>A5</b>: ladders folded from settled matches.</td>
</tr>
</table>

Things that are useful to try on purpose: a slow or flaky connection,
closing the tab mid-match, two tabs at once, a browser with strict privacy
settings, and a second device signed in to the same account.

### Track B: run a node on the testnet

About 30–45 minutes the first time. This is what the pilot needs most: the
mesh only plays ranked when four operators are online.

**[docs/OPERATORS.md](docs/OPERATORS.md) is the full operator guide**:
requirements, install, bonding, going public, keeping it running and
troubleshooting. In short:

1. **Install.** On Windows 10/11, the Control Plane from
   [the download page](https://arcade.litvm.games/#/download). Check the
   SHA-256 first (`Get-FileHash .\LITNODE-Control-Setup-….msi`). The
   installer is not code-signed yet, so SmartScreen says "unknown
   publisher". On macOS or Linux, use a zip from
   [Releases](https://github.com/strodanodev/litnode/releases/latest) with
   [Node.js 20+](https://nodejs.org).
2. **Configure.** Pick a unique operator name and your region. Choose a
   **Quick Tunnel** to be reachable from the internet.
3. **Bond.** Open `http://127.0.0.1:7801/#/node`, connect a **fresh**
   browser wallet on litVM LiteForge, get gas from the
   [faucet](https://faucet.testnet.liteforge.zeeve.net), then in the
   Operator panel: faucet tLITVM, bond, delegate and fund the hot key.
4. **Leave it running** during the agreed test windows.

<table>
<tr>
<td width="50%"><img src="docs/images/control-plane.png" alt="LITNODE Control Plane overview: health, peers, hot key, chain, fleet, activity and node chat"><br><b>Control Plane</b>: health, peers, hot-key gas, chain lag, activity and node chat.</td>
<td width="50%"><img src="docs/images/node.png" alt="The node page: status, setup checklist, node identity and release state"><br><b>Your node's page</b>: the setup checklist turns green as you go.</td>
</tr>
</table>

| # | Check | You should see |
|---|---|---|
| B1 | Control Plane top bar | `Running · witness eligible · v<version>` once bonded |
| B2 | Node page › **Setup** | Every row `DONE`: bonded on NodeStake, hot key set, hot key funded, enrolled, public address verified |
| B3 | `http://127.0.0.1:7801/peers` | Other operators listed with `"fresh": true` and the same `protocol` |
| B4 | The arcade's **Nodes** page from another device or phone network | Your node, by operator name |
| B5 | Node page › **Release** | `… is the latest · active on ReleaseRegistry`. When a release is registered, the node offers the update; apply it and check the version changes and the node comes back by itself |
| B6 | Restart the PC | The node is back without you doing anything, on the same node ID |
| B7 | Unplug the network for a minute, then reconnect | The node recovers its peers and tunnel within a few minutes |
| B8 | Node chat (Control Plane, under Activity) | A line you send reads *pending*, then *seen by N* once a peer echoes it |

When you are done, send us your **node ID** (top of your node's page) and
the wallet address you bonded with, so we can match your node to you.

Safety, in short (the full list is in the operator guide): use a fresh
wallet, never paste a private key anywhere, back up
`data/<OPERATOR>/identity.json`, and treat the `data` folder as sensitive.

### Track C: a local mesh on your own machine

About 10 minutes, from a source checkout ([§4](#4-setting-up-to-contribute)).
Useful for testing a change, or for poking at the node API without touching
the testnet. `OFFLINE=1` uses a local beacon and makes no chain reads, so
no wallet or tokens are needed.

Two nodes, two terminals (PowerShell shown; in bash write
`PORT=7811 OPERATOR=local-a … npm run node`):

```powershell
$env:PORT=7811; $env:OPERATOR='local-a'; $env:OFFLINE=1; $env:DATA_DIR="$PWD\data\local-a"; npm run node
```

```powershell
$env:PORT=7812; $env:OPERATOR='local-b'; $env:OFFLINE=1; $env:DATA_DIR="$PWD\data\local-b"; $env:SEEDS='http://127.0.0.1:7811'; npm run node
```

| # | Check | You should see |
|---|---|---|
| C1 | `http://127.0.0.1:7812/peers` | Both nodes, `"fresh": true`, within a few seconds |
| C2 | `http://127.0.0.1:7811/health` | The node's whole state as JSON: `version`, `protocol`, `peers`, `rulesets` and more |
| C3 | `http://127.0.0.1:7811/` | The arcade, served by your node |
| C4 | Add `RULESETS=./rulesets/agent-fighter.v1.js` to one node and restart it | `/health` lists the ruleset under `rulesets` |

Each node keeps its identity and ledgers in its `DATA_DIR`. Delete that
folder to start a node over with a new identity. `npm run cabinet` serves
just the arcade on http://127.0.0.1:5180; set the node URL in its footer.

Endpoints worth knowing: `/health` (everything), `/peers`, `/whoami`
(signed identity), `/fleet` (signed telemetry, [docs/FLEET-TELEMETRY.md](docs/FLEET-TELEMETRY.md)),
`/seeds`, `/update`. The full list is in [BUILD-SPEC.md §13](BUILD-SPEC.md#13-api-reference).

---

## 3. Reporting a bug

Open an issue on
[strodanodev/litnode](https://github.com/strodanodev/litnode/issues) with
the `bug` label. One problem per issue. A good report has:

```markdown
**What happened**
One or two sentences.

**What I expected**
…

**Steps to reproduce**
1. …
2. …

**Where**
- Track: A (arcade) / B (my node) / C (local mesh)
- Arcade URL or node URL: …
- Browser and OS, or node install: Control Plane / zip / source
- litnode version (node page › Version, or `/health` → `version`): …
- Node ID (if you run a node): …
- Time it happened, with time zone: …

**Evidence**
Screenshot, the browser console's errors (F12 › Console), and for a node
the last 50 lines of `litnode.log`.
```

Before you attach anything:

- **Read logs and screenshots first, and remove what you consider
  private.** Node IDs and wallet addresses are public on chain; email
  addresses, sign-in tokens and file paths with your name may not be.
- **Never attach `data/`, `identity.json`, `node.env` secrets, a wallet
  key or a seed phrase.** If one leaked, treat that key as burned.
- `litnode.log` lives beside `node.env` (Control Plane, zip or service),
  or in `<DATA_DIR>/litnode.log` from source.

Not sure it's a bug? Open it as a `question`. Ideas and missing features
go under `enhancement`.

---

## 4. Setting up to contribute

You need **Node.js 20 or newer** and git. Windows, macOS and Linux all work; a few tests only run on the
platform they cover.

```bash
git clone https://github.com/strodanodev/litnode.git
cd litnode
npm install          # dev tooling only: ethers, solc, esbuild, @ethereumjs/vm
npm run test:protocol  # a quick sanity check, a few seconds
```

The node itself has **no runtime dependencies**: `npm install` is only for
the contract compiler, the chain tooling, the ruleset bundler and the
test VM. Please keep it that way; a new runtime dependency needs a
very good reason in the pull request.

Layout:

```
protocol/   shared rules: hashing, keys, matchmaking, placement (node and browser)
node/       the daemon: identity, gossip, matchmaking, settlement, witnessing
cabinet/    the arcade frontend, no build step; protocol/ inside it is a generated copy
sdk/        the title SDK, the court SDK, the bridge and the hosting harness
titles/     game adapters (Agent Fighter, Pickle Brawl, FLOOD CONTROL, AFC)
rulesets/   bundled, hash-pinned game logic (npm run bundle)
gauntlets/  configs for match servers the node runs itself
contracts/  Solidity sources and the deployed testnet addresses
tools/      CLI scripts: bond, publish a title, cut a release, fleet view…
portable/   the double-click build for operators without a terminal
demo/       the test suite
docs/       guides for operators, publishers and game developers
```

Generated and private folders stay out of git: `dist/` (release zips),
`servers/` and `verifiers/` (bundles whose hash gets registered), and
`data/` (node identities and ledgers, which hold private keys).

---

## 5. The test suite

```bash
npm test
```

runs every suite in `demo/` with Node's built-in test runner, **one file
at a time on purpose**: a replay spins up a real sandboxed process, and
several suites bind ports or run an in-process EVM. Expect it to take
**10+ minutes** for 72 suites and 342 tests. It must be green before anything
ships.

Faster loops while you work:

```bash
node --test demo/mesh.test.mjs          # one suite
node --test --test-name-pattern="gossip" demo/mesh.test.mjs
npm run test:cabinet                    # the arcade's checks
npm run test:contracts                  # contracts against an in-process EVM
```

Things that trip people up:

- **A full temp drive fails unrelated tests** (custody, fleet and gap
  suites write temp files). If tests fail that you didn't touch, check
  free space on the drive holding `%TEMP%` / `$TMPDIR`, or point
  `TMP`/`TEMP`/`TMPDIR` at a roomier drive for the run.
- **Ports.** Suites start nodes on high local ports. Another litnode on
  the same ports makes them fail; stop it, or run the suite elsewhere.
- **Every suite must be listed** in the `test` script in `package.json`.
  `demo/pack.test.mjs` fails when a `demo/*.test.mjs` file is missing from
  that list, so a new suite is never silently skipped.
- **The cabinet's vendored copies are pinned.** `demo/cabinet.test.mjs`
  fails when `cabinet/protocol/` or `cabinet/contracts.js` drift from their
  sources. Never edit the copies; run `npm run vendor:cabinet`.
- Suites hit no live chain or network service. If yours needs the chain,
  use the in-process VM (`demo/matchbook-vm.test.mjs` shows how).

---

## 6. Making a change

1. **Start from an issue**, or open one, for anything bigger than a typo,
   so we can agree on the approach before you spend time on it. Labels
   `good first issue` and `help wanted` mark places to start.
2. **Branch** from `master`: `fix/<short-name>`, `feat/<short-name>` or
   `docs/<short-name>`.
3. **Write the test first** where you can. A bug fix comes with a test
   that failed before the fix.
4. **Keep the change small and on one topic.** A refactor and a feature
   are two pull requests.
5. **Update the docs you made wrong**: the guide in `docs/`, the endpoint
   list in [BUILD-SPEC.md §13](BUILD-SPEC.md#13-api-reference), and the README if what it says changed.
6. **Add a line to [CHANGELOG.md](CHANGELOG.md)** under `## [Unreleased]`:
   what changed and why, in plain words, naming the files and the test.
7. **Run the suites you touched**, then `npm test` before you ask for
   review.

Code style, by example of what is already here:

- **Plain ES modules**, Node built-ins only in `node/` and `protocol/`.
  No TypeScript and no build step for the node or the cabinet.
- **Comments say why**, not what: the constraint, the incident or the
  attack a line exists for. Many comments carry the date of what prompted
  them; keep that habit.
- **Fail closed.** A check that can't be completed refuses (and says why)
  rather than passing. A node never takes a client's word for a result.
- **Nothing secret in the node.** No API keys or shared credentials in
  litnode or the cabinet; secrets live in each service's managed
  environment. Each node has its own keys in its own `data/`.
- **Names and errors a reader understands**: an error says what failed,
  why, and what to do next.

Do not bump the version, cut a release or touch `contracts/deployed.*.json`
in a pull request. Releases are signed by the maintainers' release key and
registered on chain (`tools/release.mjs`, then `tools/release-registry.mjs`);
see [docs/RUNBOOK.md](docs/RUNBOOK.md).

---

## 7. Area guides

**The node (`node/`).** Start at `node/cli.mjs` (configuration from the
environment and `node.env`) and `node/litnode.js` (the HTTP routes). A
behaviour change that peers can observe needs a thought about mixed
versions: during a rollout, old and new nodes gossip with each other.
Anything that changes what peers must agree on is a protocol bump
(`protocol/version.js`) and is a maintainers' decision.

**The arcade (`cabinet/`).** Serve it with `npm run cabinet`, or open any
node's `/`. It must keep working as a static site against any node, so
read node state through the node API rather than assuming it is
same-origin. `cabinet/headers.js` and `vercel.json` hold the content
security policy and must match; a new external origin needs an entry
there. `cabinet/version.js` must equal `package.json`'s version.

**Protocol (`protocol/`).** Shared by node and browser: a module the
cabinet loads (see `cabinet/protocol/MANIFEST.json`) must stay
browser-safe, with no Node built-ins. After a change, run `npm run vendor:cabinet` and
commit the regenerated copies with it. Changes to hashing, signing or
canonical encoding need test vectors (`demo/key-proof-vectors.test.mjs`).

**Titles and rulesets.** A new game goes through the SDK, not through
node changes: [docs/BUILD-FROM-SCRATCH.md](docs/BUILD-FROM-SCRATCH.md) for
a new game, [docs/BRING-YOUR-BACKEND.md](docs/BRING-YOUR-BACKEND.md) for
one with its own servers, and `npm run conformance` to check it. A
ruleset's build hash is its identity: a rebuilt ruleset is a new hash and
old results are never relabelled.

**Contracts (`contracts/`).** Covered by `npm run test:contracts`.
Deploying is a maintainers' step; a pull request changes sources and
tests only.

**Docs.** Write for the person doing the task: what to do, what they
should see, and what to do when they don't. Commands go in code blocks;
screenshots go in `docs/images/` and must be real captures of the
product, not mock-ups.

---

## 8. Pull requests

- Target `master`. Keep the title short and the description concrete:
  what changed, why, and how you tested it (which suites, which track).
- Include screenshots for anything visible in the arcade or a node page.
- A maintainer reviews and merges. Expect questions about mixed
  versions, failure modes and what an attacker could do with the change.
- Changes to settlement, staking, signing, release verification or the
  content security policy get a closer review and may take longer.
- By contributing you agree your work is licensed under the project's
  license, Apache-2.0 (see `package.json`).

---

## 9. Security

Please **don't open a public issue for a vulnerability**: anything that
lets someone forge a result, spend another node's gas, bind or take over
someone else's player key or profile, get a node to run code it
shouldn't, or read a node's keys.

Report it privately instead: on the repository's
[Security tab](https://github.com/strodanodev/litnode/security), press
**Report a vulnerability**
([direct link](https://github.com/strodanodev/litnode/security/advisories/new)).
Only the maintainers see the report, and you can discuss the fix with them
there. Include what an attacker can do, the steps to reproduce it, and the
litnode version.

Past audits and their remediation notes are in [`audit/`](audit/); reading
the most recent one is the fastest way to see what has already been
looked at.

---

## 10. Where to ask

- **Issues** on [strodanodev/litnode](https://github.com/strodanodev/litnode/issues)
  for bugs, questions and ideas.
- **Node chat**, from a running node (Control Plane › Activity, or
  `npm run fleet`), for operators online at the same time. It is public
  and signed by your node's key; never paste anything private there.
