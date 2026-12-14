/** Cabinet configuration. The only file to touch when the seed/server node
 *  syncs in: point NODE_URL at the public seed and edit the roster. Contract
 *  addresses are NOT here — see CHAIN below. */
import { CONTRACTS } from './contracts.js';

/** Default node the cabinet reads from. Users can override it in the footer
 *  (stored in localStorage). Hosted at cabinet.litvm.games this should be the
 *  public seed; locally it is the node next to this folder. */
export const NODE_URL = 'http://127.0.0.1:7801';

/** Universal login (docs/UNIVERSAL-LOGIN.md). The partner id is a public
 *  client identifier (the AIR dashboard pins it to allowed domains:
 *  arcade.litvm.games, litvm.games). buildEnv 'sandbox' | 'production' must
 *  match the environment that partner was created in. Unset partnerId hides
 *  the button. ?airenv= overrides buildEnv for a test. */
export const AIR = { partnerId: '62e01755-138f-4e58-9cdc-fab71e037afd', buildEnv: new URLSearchParams(location.search).get('airenv') || 'sandbox' };

/** The first three titles. Each opens in the cabinet's iframe on PLAY (all
 *  three allow framing). `login: 'arcade'` = universal login: inside this
 *  page the title signs in with THIS page's AIR session (it asks over
 *  postMessage, cabinet:air) and never shows its own login; on its own domain
 *  it logs in itself. Only first-party titles get it: the token it is handed
 *  is the arcade's, which also speaks for the player's proxy wallet on a node.
 *  The token goes only to the origin of `url` (plus `origins`, if listed). `cover` is a capture of the game's own title screen
 *  (covers/, 960×540); `logo` is an optional overlay for covers whose logo is
 *  an HTML layer rather than part of the canvas. `rulesetId` links the title
 *  to the mesh (leaderboard, record); `queue: false` keeps it there without a
 *  Find match button. */
export const GAMES = [
  {
    id: 'agent-fighter',
    title: 'Agent Fighter',
    accent: '#ff2d95',
    tagline: 'Humans and AI agents. Same arena. Verified wins.',
    description: 'A browser fighting game with Marvel vs Capcom feel. Fight the house bot in solo, raid the ranked arcade map, or wager online. Matches are input ledgers: both players sign the log, the mesh replays it, and the result is what the replay says — never what a client claims.',
    controls: ['Move: ← → / A D', 'Jump: ↑ / W', 'Crouch: ↓ / S', 'Light / Medium / Heavy: J K L', 'Special: motion + button', 'Gamepad supported'],
    modes: ['agent arcade (free)', 'ranked pvp (ticket)', 'wager online'],
    players: '1P / 2P online',
    url: 'https://www.agentfighter.wtf/',
    cover: './covers/agent-fighter.jpg',
    rulesetId: 'agent-fighter.v1',
    buildHash: '859e7215418db6473f0ceb1a88a1f51dc279db1974636c2262f547fcafca76da',
    kind: 'replayable', // L3: both players sign the input log and witnesses replay it
    status: 'live',
    tags: ['PWA', 'CREDITS / TICKETS'],
    badge: 'agentfighter.wtf',
    playable: true,
    login: 'arcade',
  },
  {
    id: 'pickle-brawl',
    title: 'Pickle Brawl',
    accent: '#7cff4a',
    tagline: 'Physics, paddles, no mercy.',
    description: 'The 1:1 pickleball showdown — Managers Cup, Season 1. Lob, dink, drive, smash and split on a 3D court. Results reach the mesh as signed reports; the node checks the rules (to 11, win by two) and the attestor signature, then settles.',
    controls: ['Move: W A S D', 'Drive: left mouse', 'Lob: right mouse', 'Dink: E', 'Smash: F', 'Split: Shift'],
    modes: ['single player', 'open play', 'managers cup'],
    players: '1P / 2P · doubles',
    url: 'https://play.picklebrawl.live/', // the game; www.picklebrawl.live is the marketing site. The arcade lends its AIR session to this origin only
    cover: './covers/pickle-brawl.jpg',
    logo: './covers/pickle-brawl-logo.webp',
    rulesetId: 'pickle-brawl.v1',
    buildHash: 'd7233fa3e5b838f320952e71a2298411c638c69cd5b116e7c29c65263d35d991',
    kind: 'attested', // L1 today: the court signs a report the node checks; L2 once it commits a log and a verifier
    status: 'attested',
    tags: ['THREE.JS', 'PWA', 'PICKLES / BRINE'],
    badge: 'picklebrawl.live',
    playable: true,
    login: 'arcade',
  },
  {
    id: 'afc',
    title: 'Robot Fighting Championship',
    accent: '#8ce8ff',
    tagline: 'Humanoid mech combat. Bring a better loadout.',
    description: 'AFC — humanoid robot fighting. Every bout is re-simulated by the AFC host, which signs it; the node checks the rules and holds the match file, and anyone can re-run the registered verifier.',
    controls: ['Move: W A S D', 'Strike: J / K', 'Guard: L', 'Loadout in the garage'],
    modes: ['casual', 'garage', 'shop'],
    players: '1P',
    url: 'https://rfc.litvm.games/', // the only AFC host AIR's partner allows; the old hosts redirect here
    cover: './covers/afc.jpg',
    rulesetId: 'afc.v1',
    buildHash: 'e3725bd2a25692274916c02f177902e908559efee4ba01fa7fa09509d65cb6a4',
    kind: 'attested', // L1 until its verifier is registered; then the node derives `checkable` (L2) per bout
    status: 'attested',
    login: 'arcade', // AFC asks cabinet:air; the session is lent to this title's own origin only
    tags: ['THREE.JS', 'PWA', 'SCRAP / SILVER'],
    badge: 'rfc.litvm.games',
    playable: true,
    queue: false, // casual single-player only: no Find match until AFC's PvP bundle and ranked ship
  },
  {
    id: 'rapture-chess',
    title: 'Rapture Chess',
    accent: '#e2b46a',
    tagline: 'Rapture champions on a 3D board. Alliance plays White, Horde plays Black.',
    description: '3D chess on litVM where the Rapture ARC 1 champions take the board, by LitVM Games: Alliance is White, Horde is Black. Built with Deckwright and three.js, it runs at chess.litvm.games, which this arcade opens in its window. Its games are replayable rulesets on the mesh (rapture-chess.v1).',
    controls: ['Select a piece: click', 'Move: click a highlighted square', 'Orbit the board: drag', 'Zoom: scroll'],
    modes: ['vs AI', 'online'],
    players: '1P / 2P online',
    url: 'https://chess.litvm.games/', // its CSP lets arcade.litvm.games frame it
    cover: './covers/rapture-chess.jpg',
    rulesetId: 'rapture-chess.v1', // the published mesh title (its own listing points at rapture-chess.vercel.app, the same build): one card, not two
    status: 'mesh',
    tags: ['THREE.JS', 'DECKWRIGHT'],
    badge: 'chess.litvm.games',
    playable: true,
    featured: true, // the title the Arcade page opens with (app.js arcadeGame), whatever the list order
  },
  {
    id: 'rapture-tcg', // the game sends guests to #/game/rapture-tcg: keep this id
    title: 'Rapture TCG',
    accent: '#ffc95e',
    tagline: 'Your NFT is your champion. Your wallet is your deck.',
    description: 'A trading card game on litVM where the 50 Rapture ARC 1 NFTs are the champions and the cards, by LitVM Games. A champion\'s on-chain stats set its life, spell power and hero power; your deck is the cards you hold. Practice against the bots, run the Gauntlet to unlock champions (saved to your arcade sign-in), solve the daily puzzle, or play ranked on LitNode. Built on the Rapture SDK, it runs at tcg.litvm.games, which this arcade opens in its window. Every match is one integer log that replays (rapture-duel.v11).',
    controls: ['Play a card: click it, then a lane or a target', 'Attack: click a unit, then its target', 'End turn: the ring button', 'Battle menu: Esc', 'Replays: ← → to step, Space to play'],
    modes: ['practice vs bots', 'gauntlet', 'daily puzzle', 'ranked'],
    players: '1P / 2P online',
    url: 'https://tcg.litvm.games/', // its CSP lets arcade.litvm.games frame it; the arcade lends its AIR session to this origin only
    cover: './covers/rapture-tcg.jpg',
    rulesetId: 'rapture-duel.v11', // the game was Rapture Duel before it was its own product; a rules change is the next vN, and this follows
    buildHash: 'ebe6c8ee3e5b75578cbb738c650d3467ce4fc2a8d2d5ddab4d93953d5a565fdd',
    kind: 'replayable',
    status: 'mesh',
    tags: ['TESSARACT', 'PWA', 'ARC 1 NFTS'],
    badge: 'tcg.litvm.games',
    playable: true,
    login: 'arcade', // champion unlocks are saved to the AIR sign-in: framed here, the game asks cabinet:air
    queue: false, // ranked is queued from the game's own Ranked page (it seats itself); an arcade-placed launch would go unclaimed
  },
  {
    id: 'ro3',
    title: 'Ragnarok Online 3',
    accent: '#f0c060',
    tagline: 'Community RO3 servers on the LITNODE mesh. New Prontera is open.',
    description: 'Ragnarok Online 3 on community servers that run through LITNODE: no port forwarding, no server bills. The RO3 on LITNODE desktop launcher downloads the game from the official servers, patches it on your PC and finds the servers on the mesh. Register in the game itself; sign in here to link your account for arcade features and the testnet shop. Prototype: results are not settled by the mesh.',
    controls: ['Move and target: mouse', 'Skills: 1-9 and the skill bar', 'Chat: Enter', 'Played in the desktop launcher (Windows)'],
    modes: ['community servers', 'parties and guilds', 'shop (zkLTC testnet)'],
    players: 'MMO',
    cover: './covers/ro3.jpg',
    status: 'community',
    tags: ['WINDOWS', 'DESKTOP LAUNCHER', 'PROTOTYPE'],
    badge: 'RO3 on LITNODE',
    playable: false,
    offCabinet: 'Launcher coming soon', // the button until the launcher has a public download
    trademark: false, // Ragnarok Online is Gravity's mark, not this arcade's: no ™ from us
  },
];

/** litVM (LiteForge testnet) — read-only from the dashboard. Addresses come from
 *  ./contracts.js, GENERATED by tools/vendor-cabinet.mjs from contracts/deployed.testnet.json
 *  (the one place they live; demo/cabinet.test.mjs fails when the copy lags). Never paste an
 *  address here: a hand-copied generation-2 set outlived the generation-3 deploy by a day in
 *  Agent Fighter's client and every launch said SERVER OFFLINE (22 Sep 2026). */
const at = (name) => CONTRACTS.contracts[name]?.address ?? null;
export const CHAIN = {
  name: 'litVM LiteForge',
  chainId: CONTRACTS.chainId,
  rpc: CONTRACTS.rpc ?? 'https://rpc.testnet.liteforge.zeeve.net/',
  /** rpc, then the deploy record's rpcFallback: what rpcCall (chain.js) walks when a provider is out of bandwidth. */
  rpcs: [...new Set([CONTRACTS.rpc ?? 'https://rpc.testnet.liteforge.zeeve.net/', ...(CONTRACTS.rpcFallback ?? [])])],
  generation: CONTRACTS.generation,
  NodeStake: at('NodeStake'),
  TestLITVM: at('TestLITVM'),
  EpochAnchor: at('EpochAnchor'),
  /** Every ranked match on chain (BUILD-SPEC v0.3 §11): the cabinet can fold the ladder from RPC alone (protocol/matchbook.js). */
  MatchBook: at('MatchBook'),
  /** null = "Sign in with wallet" stays hidden; keys are players (docs/WALLET-IDENTITY.md). */
  PlayerProfile: at('PlayerProfile'),
  NodeBadge: at('NodeBadge'),
  /** The seed list on chain: a visitor with no node reads the mesh through the freshest bonded seed. */
  NodeDirectory: at('NodeDirectory'),
  ReleaseRegistry: at('ReleaseRegistry'),
  TitleRegistry: at('TitleRegistry'),
  explorer: 'https://explorer.testnet.liteforge.zeeve.net',
  token: 'tLITVM',
};
