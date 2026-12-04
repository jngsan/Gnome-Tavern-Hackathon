#!/usr/bin/env python3
"""QA flows: rejected tx, secret survives reload, no leaks, full 2-player game."""
import os, re, subprocess, time
from playwright.sync_api import sync_playwright

BASE = "http://127.0.0.1:8080/test01/?rpc=http://127.0.0.1:26658"
CHROME = os.environ.get("CHROME") or None
out = subprocess.run(["gnokey", "list", "-home", "/tmp/gnohome"], capture_output=True, text=True).stdout
ADDR = dict(re.findall(r"\d+\. (\w+) \(local\) - addr: (g1\w+)", out))
INIT = """
window.__reject = false;
window.LD_TEST_WALLET = {
  connect: () => Promise.resolve(%r),
  doContract: (req) => window.__reject
    ? new Promise(r => setTimeout(() => r({status: 'failure', type: 'TRANSACTION_REJECTED', message: 'User rejected the transaction'}), 300))
    : fetch('/sign', {method: 'POST', body: JSON.stringify({key: %r, msg: req.messages[0].value})}).then(r => r.json()),
};
"""
logs, reqs = [], []


def idle(pg):
    pg.wait_for_function("!document.body.classList.contains('busy')", timeout=90000)
    pg.wait_for_timeout(400)


with sync_playwright() as p:
    br = p.chromium.launch(executable_path=CHROME, args=["--no-sandbox"])
    pages = {}
    for n in ("alice", "bob"):
        ctx = br.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
        ctx.add_init_script(INIT % (ADDR[n], n))
        pg = ctx.new_page()
        pg.on("console", lambda m, n=n: logs.append(f"{n} {m.type}: {m.text}"))
        pg.on("request", lambda r, n=n: reqs.append((n, r.url, r.post_data or "")))
        pg.goto(BASE + "#/")
        pages[n] = pg
    a, b = pages["alice"], pages["bob"]
    a.wait_for_selector("#create")

    print("1. rejected transaction")
    a.evaluate("window.__reject = true")
    a.fill("input[name=name]", "Reject test")
    a.click("#create button[type=submit]")
    a.wait_for_selector("#toast:not(.hidden)")
    a.wait_for_function("document.querySelector('#toast').textContent.includes('rejected')", timeout=15000)
    print("   toast:", a.inner_text("#toast"))
    idle(a)
    assert not a.evaluate("document.body.classList.contains('busy')")
    a.evaluate("window.__reject = false")

    print("2. create + join + start")
    a.fill("input[name=name]", "QA flow table")
    a.select_option("select[name=maxPlayers]", "2")
    a.select_option("select[name=startDice]", "2")
    a.click("#create button[type=submit]")
    a.wait_for_url(re.compile(r"#/game/\d+"), timeout=90000)
    gid = int(re.search(r"#/game/(\d+)", a.url).group(1))
    b.goto(BASE + f"#/game/{gid}")
    b.locator("#g-actions button", has_text="Join").click()
    idle(b)
    a.wait_for_function("document.querySelectorAll('.seat').length === 2", timeout=30000)
    a.locator("button", has_text="Start the game").click()
    idle(a)

    print("3. roll, then reload both pages: the secret must survive")
    for pg in (a, b):
        pg.locator("button", has_text="Roll my dice").wait_for(timeout=30000)
        pg.locator("button", has_text="Roll my dice").click()
        idle(pg)
    for pg in (a, b):
        pg.reload()
        pg.wait_for_selector(".hand .die", timeout=40000)
    hands = {n: pages[n].eval_on_selector_all(".hand .die", "els => els.map(e => e.getAttribute('aria-label'))") for n in pages}
    print("   hands after reload:", hands)
    assert all(len(h) == 2 for h in hands.values())

    print("4. leaks: storage holds only secrets, no dice; nothing logged")
    st = a.evaluate("Object.fromEntries(Object.entries(localStorage))")
    print("   localStorage keys:", list(st.keys()))
    assert all(k.startswith("ld|") or k == "ld-disconnected" for k in st)
    secret_a = [v for k, v in st.items() if k.startswith("ld|")][0]
    leaked = [r for r in reqs if secret_a in r[1] or secret_a in r[2]]
    assert not leaked, "secret sent before reveal: %r" % leaked[:1]
    assert not [l for l in logs if secret_a in l]

    print("5. bid, liar, reveal, until the end")
    for step in range(80):
        done = True
        for n, pg in pages.items():
            if "win" in pg.inner_text("#g-banner").lower():
                continue
            done = False
            roll = pg.locator("button", has_text="Roll my dice")
            reveal = pg.locator("button", has_text="Reveal my dice")
            liar = pg.locator("button.danger", has_text="LIAR")
            bid = pg.locator("#g-actions button.primary", has_text=re.compile(r"^Bid "))
            if roll.count():
                roll.click(); idle(pg)
            elif bid.count() and pg.locator(".hand .die").count():
                (liar if liar.count() else bid).click(); idle(pg)
            elif reveal.count():
                reveal.click(); idle(pg)
        if done:
            break
        time.sleep(1)
    winners = [n for n, pg in pages.items() if "You win" in pg.inner_text("#g-banner")]
    print("   winner:", winners)
    assert len(winners) == 1
    leaked_after = a.evaluate("Object.keys(localStorage).filter(k => k.startsWith('ld|'))")
    print("   secrets left after the game:", leaked_after)
    a.screenshot(path="/tmp/qa-after/390-finished.png", full_page=True)

    print("6. disconnect via the wallet menu")
    a.click("#me"); a.click("#disconnect")
    a.wait_for_selector("#connect:not(.hidden)")
    a.reload(); a.wait_for_timeout(2500)
    assert a.is_visible("#connect"), "stays disconnected after reload"
    br.close()

bad = [l for l in logs if " error:" in l or " warning:" in l]
print("console errors/warnings:", bad or "none")
print("QA FLOWS PASSED")
