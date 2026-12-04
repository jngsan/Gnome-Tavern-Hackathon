# 🎲 Liar's Dice — on-chain, with hidden dice

**Gnome Tavern Hackathon (Gno.land × DoraHacks)** entry.

Liar's Dice (Perudo) is *the* tavern dice game: every player hides their dice, then players take turns bidding on how many dice of a face are on the whole table until someone calls **liar!** This project runs it fully on-chain on Gno.land, as a multiplayer game with stakes, and solves the problem that makes it hard: **dice must stay secret on a public blockchain.**

- **Realm:** `realm/liarsdice` (Gno, 100% of the game logic)
- **Web app:** `web/` (static HTML/JS, Adena wallet, no backend)
- **Play:** https://jngsan.github.io/test01/
- **Realm on Onyx (onyx-1):** [`gno.land/r/g1hjjn0nfavfc669syed24yh2wwqvdqz0drqdne4/liarsdice`](https://onyx.testnets.gno.land/r/g1hjjn0nfavfc669syed24yh2wwqvdqz0drqdne4/liarsdice)

![Your turn](docs/img/bidding.png)

## Try it in 2 minutes

1. Install the [Adena](https://adena.app) wallet, switch it to **Onyx (onyx-1)**, and get test GNOT at [faucet.gno.land](https://faucet.gno.land).
2. Open the web app, click **Connect Adena**, and **Open a table** (2–6 players, 1–5 dice each, optional stake).
3. Send the page link to a friend (or open it in a second browser profile with another account) and **Join**.
4. The host starts. Each round: **Roll my dice** → bid or call **LIAR!** → **Reveal**. The last gnome with dice takes the pot.

No wallet? Every page shows the equivalent `gnokey` command, and the realm is playable from gnoweb (`Render` lists the tables and links every action).

## How hidden dice work (commit-reveal)

A blockchain is public, so dice can't be stored on-chain, and a contract can't roll secret dice for you. Instead:

| Step | On-chain | Off-chain (your browser) |
|---|---|---|
| **Commit** | `Commit(id, sha256(secret))` | a random 32-byte `secret` is generated and kept in localStorage |
| **Seed** | when the last commitment arrives, the realm fixes `seed = sha256(id, round, height, time, all commitments)` | |
| **Your dice** | nothing | `dice[i] = (sha256(seed + ":" + secret)[2i..2i+1] mod 6) + 1` — only you can compute them |
| **Bid / Challenge** | `Bid(id, qty, face)`, `Challenge(id)` | the app shows your dice and the odds of your bid |
| **Reveal** | `Reveal(id, secret)`: the realm checks `sha256(secret)` against your commitment and recomputes *every* die itself, then settles the call | |

Why it is fair:

- **Nobody can see your dice**: before the reveal only `sha256(secret)` is public.
- **Nobody can choose their dice**: your secret is locked before the seed exists, and the seed depends on everyone's commitment. (The last committer could in theory try to predict the block time to bias their own roll; that's negligible for a testnet game and would need a VRF on mainnet.)
- **Nobody can lie at the reveal**: the realm recomputes the dice from the secret; a wrong secret is rejected.
- **Nobody can stall**: each step has a deadline. Afterwards anyone can call `Timeout(id)`, which removes the players who didn't commit, play or reveal. Refusing to reveal is always worse than losing a die.
- **Stakes are safe**: the realm holds the pot and pays the winner automatically. Payments use the `IsUserCall()` + `OriginSend()` pattern recommended by the Gno security guide, so no intermediate realm or `maketx run` script can fake a payment.

`RollDice(seed, secret, n)` is exported, so anyone can check the math.

## Rules implemented

- 2–6 players, 1–5 dice each, turn timeout 30 s – 24 h, optional stake in GNOT.
- A bid ("at least *qty* dice showing *face*") must raise the quantity, or keep it and raise the face.
- **Ones are wild** (they count for every face, except for bids on ones).
- If the challenged bid is true, the challenger loses a die; otherwise the bidder does. The loser opens the next round.
- Out of dice → out of the game. Last gnome standing wins the pot. Stats feed a leaderboard (wins, liars caught, times caught lying, GNOT won).

## Realm API

| Function | Who | What |
|---|---|---|
| `NewGame(name, maxPlayers, startDice, timeoutSec)` + `-send stake` | anyone | opens a table, seats the creator |
| `Join(id)` + `-send stake` | anyone | takes a seat |
| `Leave(id)` / `Cancel(id)` / `Start(id)` | player / creator | lobby management, refunds |
| `Commit(id, hash)` | player | locks this round's secret |
| `Bid(id, qty, face)` / `Challenge(id)` | player whose turn it is | play |
| `Reveal(id, secret)` | player | reveals after a challenge |
| `Timeout(id)` | anyone, after the deadline | removes stalling players |
| `Forfeit(id)` | player | gives up |
| `GameJSON(id)`, `ListJSON(n)`, `PlayerJSON(addr)`, `LeaderboardJSON()`, `RollDice(...)`, `CommitmentOf(...)` | read-only | JSON API for clients (`vm/qeval`) |
| `Render("")`, `Render("game/<id>")` | read-only | gnoweb pages |

## Tests

```bash
# unit tests (7 tests: full games with stakes, lies, timeouts, forfeits, lobby refunds, validation, dice vector)
cd realm/liarsdice && gno test -v .

# on-chain end-to-end on a local node: a full 3-player staked game with gnokey,
# checking that the dice recomputed on-chain match the ones computed locally
gnodev local -add-account <addr>=100000000000ugnot ...   # from the repo root
python3 tests/e2e/chain_e2e.py

# UI end-to-end: 3 browsers play a full game through the web app
python3 tests/e2e/sign_server.py web 8080 &   # test stand-in for Adena
python3 tests/e2e/ui_e2e.py shots/
```

Both end-to-end suites pass, locally and against the deployed realm on Onyx: every round, the faces the realm recomputed at the reveal were identical to the ones each player's client had derived locally.

## Deployment

```bash
scripts/deploy.sh <gnokey-key-name>      # publishes gno.land/r/<address>/liarsdice on Onyx
```

The script also points `web/config.js` at the deployed realm. The web app is plain static files: serve `web/` from anywhere (GitHub Pages, any static host). Settings can be overridden with query parameters (`?rpc=…&chainId=…&realm=…`), e.g. to play against a local `gnodev`.

## Project layout

```
realm/liarsdice/   Gno realm: types.gno, liarsdice.gno (game), render.gno (gnoweb), api.gno (JSON), tests
web/               index.html, style.css, app.js, config.js
tests/e2e/         chain and UI end-to-end tests
scripts/deploy.sh  deployment to Onyx
```

## License

MIT
