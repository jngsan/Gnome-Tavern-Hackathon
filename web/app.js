// Liar's Dice — web client for the gno.land realm.
// Reads state with vm/qeval (no wallet needed), sends transactions with Adena.
// Each round's secret is generated and kept in this browser (localStorage):
// only its sha256 goes on-chain until the reveal.
(function () {
  "use strict";

  // ---------------------------------------------------------------- config
  var params = new URLSearchParams(location.search);
  var CFG = Object.assign({}, window.LD_CONFIG || {});
  ["rpc", "chainId", "realm", "gnoweb", "faucet"].forEach(function (k) {
    if (params.get(k)) CFG[k] = params.get(k);
  });
  CFG.rpc = CFG.rpc.replace(/\/+$/, "");
  var POLL_MS = 3000;

  // ---------------------------------------------------------------- helpers
  function $(sel, root) { return (root || document).querySelector(sel); }
  function el(tag, attrs, children) {
    var e = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      if (k === "class") e.className = attrs[k];
      else if (k === "text") e.textContent = attrs[k];
      else if (k === "html") e.innerHTML = attrs[k];
      else if (k.slice(0, 2) === "on") e.addEventListener(k.slice(2), attrs[k]);
      else if (attrs[k] !== false && attrs[k] != null) e.setAttribute(k, attrs[k]);
    });
    (children || []).forEach(function (c) { if (c != null) e.appendChild(typeof c === "string" ? document.createTextNode(c) : c); });
    return e;
  }
  function short(a) { return a ? a.slice(0, 8) + "…" + a.slice(-4) : ""; }
  function gnot(u) {
    if (!u) return "free";
    var v = u / 1e6;
    return (Math.round(v * 1e6) / 1e6) + " GNOT";
  }
  function utf8Hex(s) {
    var bytes = new TextEncoder().encode(s), out = "";
    for (var i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, "0");
    return out;
  }
  function b64ToUtf8(b64) {
    var bin = atob(b64.replace(/-/g, "+").replace(/_/g, "/"));
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }
  function sha256Hex(str) {
    return crypto.subtle.digest("SHA-256", new TextEncoder().encode(str)).then(function (buf) {
      return Array.from(new Uint8Array(buf)).map(function (b) { return b.toString(16).padStart(2, "0"); }).join("");
    });
  }
  // Same formula as RollDice in the realm.
  function rollDice(seed, secret, n) {
    return crypto.subtle.digest("SHA-256", new TextEncoder().encode(seed + ":" + secret)).then(function (buf) {
      var b = new Uint8Array(buf), faces = [];
      for (var i = 0; i < n; i++) faces.push(((b[2 * i] << 8) | b[2 * i + 1]) % 6 + 1);
      return faces;
    });
  }
  function randomSecret() {
    var b = new Uint8Array(32);
    crypto.getRandomValues(b);
    return Array.from(b).map(function (x) { return x.toString(16).padStart(2, "0"); }).join("");
  }
  function die(face, extra) {
    var d = el("span", { class: "die f" + face + (extra ? " " + extra : ""), role: "img", "aria-label": "die showing " + face });
    for (var i = 0; i < 9; i++) d.appendChild(el("i"));
    return d;
  }

  var toastTimer;
  function toast(msg, isErr, ms) {
    var t = $("#toast");
    t.textContent = msg;
    t.className = "toast" + (isErr ? " err" : "");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.className = "toast hidden"; }, ms || (isErr ? 7000 : 3500));
  }

  // ---------------------------------------------------------------- chain reads
  var netOk = null;
  function qeval(expr) {
    var url = CFG.rpc + "/abci_query?path=%22vm%2Fqeval%22&data=0x" + utf8Hex(CFG.realm + "." + expr);
    return fetch(url).then(function (r) {
      if (!r.ok) throw new Error("RPC HTTP " + r.status);
      return r.json();
    }).then(function (j) {
      if (j.error) throw new Error(j.error.message || "RPC error");
      var resp = (j.result && j.result.response) || {};
      var base = resp.ResponseBase || resp;
      if (base.Error) throw new Error(base.Log || "query failed");
      if (!base.Data) throw new Error("empty response");
      var raw = b64ToUtf8(base.Data).trim();
      var m = raw.match(/^\("([\s\S]*)" string\)$/);
      if (!m) throw new Error("unexpected response: " + raw.slice(0, 80));
      // Go-quoted string -> JSON string (our payload is plain ASCII JSON)
      setNet(true);
      return JSON.parse(JSON.parse('"' + m[1] + '"'));
    }).catch(function (e) { setNet(false); throw e; });
  }
  function setNet(ok) {
    if (netOk === ok) return;
    netOk = ok;
    var n = $("#net");
    n.textContent = (CFG.chainId || "chain") + (ok ? " ●" : " offline");
    n.className = "pill net " + (ok ? "ok" : "bad");
  }

  // ---------------------------------------------------------------- wallet
  var IS_MOBILE = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent));
  var DISCONNECT_KEY = "ld-disconnected";
  function adena() { return window.LD_TEST_WALLET ? null : window.adena; }

  var wallet = {
    addr: null,
    chainId: null,
    available: function () { return !!(window.LD_TEST_WALLET || window.adena); },
    // Ask Adena for the account; resolves to null if the site is not connected yet.
    read: function () {
      if (window.LD_TEST_WALLET) return window.LD_TEST_WALLET.connect().then(function (a) { return { address: a, chainId: CFG.chainId }; });
      return adena().GetAccount().then(function (res) {
        return res && res.status === "success" && res.data && res.data.address ? res.data : null;
      });
    },
    connect: function () {
      if (!wallet.available()) {
        showWalletHelp(true);
        return Promise.reject(new Error("no wallet"));
      }
      try { sessionStorage.removeItem(DISCONNECT_KEY); } catch (e) {}
      var p = window.LD_TEST_WALLET ? Promise.resolve() : adena().AddEstablish("Liar's Dice").then(function (res) {
        if (res && res.status === "failure" && !/already/i.test((res.type || "") + (res.message || ""))) {
          throw new Error(/reject/i.test((res.type || "") + (res.message || "")) ? "Connection refused in Adena." : (res.message || "Adena refused the connection."));
        }
      });
      return p.then(wallet.read).then(function (acc) {
        if (!acc) throw new Error("Unlock Adena and try again.");
        wallet.addr = acc.address;
        wallet.chainId = acc.chainId || CFG.chainId;
        return wallet.addr;
      });
    },
    disconnect: function () {
      wallet.addr = null;
      wallet.chainId = null;
      try { sessionStorage.setItem(DISCONNECT_KEY, "1"); } catch (e) {}
    },
    switchNetwork: function () {
      return adena().SwitchNetwork(CFG.chainId).then(function (res) {
        if (res && res.status === "failure") throw new Error(res.message || "Could not switch network. Add " + CFG.chainId + " in Adena's network settings.");
        return wallet.read();
      }).then(function (acc) { if (acc) wallet.chainId = acc.chainId; checkNetwork(); });
    },
    call: function (func, args, sendUgnot) {
      if (wallet.chainId && wallet.chainId !== CFG.chainId) {
        return Promise.reject(new Error("Your wallet is on " + wallet.chainId + ". Switch it to " + CFG.chainId + " first."));
      }
      var msg = {
        type: "/vm.m_call",
        value: {
          caller: wallet.addr,
          send: sendUgnot ? sendUgnot + "ugnot" : "",
          pkg_path: CFG.realm,
          func: func,
          args: args.map(String),
        },
      };
      var req = { messages: [msg], gasFee: CFG.gasFee, gasWanted: CFG.gasWanted, memo: "" };
      var p = window.LD_TEST_WALLET ? window.LD_TEST_WALLET.doContract(req) : adena().DoContract(req);
      // Never leave the interface locked if the wallet popup is closed without an answer.
      var timeout = new Promise(function (_, rej) { setTimeout(function () { rej(new Error("No answer from the wallet. Try again.")); }, 180000); });
      return Promise.race([p, timeout]).then(function (res) {
        if (!res || res.status !== "success") {
          var kind = (res && (res.type || "")) + " " + (res && res.message || "");
          if (/reject|cancel|denied/i.test(kind)) throw new Error("You rejected the transaction in your wallet.");
          if (/insufficient|funds/i.test(kind)) throw new Error("Not enough GNOT in your wallet. Get test tokens at " + CFG.faucet.replace(/^https?:\/\//, "") + ".");
          var detail = res && (res.message || (res.data && (res.data.log || res.data.message)));
          throw new Error(cleanErr(detail || "transaction failed"));
        }
        return res;
      });
    },
  };

  function checkNetwork() {
    var n = $("#notice");
    if (wallet.addr && wallet.chainId && wallet.chainId !== CFG.chainId) {
      n.innerHTML = "";
      n.appendChild(el("span", { text: "Your Adena wallet is on " + wallet.chainId + ". This game runs on " + CFG.chainId + " (Onyx testnet)." }));
      if (adena() && adena().SwitchNetwork) {
        n.appendChild(el("button", { class: "btn small", type: "button", text: "Switch to " + CFG.chainId, onclick: function () {
          wallet.switchNetwork().catch(function (e) { toast(e.message, true); });
        } }));
      }
      n.classList.remove("hidden");
    } else {
      n.classList.add("hidden");
    }
  }

  // Explains how to get a wallet: install link on desktop, Adena app browser on phones.
  function showWalletHelp(scroll) {
    var box = $("#wallet-help");
    if (!box) {
      toast(IS_MOBILE ? "Open this page in the Adena app's browser to play." : "Install the Adena wallet extension to play.", true);
      return;
    }
    box.innerHTML = "";
    box.appendChild(el("h2", { id: "wallet-help-title", text: IS_MOBILE ? "Playing on a phone" : "You need a Gno.land wallet" }));
    if (IS_MOBILE) {
      box.appendChild(el("p", { text: "Adena is a browser extension on computers. On a phone, use the Adena app's built-in browser:" }));
      box.appendChild(el("ol", null, [
        el("li", { text: "Install the Adena app (App Store or Google Play) and create a wallet." }),
        el("li", { text: "In the app, switch the network to Onyx (onyx-1) and get free test GNOT from the faucet." }),
        el("li", { text: "Open the app's browser tab and go to " + location.host + location.pathname + "." }),
      ]));
    } else {
      box.appendChild(el("p", { text: "You can watch every table without a wallet. To play, install Adena, switch it to the Onyx testnet (onyx-1) and grab free test GNOT from the faucet." }));
    }
    var row = el("div", { class: "bidder" });
    row.appendChild(el("a", { class: "btn primary", href: "https://adena.app", target: "_blank", rel: "noopener", text: IS_MOBILE ? "Get the Adena app ↗" : "Install Adena ↗" }));
    row.appendChild(el("a", { class: "btn", href: CFG.faucet, target: "_blank", rel: "noopener", text: "Free test GNOT ↗" }));
    if (IS_MOBILE) row.appendChild(el("button", { class: "btn", type: "button", text: "Copy this page's link", onclick: function () { copyText(location.href.split("#")[0], "Link copied"); } }));
    box.appendChild(row);
    box.classList.remove("hidden");
    if (scroll) box.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  function copyText(text, done) {
    var ok = function () { toast(done); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(ok, function () { toast(text, false, 9000); });
    else toast(text, false, 9000);
  }

  function cleanErr(s) {
    s = String(s);
    var m = s.match(/(?:panic|Exception|msg):?\s*([^\n]+)/i);
    return (m ? m[1] : s).slice(0, 240);
  }

  function cliCmd(func, args, send) {
    var s = "gnokey maketx call -pkgpath " + CFG.realm + " -func " + func;
    args.forEach(function (a) { s += " -args " + JSON.stringify(String(a)); });
    if (send) s += " -send " + send + "ugnot";
    s += " -gas-fee " + CFG.gasFee + "ugnot -gas-wanted " + CFG.gasWanted +
      " -broadcast -chainid " + CFG.chainId + " -remote " + CFG.rpc + " YOURKEY";
    return s;
  }

  var busy = false;
  function act(label, func, args, send) {
    if (busy) return Promise.resolve();
    if (!wallet.available()) { showWalletHelp(true); return Promise.reject(new Error("no wallet")); }
    var go = wallet.addr ? Promise.resolve() : wallet.connect().then(showMe);
    busy = true;
    document.body.classList.add("busy");
    return go.then(function () {
      toast(label + " — confirm in your wallet…", false, 60000);
      return wallet.call(func, args, send);
    }).then(function (res) {
      toast(label + " ✓");
      return res;
    }).catch(function (e) {
      if (e.message !== "no wallet") toast(label + " failed: " + e.message, true);
      throw e;
    }).finally(function () {
      busy = false;
      document.body.classList.remove("busy");
      refresh();
    });
  }

  function showMe() {
    var me = $("#me");
    me.textContent = "🧙 " + short(wallet.addr);
    me.setAttribute("aria-label", "Connected as " + wallet.addr + ". Open wallet menu");
    me.classList.remove("hidden");
    $("#connect").classList.add("hidden");
    var help = $("#wallet-help");
    if (help) help.classList.add("hidden");
    checkNetwork();
    lastSig = "";
    refresh();
  }
  function showDisconnected() {
    $("#me").classList.add("hidden");
    $("#me-menu").classList.add("hidden");
    $("#connect").classList.remove("hidden");
    checkNetwork();
    lastSig = "";
    refresh();
  }

  // ---------------------------------------------------------------- secrets
  function secretKey(gameId, round) {
    return ["ld", CFG.realm, gameId, round, wallet.addr].join("|");
  }
  function getSecret(gameId, round) {
    try { return localStorage.getItem(secretKey(gameId, round)); } catch (e) { return memSecrets[secretKey(gameId, round)]; }
  }
  var memSecrets = {};
  function ensureSecret(gameId, round) {
    var s = getSecret(gameId, round);
    if (s) return s;
    s = randomSecret();
    try { localStorage.setItem(secretKey(gameId, round), s); } catch (e) { memSecrets[secretKey(gameId, round)] = s; }
    return s;
  }

  // Forget the secrets of a finished game (they were revealed or are useless now).
  function purgeSecrets(gameId) {
    try {
      var prefix = ["ld", CFG.realm, gameId, ""].join("|");
      Object.keys(localStorage).forEach(function (k) { if (k.indexOf(prefix) === 0) localStorage.removeItem(k); });
    } catch (e) {}
  }

  // ---------------------------------------------------------------- routing
  var route = { name: "home" };
  var pollTimer = null;
  var lastSig = "";
  function parseRoute() {
    var h = location.hash.replace(/^#/, "");
    var m = h.match(/^\/game\/(\d+)/);
    if (m) return { name: "game", id: +m[1] };
    if (h === "/rules") return { name: "rules" };
    if (h === "" || h === "/") return { name: "home" };
    return { name: "notfound" };
  }
  function mount(tplId) {
    var app = $("#app");
    app.innerHTML = "";
    app.appendChild($(tplId).content.cloneNode(true));
  }
  var firstRoute = true;
  function onRoute() {
    route = parseRoute();
    lastSig = "";
    ui = { qty: null, face: null };
    current = null;
    clearInterval(countdownTimer);
    if (route.name === "home") { mount("#tpl-home"); initHome(); document.title = "Liar's Dice · Gnome Tavern"; }
    else if (route.name === "rules") { mount("#tpl-rules"); document.title = "How to play · Liar's Dice"; }
    else if (route.name === "game") { mount("#tpl-game"); document.title = "Table #" + route.id + " · Liar's Dice"; }
    else {
      document.title = "Page not found · Liar's Dice";
      showState("Page not found", "This page doesn't exist in the tavern.", null);
    }
    if (!firstRoute) { window.scrollTo(0, 0); $("#app").focus({ preventScroll: true }); }
    firstRoute = false;
    refresh();
  }
  // Full-page message (not found, network error) with a heading and actions.
  function showState(title, text, retry) {
    var app = $("#app");
    app.innerHTML = "";
    var card = el("section", { class: "card paper state" }, [
      el("h1", { text: title }),
      el("p", { text: text }),
    ]);
    var row = el("div", { class: "bidder", style: "justify-content:center" });
    if (retry) row.appendChild(el("button", { class: "btn primary", type: "button", text: "Try again", onclick: retry }));
    row.appendChild(el("a", { class: "btn", href: "#/", text: "Back to the tavern" }));
    card.appendChild(row);
    app.appendChild(card);
  }
  function refresh() {
    clearTimeout(pollTimer);
    var p = route.name === "home" ? loadHome() : route.name === "game" ? loadGame(route.id) : Promise.resolve();
    p.catch(function () { /* shown in the page */ }).finally(function () {
      pollTimer = setTimeout(refresh, POLL_MS);
    });
  }

  // ---------------------------------------------------------------- home
  function initHome() {
    if (!wallet.available()) showWalletHelp(false);
    var hd = $("#hero-dice");
    [6, 1, 4].forEach(function (f, i) {
      var d = die(f, "roll");
      d.style.setProperty("--s", "56px");
      d.style.setProperty("--r", [(-12), 8, (-4)][i] + "deg");
      hd.appendChild(d);
    });
    $("#create").addEventListener("submit", function (ev) {
      ev.preventDefault();
      var f = ev.target;
      var stake = Math.round(parseFloat(f.stake.value || "0") * 1e6);
      if (!(stake >= 0)) { toast("Invalid stake", true); return; }
      var before = null;
      var getMine = wallet.addr ? qeval("PlayerJSON(\"" + wallet.addr + "\")").catch(function () { return null; }) : Promise.resolve(null);
      getMine.then(function (pj) {
        before = pj ? pj.active : [];
        return act("Opening the table", "NewGame", [f.name.value.trim() || "Gnome table", f.maxPlayers.value, f.startDice.value, f.timeoutSec.value], stake);
      }).then(function () {
        return qeval("PlayerJSON(\"" + wallet.addr + "\")");
      }).then(function (pj) {
        var ids = (pj.active || []).filter(function (x) { return (before || []).indexOf(x) < 0; });
        var id = ids.length ? Math.max.apply(null, ids) : Math.max.apply(null, pj.active || [0]);
        if (id) location.hash = "#/game/" + id;
      }).catch(function () {});
    });
  }

  function loadHome() {
    return Promise.all([qeval("ListJSON(50)"), qeval("LeaderboardJSON()")]).then(function (r) {
      if (route.name !== "home") return;
      var sig = JSON.stringify(r) + wallet.addr;
      if (sig === lastSig) return;
      lastSig = sig;
      renderLists(r[0]);
      renderBoard(r[1]);
    }).catch(function (e) {
      var msg = "Can't reach the Gno.land network right now (" + CFG.rpc.replace(/^https?:\/\//, "") + "). Retrying every few seconds…";
      ["#lists", "#board"].forEach(function (sel) {
        var b = $(sel);
        if (b && !b.querySelector("ul, table")) { b.innerHTML = ""; b.appendChild(el("p", { class: "muted", role: "status", text: msg })); }
      });
      lastSig = "";
      throw e;
    });
  }

  function seated(g) {
    return wallet.addr && g.players.some(function (p) { return p.addr === wallet.addr; });
  }

  function renderLists(games) {
    var mine = [], open = [], live = [], done = [];
    games.forEach(function (g) {
      var running = ["commit", "bidding", "reveal"].indexOf(g.phase) >= 0;
      if ((running || g.phase === "lobby") && seated(g)) mine.push(g);
      else if (g.phase === "lobby") open.push(g);
      else if (running) live.push(g);
      else if (g.phase === "finished" && done.length < 8) done.push(g);
    });
    var box = $("#lists");
    box.innerHTML = "";
    function section(title, list, empty, btn) {
      box.appendChild(el("h3", { text: title }));
      if (!list.length) { box.appendChild(el("p", { class: "muted", text: empty })); return; }
      var ul = el("ul", { class: "list" });
      list.forEach(function (g) {
        var sub = g.players.length + "/" + g.maxPlayers + " gnomes · " + g.startDice + " dice · " + gnot(g.stake);
        if (g.phase !== "lobby") sub = "round " + g.round + " · " + g.phase + " · pot " + gnot(g.pot);
        if (g.phase === "finished") sub = g.winner >= 0 ? "won by " + short(g.players[g.winner].addr) : "no winner";
        ul.appendChild(el("li", null, [
          el("div", { class: "info" }, [
            el("a", { href: "#/game/" + g.id, text: "#" + g.id + " " + g.name }),
            el("small", { text: sub }),
          ]),
          btn(g),
        ]));
      });
      box.appendChild(ul);
    }
    var openBtn = function (g) { return el("a", { class: "btn small", href: "#/game/" + g.id, text: "Open" }); };
    if (wallet.addr) section("Your tables", mine, "You're not seated anywhere yet.", function (g) {
      return el("a", { class: "btn small primary", href: "#/game/" + g.id, text: g.phase === "lobby" ? "Lobby" : "Play" });
    });
    section("Open tables", open, "No open table. Open one!", function (g) {
      return el("button", {
        class: "btn small primary", text: g.stake ? "Join · " + gnot(g.stake) : "Join",
        onclick: function () {
          act("Joining table #" + g.id, "Join", [g.id], g.stake).then(function () { location.hash = "#/game/" + g.id; }).catch(function () {});
        },
      });
    });
    section("Games in progress", live, "None right now.", openBtn);
    if (done.length) section("Recent results", done, "", openBtn);
  }

  function renderBoard(list) {
    var box = $("#board");
    if (!list.length) { box.innerHTML = '<p class="muted">No game finished yet. Be the first legend.</p>'; return; }
    var t = el("table", { class: "lb" });
    var cols = [["#", ""], ["Gnome", "addr"], ["Wins", "num"], ["Played", "num opt"], ["Liars caught", "num"], ["Caught lying", "num opt"], ["Won", "num opt"]];
    t.appendChild(el("caption", { class: "sr-only", text: "Best players" }));
    t.appendChild(el("tr", null, cols.map(function (c) { return el("th", { text: c[0], class: c[1], scope: "col" }); })));
    list.forEach(function (s, i) {
      var cells = [
        String(i + 1), short(s.addr) + (s.addr === wallet.addr ? " (you)" : ""),
        String(s.wins), String(s.played), String(s.caughtLiars), String(s.caught), gnot(s.earned),
      ];
      t.appendChild(el("tr", null, cells.map(function (c, k) { return el("td", { text: c, class: k === 0 ? "rank r" + (i + 1) : cols[k][1], title: k === 1 ? s.addr : null }); })));
    });
    box.innerHTML = "";
    box.appendChild(t);
  }

  // ---------------------------------------------------------------- game
  var ui = { qty: null, face: null };
  var clockOffset = 0; // chain time - local time (seconds)
  var countdownTimer = null;
  var current = null;

  function loadGame(id) {
    if (current && current.id !== id) current = null;
    return qeval("GameJSON(" + id + ")").then(function (g) {
      if (route.name !== "game" || route.id !== id) return;
      if (!g) { showState("No table #" + id, "There is no table with this number in the tavern.", null); route = { name: "gone" }; return; }
      clockOffset = g.now - Date.now() / 1000;
      var sig = JSON.stringify(g, function (k, v) { return k === "now" ? undefined : v; }) + wallet.addr;
      if (sig === lastSig) return;
      lastSig = sig;
      current = g;
      if (g.phase === "finished" || g.phase === "cancelled") purgeSecrets(g.id);
      return renderGame(g);
    }).catch(function (e) {
      if (route.name === "game" && route.id === id && !current) {
        showState("Can't reach Gno.land", "The Gno.land network isn't answering right now, so this table can't be loaded. The page retries by itself every few seconds.", function () { onRoute(); });
        lastSig = "";
      }
      throw e;
    });
  }

  function mySeat(g) {
    if (!wallet.addr) return -1;
    for (var i = 0; i < g.players.length; i++) if (g.players[i].addr === wallet.addr) return i;
    return -1;
  }
  function alive(p) { return !p.eliminated && p.dice > 0; }
  function running(g) { return ["commit", "bidding", "reveal"].indexOf(g.phase) >= 0; }
  function secsLeft(g) { return Math.round(g.deadline - (Date.now() / 1000 + clockOffset)); }

  function renderGame(g) {
    var seat = mySeat(g);
    var me = seat >= 0 ? g.players[seat] : null;
    document.title = "Table #" + g.id + " " + g.name + " · Liar's Dice";
    $("#g-title").textContent = "#" + g.id + " " + g.name;
    var meta = $("#g-meta");
    meta.innerHTML = "";
    [
      g.phase === "lobby" ? "Lobby" : g.phase === "finished" ? "Finished" : g.phase === "cancelled" ? "Cancelled" : "Round " + g.round + " · " + g.phase,
      "Stake " + gnot(g.stake), g.phase === "finished" && g.stake ? "Pot paid out" : "Pot " + gnot(g.pot), g.diceInPlay + (g.diceInPlay === 1 ? " die" : " dice") + " on the table", "Timeout " + g.timeoutSec + "s",
    ].forEach(function (t) { meta.appendChild(el("span", { class: "pill", text: t })); });

    renderTable(g, seat);
    renderBids(g);
    $("#g-hand-card").parentNode.classList.toggle("hidden", g.phase === "finished" || g.phase === "cancelled");
    renderHistory(g);
    renderBanner(g, seat);
    return renderHand(g, seat, me).then(function (hand) { renderActions(g, seat, me, hand); });
  }

  function renderBanner(g, seat) {
    var b = $("#g-banner");
    var me = seat >= 0 ? g.players[seat] : null;
    var txt = "", cls = "banner";
    if (g.phase === "lobby") txt = "Waiting for gnomes: " + g.players.length + "/" + g.maxPlayers + " seated." + (seat < 0 ? " Join the table!" : g.creator === wallet.addr ? " Start when everyone is here." : " Waiting for the host to start.");
    else if (g.phase === "cancelled") txt = "This table was cancelled. Stakes were refunded.";
    else if (g.phase === "finished") {
      cls += " win";
      txt = g.winner >= 0 ? (g.winner === seat ? "👑 You win" + (g.stake ? " the pot of " + gnot(g.stake * g.players.length) : "") + "!" : "👑 " + short(g.players[g.winner].addr) + " wins the game.") : "Nobody won. Stakes were refunded.";
    } else if (!me || !alive(me)) txt = me ? "You're out. Watch the gnomes finish it." : "You're watching this game.";
    else if (g.phase === "commit") {
      if (!me.committed) { cls += " turn"; txt = "🎲 New round! Roll your dice to lock in your secret."; }
      else txt = "Your dice are rolled. Waiting for the other gnomes to roll…";
    } else if (g.phase === "bidding") {
      if (g.turn === seat) { cls += " turn"; txt = g.bids.length ? "🎯 Your turn: raise the bid or call LIAR!" : "🎯 Your turn: open the bidding."; }
      else txt = "Waiting for " + short(g.players[g.turn].addr) + " to play…";
    } else if (g.phase === "reveal") {
      var c = g.players[g.challenger];
      if (!me.revealed) { cls += " turn"; txt = "🗣 " + (g.challenger === seat ? "You" : short(c.addr)) + " called LIAR! Reveal your dice."; }
      else txt = "Dice revealed. Waiting for the others…";
    }
    b.className = cls;
    b.textContent = txt;
    document.title = (cls.indexOf("turn") >= 0 ? "● Your move · " : "") + "Table #" + g.id + " " + g.name + " · Liar's Dice";
  }

  var AVATARS = ["🧙", "🧝", "🧌", "🧚", "🧞", "🧛"];
  function token(i, small) {
    return el("span", { class: "token" + (small ? " sm" : ""), "aria-hidden": "true", text: AVATARS[i % AVATARS.length] });
  }
  // "3 × ⚄": a quantity and a die face, used for bids everywhere.
  function bidLabel(qty, face, size) {
    var d = die(face);
    if (size) d.style.setProperty("--s", size + "px");
    return el("span", { class: "bidl" }, [el("span", { class: "q", text: qty + " ×" }), d]);
  }

  // The middle of the felt: what the whole table is looking at right now.
  function renderCenter(g, seat) {
    var c = $("#g-center");
    c.innerHTML = "";
    var last = g.bids.length ? g.bids[g.bids.length - 1] : null;
    var label = "", body = null, sub = "";
    if (g.phase === "lobby") {
      label = "Waiting for gnomes";
      body = el("span", { class: "big", text: g.players.length + " / " + g.maxPlayers });
      sub = "seated · " + g.startDice + (g.startDice > 1 ? " dice" : " die") + " each";
    } else if (g.phase === "commit") {
      label = "Round " + g.round;
      body = el("span", { class: "big", text: "Shaking the cups…" });
      sub = g.players.filter(function (p) { return alive(p) && p.committed; }).length + " of " + g.players.filter(alive).length + " rolled";
    } else if (g.phase === "bidding") {
      label = last ? "Current bid" : "Round " + g.round;
      body = last ? bidLabel(last.qty, last.face, 46) : el("span", { class: "big", text: "Opening bid…" });
      sub = last ? "by " + (last.seat === seat ? "you" : short(g.players[last.seat].addr)) : g.diceInPlay + " dice under the cups";
    } else if (g.phase === "reveal") {
      label = "Liar!";
      body = last ? bidLabel(last.qty, last.face, 46) : null;
      sub = "called by " + (g.challenger === seat ? "you" : short(g.players[g.challenger].addr)) + " · lift the cups";
      c.className = "center liar";
    } else if (g.phase === "finished") {
      label = "Winner";
      body = el("span", { class: "big" + (g.winner >= 0 && g.winner !== seat ? " addr" : ""), text: g.winner >= 0 ? "👑 " + (g.winner === seat ? "You" : short(g.players[g.winner].addr)) : "Nobody" });
      sub = g.stake ? "takes " + gnot(g.stake * g.players.length) : "";
    } else {
      label = "Closed";
      body = el("span", { class: "big", text: "Table cancelled" });
    }
    if (g.phase !== "reveal") c.className = "center";
    c.appendChild(el("span", { class: "label", text: label }));
    if (body) c.appendChild(body);
    if (sub) c.appendChild(el("span", { class: "sub", text: sub }));
    if (g.stake && g.phase !== "finished" && g.phase !== "cancelled") c.appendChild(el("span", { class: "potchip", text: "Pot " + gnot(g.pot) }));
  }

  function renderTable(g, seat) {
    renderCenter(g, seat);
    var t = $("#g-table");
    t.innerHTML = "";
    g.players.forEach(function (p, i) {
      var cls = "seat";
      if (i === seat) cls += " me";
      if (!alive(p)) cls += " out";
      if ((g.phase === "bidding" && g.turn === i) || (g.phase === "lobby" && false)) cls += " turn";
      var cups = el("div", { class: "cups", role: "img", "aria-label": p.dice ? p.dice + " hidden " + (p.dice > 1 ? "dice" : "die") : "no dice left" });
      for (var k = 0; k < p.dice; k++) cups.appendChild(el("span", { class: "cup" }));
      var status = "";
      if (p.eliminated) status = p.forfeited ? "💤 removed" : "☠️ out of dice";
      else if (g.phase === "finished" && g.winner === i) status = "👑 winner";
      else if (g.phase === "commit") status = p.committed ? "✅ rolled" : "⏳ rolling…";
      else if (g.phase === "bidding" && g.turn === i) status = "🎯 thinking…";
      else if (g.phase === "reveal") status = p.revealed ? "👁 revealed" : "⏳ revealing…";
      else if (g.phase === "lobby" && p.addr === g.creator) status = "🍺 host";
      var lastBid = null;
      g.bids.forEach(function (b) { if (b.seat === i) lastBid = b; });
      var statusEl = el("div", { class: "status", text: status });
      if (g.phase === "bidding" && lastBid && g.turn !== i && !p.eliminated) {
        statusEl = el("div", { class: "status", "aria-label": "said " + lastBid.qty + " times " + lastBid.face }, ["said ", bidLabel(lastBid.qty, lastBid.face, 20)]);
      }
      t.appendChild(el("div", { class: cls, role: "listitem", "aria-current": cls.indexOf("turn") >= 0 ? "true" : null }, [
        el("div", { class: "avatar" }, [token(i)]),
        el("div", { class: "who", text: short(p.addr), title: p.addr }),
        i === seat ? el("div", { class: "you", text: "you" }) : null,
        cups,
        statusEl,
      ]));
    });
    // Empty chairs while the table fills up.
    if (g.phase === "lobby") {
      for (var k = g.players.length; k < g.maxPlayers; k++) {
        t.appendChild(el("div", { class: "seat-free", role: "listitem" }, [
          el("div", { class: "avatar" }, [el("span", { class: "token empty", "aria-hidden": "true", text: "+" })]),
          el("div", { class: "who", text: "free seat" }),
        ]));
      }
    }
  }

  function renderBids(g) {
    var ol = $("#g-bids");
    ol.innerHTML = "";
    ol.classList.toggle("empty", !g.bids.length);
    if (!g.bids.length) {
      ol.appendChild(el("li", { class: "muted", text: g.phase === "bidding" ? "No bid yet. The first gnome opens." : g.phase === "lobby" ? "Bids appear here once the game starts." : "No bid in this round." }));
      return;
    }
    var me = mySeat(g);
    g.bids.forEach(function (b) {
      ol.appendChild(el("li", null, [
        token(b.seat, true),
        el("span", { class: "by", text: b.seat === me ? "You" : short(g.players[b.seat].addr) }),
        bidLabel(b.qty, b.face),
      ]));
    });
  }

  function renderHistory(g) {
    var box = $("#g-history");
    box.innerHTML = "";
    if (!g.history || !g.history.length) { box.appendChild(el("p", { class: "muted", text: "No round played yet." })); return; }
    g.history.slice().reverse().forEach(function (o) {
      var r = el("div", { class: "round" });
      if (o.kind === "challenge") {
        var lie = o.loser === o.bid.seat;
        r.appendChild(el("div", { class: "round-head" }, [
          el("span", { class: "rn", text: "Round " + o.round }),
          el("span", { class: "verdict " + (lie ? "lie" : "true"), text: lie ? "Lie" : "True" }),
        ]));
        r.appendChild(el("div", null, [
          short(g.players[o.challenger].addr) + " called liar on " + o.bid.qty + " × ",
          die(o.bid.face), " by " + short(g.players[o.bid.seat].addr) + ". ",
          el("b", { text: o.count + " found, " + (lie ? "it was a lie!" : "the bid was true.") }),
          " " + short(g.players[o.loser].addr) + " loses a die.",
        ]));
        o.seats.forEach(function (s, k) {
          var row = el("div", { class: "faces-row" + (s === o.loser ? " loser" : "") }, [token(s, true), el("code", { text: short(g.players[s].addr) })]);
          o.faces[k].forEach(function (f) {
            row.appendChild(die(f, (f === o.bid.face || (f === 1 && o.bid.face !== 1)) ? "hit" : "miss"));
          });
          r.appendChild(row);
        });
      } else {
        r.appendChild(el("div", { class: "round-head" }, [el("span", { class: "rn", text: "Round " + o.round })]));
        r.appendChild(el("div", null, [
          o.out.map(function (s) { return short(g.players[s].addr); }).join(", ") + (o.kind === "timeout" ? " removed for stalling." : " gave up."),
        ]));
      }
      box.appendChild(r);
    });
  }

  // Shows the player's own dice, recomputed locally from seed + secret.
  function renderHand(g, seat, me) {
    var box = $("#g-hand");
    box.innerHTML = "";
    if (!me) {
      box.appendChild(el("p", { class: "muted", text: wallet.addr ? "You're not seated at this table." : "Connect your wallet to play." }));
      return Promise.resolve(null);
    }
    if (!alive(me)) { box.appendChild(el("p", { class: "muted", text: "No dice left." })); return Promise.resolve(null); }
    var hand = el("div", { class: "hand" });
    box.appendChild(hand);
    if (g.phase === "lobby") { hand.appendChild(el("span", { class: "muted", text: me.dice + " dice waiting for the first round." })); return Promise.resolve(null); }
    if (!running(g)) return Promise.resolve(null);
    var secret = getSecret(g.id, g.round);
    if (!g.seed) {
      for (var i = 0; i < me.dice; i++) hand.appendChild(el("span", { class: "cup", title: "not rolled yet" }));
      hand.appendChild(el("span", { class: "hint", text: me.committed ? "Rolled. Dice appear once everyone has rolled." : "Roll to see your dice." }));
      return Promise.resolve(null);
    }
    if (!secret) {
      hand.appendChild(el("span", { class: "hint", text: "⚠️ This browser doesn't have your secret for this round (did you roll from another device?). You can't see or reveal your dice." }));
      return Promise.resolve(null);
    }
    return sha256Hex(secret).then(function (h) {
      if (h !== me.commit) {
        hand.appendChild(el("span", { class: "hint", text: "⚠️ The secret stored here doesn't match your commitment for this round." }));
        return null;
      }
      return rollDice(g.seed, secret, me.dice).then(function (faces) {
        faces.slice().sort().forEach(function (f) { hand.appendChild(die(f, "roll")); });
        return faces;
      });
    });
  }

  function renderActions(g, seat, me, hand) {
    var box = $("#g-actions");
    box.innerHTML = "";
    clearInterval(countdownTimer);
    var id = g.id;
    var cmd = null;

    if (!wallet.addr) {
      if (wallet.available()) {
        box.appendChild(el("button", { class: "btn primary", type: "button", text: "Connect Adena to play", onclick: function () { wallet.connect().then(showMe).catch(function (e) { if (e.message !== "no wallet") toast(e.message, true); }); } }));
      } else {
        box.appendChild(el("p", { class: "hint", text: IS_MOBILE ? "To play from a phone, open this page in the Adena app's built-in browser." : "To play, install the Adena wallet extension and reload this page." }));
        box.appendChild(el("div", { class: "bidder" }, [el("a", { class: "btn primary", href: "https://adena.app", target: "_blank", rel: "noopener", text: IS_MOBILE ? "Get the Adena app ↗" : "Install Adena ↗" })]));
      }
      return;
    }

    if (g.phase === "lobby") {
      var row = el("div", { class: "bidder" });
      if (seat < 0 && g.players.length < g.maxPlayers) {
        row.appendChild(el("button", { class: "btn primary", text: g.stake ? "Join · " + gnot(g.stake) : "Join the table", onclick: function () { act("Joining", "Join", [id], g.stake).catch(function () {}); } }));
        cmd = cliCmd("Join", [id], g.stake);
      }
      if (g.creator === wallet.addr) {
        row.appendChild(el("button", { class: "btn primary", text: "Start the game", disabled: g.players.length < 2 ? "disabled" : false, onclick: function () { act("Starting", "Start", [id]).catch(function () {}); } }));
        row.appendChild(el("button", { class: "btn", text: "Cancel table", onclick: function () { if (confirm("Cancel this table and refund everyone?")) act("Cancelling", "Cancel", [id]).catch(function () {}); } }));
      } else if (seat >= 0) {
        row.appendChild(el("button", { class: "btn", text: "Leave", onclick: function () { act("Leaving", "Leave", [id]).catch(function () {}); } }));
      }
      if (g.players.length < 2 && g.creator === wallet.addr) row.appendChild(el("span", { class: "hint", text: "Share this page's link with a friend so they can join." }));
      box.appendChild(row);
    } else if (running(g) && me && alive(me)) {
      if (g.phase === "commit" && !me.committed) {
        box.appendChild(el("button", {
          class: "btn primary", text: "🎲 Roll my dice", onclick: function () {
            var secret = ensureSecret(id, g.round);
            sha256Hex(secret).then(function (h) { return act("Rolling", "Commit", [id, h]); }).catch(function () {});
          },
        }));
        box.appendChild(el("span", { class: "hint", text: "Locks a random secret kept in this browser. Use the same browser until the round ends." }));
      } else if (g.phase === "bidding" && g.turn === seat) {
        box.appendChild(bidPicker(g, hand));
        cmd = cliCmd("Bid", [id, "QTY", "FACE"]);
      } else if (g.phase === "reveal" && !me.revealed) {
        var secret = getSecret(id, g.round);
        box.appendChild(el("button", {
          class: "btn primary", text: "👁 Reveal my dice", disabled: secret ? false : "disabled",
          onclick: function () { act("Revealing", "Reveal", [id, secret]).catch(function () {}); },
        }));
        if (secret) cmd = cliCmd("Reveal", [id, "YOUR_SECRET"]);
      } else {
        box.appendChild(el("span", { class: "hint", text: "Nothing to do right now. The page updates by itself." }));
      }
    }

    if (running(g)) {
      var tline = el("div", { class: "bidder" });
      var cd = el("span", { class: "hint" });
      var tb = el("button", { class: "btn small", text: "Remove stalling gnomes", onclick: function () { act("Timing out", "Timeout", [id]).catch(function () {}); } });
      var tick = function () {
        var s = secsLeft(g);
        cd.textContent = s > 0 ? "⏱ " + Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0") + " left for this step" : "⏱ Time's up for this step.";
        tb.disabled = s > 0;
      };
      tick();
      countdownTimer = setInterval(tick, 1000);
      tline.appendChild(cd);
      tline.appendChild(tb);
      if (me && alive(me)) tline.appendChild(el("button", { class: "btn small", text: "Forfeit", onclick: function () { if (confirm("Give up this game? You lose your dice and your stake.")) act("Forfeiting", "Forfeit", [id]).catch(function () {}); } }));
      box.appendChild(tline);
    }

    if (cmd) {
      box.appendChild(el("details", { class: "cli" }, [el("summary", { text: "No Adena? Use gnokey" }), el("pre", { text: cmd })]));
    }
  }

  function bidPicker(g, hand) {
    var last = g.bids.length ? g.bids[g.bids.length - 1] : null;
    var maxQ = g.diceInPlay;
    function valid(q, f) { return !last || q > last.qty || (q === last.qty && f > last.face); }
    function minFor(q) { for (var f = 1; f <= 6; f++) if (valid(q, f)) return f; return null; }
    if (ui.qty == null || ui.qty < (last ? last.qty : 1)) ui.qty = last ? (last.face < 6 ? last.qty : last.qty + 1) : 1;
    if (ui.qty > maxQ) ui.qty = maxQ;
    if (ui.face == null && hand) {
      // Suggest the face the player holds the most of (ones count for every face).
      var best = null, bestN = -1;
      for (var f = 2; f <= 6; f++) {
        var n = hand.filter(function (x) { return x === f || x === 1; }).length;
        if (n > bestN && valid(ui.qty, f)) { best = f; bestN = n; }
      }
      ui.face = best;
    }
    if (ui.face == null || !valid(ui.qty, ui.face)) ui.face = minFor(ui.qty) || 6;

    var wrap = el("div", { class: "actions" });
    var out = el("output", { text: String(ui.qty) });
    var faces = el("div", { class: "faces" });
    var odds = el("div", { class: "hint" });
    var bidBtn = el("button", { class: "btn primary" });

    function redraw() {
      out.textContent = ui.qty;
      faces.innerHTML = "";
      for (var f = 1; f <= 6; f++) (function (f) {
        var b = el("button", { type: "button", class: f === ui.face ? "sel" : "", title: "Face " + f, disabled: valid(ui.qty, f) ? false : "disabled", onclick: function () { ui.face = f; redraw(); } }, [die(f)]);
        faces.appendChild(b);
      })(f);
      var canBid = valid(ui.qty, ui.face) && ui.qty <= maxQ;
      bidBtn.disabled = !canBid;
      bidBtn.textContent = "Bid " + ui.qty + " × " + ui.face;
      if (hand) {
        var mine = hand.filter(function (x) { return x === ui.face || (x === 1 && ui.face !== 1); }).length;
        var others = g.diceInPlay - hand.length;
        var p = ui.face === 1 ? 1 / 6 : 1 / 3;
        var exp = mine + others * p;
        odds.textContent = "You hold " + mine + ". With the " + others + " hidden dice, expect about " + exp.toFixed(1) + " on the table" + (ui.qty > exp + 0.5 ? " — that's a bluff!" : ".");
      }
    }
    var qty = el("div", { class: "qty" }, [
      el("button", { type: "button", text: "−", onclick: function () { if (ui.qty > 1) { ui.qty--; if (!valid(ui.qty, ui.face)) ui.face = minFor(ui.qty) || ui.face; redraw(); } } }),
      out,
      el("button", { type: "button", text: "+", onclick: function () { if (ui.qty < maxQ) { ui.qty++; if (!valid(ui.qty, ui.face)) ui.face = minFor(ui.qty) || ui.face; redraw(); } } }),
    ]);
    bidBtn.addEventListener("click", function () {
      act("Bidding " + ui.qty + " × " + ui.face, "Bid", [g.id, ui.qty, ui.face]).then(function () { ui = { qty: null, face: null }; }).catch(function () {});
    });
    wrap.appendChild(el("div", { class: "bidder" }, [el("b", { text: "At least" }), qty, faces]));
    wrap.appendChild(odds);
    var row = el("div", { class: "bidder" }, [bidBtn]);
    if (last) {
      row.appendChild(el("button", { class: "btn danger", text: "LIAR! (" + last.qty + " × " + last.face + ")", onclick: function () { act("Calling liar", "Challenge", [g.id]).catch(function () {}); } }));
    }
    wrap.appendChild(row);
    redraw();
    return wrap;
  }

  // ---------------------------------------------------------------- boot
  function boot() {
    $("#net").textContent = CFG.chainId;
    $("#realm-link").href = CFG.gnoweb + CFG.realm.replace(/^gno\.land/, "");
    $("#connect").addEventListener("click", function () {
      wallet.connect().then(showMe).catch(function (e) { if (e.message !== "no wallet") toast(e.message, true); });
    });
    var me = $("#me"), menu = $("#me-menu");
    function closeMenu() { menu.classList.add("hidden"); me.setAttribute("aria-expanded", "false"); }
    me.addEventListener("click", function (ev) {
      ev.stopPropagation();
      var open = menu.classList.toggle("hidden") === false;
      me.setAttribute("aria-expanded", String(open));
      if (open) menu.querySelector("button").focus();
    });
    document.addEventListener("click", function (ev) { if (!menu.contains(ev.target)) closeMenu(); });
    document.addEventListener("keydown", function (ev) { if (ev.key === "Escape" && !menu.classList.contains("hidden")) { closeMenu(); me.focus(); } });
    $("#copy-addr").addEventListener("click", function () { closeMenu(); copyText(wallet.addr, "Address copied"); });
    $("#disconnect").addEventListener("click", function () { closeMenu(); wallet.disconnect(); showDisconnected(); toast("Disconnected. Your wallet stays installed; you can reconnect any time."); });

    var disconnected = false;
    try { disconnected = sessionStorage.getItem(DISCONNECT_KEY) === "1"; } catch (e) {}
    // Reconnect silently if the site is already trusted in the wallet.
    if (wallet.available() && !disconnected) {
      wallet.read().then(function (acc) {
        if (acc) { wallet.addr = acc.address; wallet.chainId = acc.chainId || CFG.chainId; showMe(); }
      }).catch(function () {});
    }
    var a = adena();
    if (a && a.On) {
      try {
        a.On("changedAccount", function () {
          wallet.read().then(function (acc) {
            if (acc && wallet.addr) { wallet.addr = acc.address; wallet.chainId = acc.chainId || wallet.chainId; showMe(); toast("Switched to " + short(acc.address)); }
            else if (!acc) { wallet.disconnect(); showDisconnected(); }
          }).catch(function () {});
        });
        a.On("changedNetwork", function (net) {
          wallet.chainId = typeof net === "string" ? net : (net && (net.chainId || net.networkId)) || wallet.chainId;
          wallet.read().then(function (acc) { if (acc) wallet.chainId = acc.chainId || wallet.chainId; checkNetwork(); }).catch(function () { checkNetwork(); });
        });
      } catch (e) {}
    }
    window.addEventListener("hashchange", onRoute);
    onRoute();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot); else boot();
})();
