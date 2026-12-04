#!/usr/bin/env python3
"""End-to-end test of the liarsdice realm on a local gnodev node, via gnokey.
Plays a full 3-player game with stakes, checking state after each step."""
import base64, hashlib, json, os, re, subprocess, sys, time, urllib.request, secrets

RPC = os.environ.get("RPC", "http://127.0.0.1:26657")
CHAIN = os.environ.get("CHAIN", "dev")
REALM = os.environ.get("REALM", "gno.land/r/tavern/liarsdice")
HOME = os.environ.get("GNOHOME", "/tmp/gnohome")
ADDR = {}


def sh(args, stdin=None):
    p = subprocess.run(args, input=stdin, capture_output=True, text=True)
    return p.returncode, p.stdout + p.stderr


def call(key, func, *args, send=None, expect_fail=None):
    cmd = ["gnokey", "maketx", "call", "-pkgpath", REALM, "-func", func,
           "-gas-fee", os.environ.get("FEE", "1000000ugnot"), "-gas-wanted", os.environ.get("GAS", "50000000"),
           "-broadcast", "-chainid", CHAIN, "-remote", RPC,
           "-home", HOME, "-insecure-password-stdin"]
    for a in args:
        cmd += ["-args", str(a)]
    if send:
        cmd += ["-send", send]
    cmd.append(key)
    code, out = sh(cmd, stdin="pw\n")
    ok = code == 0 and "OK!" in out
    if expect_fail:
        assert not ok, f"{func} should have failed"
        assert expect_fail in out, f"{func}: expected '{expect_fail}' in:\n{out[-600:]}"
        print(f"  ✓ {key} {func}{args} refused: {expect_fail}")
        return out
    assert ok, f"{key} {func}{args} failed:\n{out[-1500:]}"
    gas = re.search(r"GAS USED:\s+(\d+)", out)
    print(f"  ✓ {key} {func}{args}" + (f"  (gas {gas.group(1)})" if gas else ""))
    return out


def qeval(expr):
    data = (REALM + "." + expr).encode().hex()
    url = f'{RPC}/abci_query?path=%22vm%2Fqeval%22&data=0x{data}'
    j = json.load(urllib.request.urlopen(url))
    resp = j["result"]["response"]
    base = resp.get("ResponseBase", resp)
    assert not base.get("Error"), base.get("Log")
    raw = base64.b64decode(base["Data"]).decode().strip()
    m = re.match(r'^\("(.*)" string\)$', raw, re.S)
    assert m, raw[:200]
    return json.loads(json.loads('"' + m.group(1) + '"'))


def balance(addr):
    url = f'{RPC}/abci_query?path=%22bank%2Fbalances%2F{addr}%22'
    j = json.load(urllib.request.urlopen(url))
    resp = j["result"]["response"]
    base = resp.get("ResponseBase", resp)
    raw = base64.b64decode(base["Data"]).decode()
    m = re.search(r"(\d+)ugnot", raw)
    return int(m.group(1)) if m else 0


def roll(seed, secret, n):
    h = hashlib.sha256(f"{seed}:{secret}".encode()).digest()
    return [((h[2 * i] << 8) | h[2 * i + 1]) % 6 + 1 for i in range(n)]


def main():
    code, out = sh(["gnokey", "list", "-home", HOME])
    for line in out.splitlines():
        m = re.search(r"\d+\. (\w+) \(local\) - addr: (g1\w+)", line)
        if m:
            ADDR[m.group(1)] = m.group(2)
    names = ["alice", "bob", "carol"]
    secretsby = {}

    print("Lobby")
    stake = 2_000_000
    call("alice", "NewGame", "E2E table", 3, 2, 30, send=f"{stake}ugnot")
    lst = qeval("ListJSON(1)")
    gid = lst[0]["id"]
    print("  game id", gid)
    call("bob", "Join", gid, send="1ugnot", expect_fail="exactly the table stake")
    call("bob", "Join", gid, send=f"{stake}ugnot")
    call("carol", "Join", gid, send=f"{stake}ugnot")
    call("bob", "Start", gid, expect_fail="only the creator")
    call("alice", "Start", gid)
    g = qeval(f"GameJSON({gid})")
    assert g["phase"] == "commit" and g["pot"] == 3 * stake, g

    rounds = 0
    while g["phase"] != "finished":
        rounds += 1
        assert rounds < 15, "too many rounds"
        print(f"Round {g['round']}")
        alive = [i for i, p in enumerate(g["players"]) if not p["eliminated"]]
        for i in alive:
            n = names[i]
            s = secrets.token_hex(32)
            secretsby[(g["round"], n)] = s
            call(n, "Commit", gid, hashlib.sha256(s.encode()).hexdigest())
        g = qeval(f"GameJSON({gid})")
        assert g["phase"] == "bidding" and len(g["seed"]) == 64, g
        seed = g["seed"]
        hands = {i: roll(seed, secretsby[(g["round"], names[i])], g["players"][i]["dice"]) for i in alive}
        print("  hands:", {names[i]: h for i, h in hands.items()})
        # Opener bids honestly on its most common face; next player raises by one
        # with a bluff; the third calls liar.
        opener = g["turn"]
        face = max(range(2, 7), key=lambda f: sum(1 for x in hands[opener] if x == f or x == 1))
        call(names[opener], "Bid", gid, 1, face)
        nxt = qeval(f"GameJSON({gid})")["turn"]
        total = sum(1 for h in hands.values() for x in h if x == face or (x == 1 and face != 1))
        bid_qty = total + 1  # a lie
        call(names[nxt], "Bid", gid, bid_qty, face)
        g = qeval(f"GameJSON({gid})")
        third = g["turn"]
        if third != opener:
            call(names[third], "Bid", gid, 1, face, expect_fail="must beat")
        call(names[third], "Challenge", gid)
        for i in alive:
            n = names[i]
            if i == alive[0]:
                call(n, "Reveal", gid, "wrong-secret", expect_fail="does not match")
            call(n, "Reveal", gid, secretsby[(g["round"], n)])
        g = qeval(f"GameJSON({gid})")
        last = g["history"][-1]
        assert last["kind"] == "challenge" and last["count"] == total, (last, total)
        assert last["loser"] == nxt, "the bluffer must lose"
        # chain recomputed the same dice as us
        for k, s in enumerate(last["seats"]):
            assert last["faces"][k] == hands[s], (last["faces"][k], hands[s])
        print(f"  ✓ liar caught: {names[nxt]} loses a die (count {total} < {bid_qty}); on-chain dice match local dice")

    w = g["winner"]
    print(f"Winner: {names[w]} after {rounds} rounds; pot paid: {g['pot'] == 0}")
    assert g["pot"] == 0
    lb = qeval("LeaderboardJSON()")
    assert lb[0]["addr"] == ADDR[names[w]] and lb[0]["wins"] >= 1, lb
    html = urllib.request.urlopen(os.environ.get("GNOWEB", "http://127.0.0.1:8888") + "/" + REALM.replace("gno.land/", "") + ":game/%d" % gid).read().decode()
    assert "wins" in html, "gnoweb page should announce the winner"
    print("ALL CHAIN E2E CHECKS PASSED")


if __name__ == "__main__":
    main()
