#!/usr/bin/env python3
"""Plays a full 3-player game through the web UI (3 browser contexts),
signing with local keys instead of Adena. Takes screenshots along the way."""
import os, re, sys, time, subprocess
from playwright.sync_api import sync_playwright

BASE = os.environ.get("BASE", "http://127.0.0.1:8080/index.html?rpc=http://127.0.0.1:26657&chainId=dev&realm=gno.land/r/tavern/liarsdice&gnoweb=http://127.0.0.1:8888")
SHOTS = sys.argv[1] if len(sys.argv) > 1 else "/tmp/shots"
os.makedirs(SHOTS, exist_ok=True)
CHROME = os.environ.get("CHROME") or None

out = subprocess.run(["gnokey", "list", "-home", "/tmp/gnohome"], capture_output=True, text=True).stdout
ADDR = dict(re.findall(r"\d+\. (\w+) \(local\) - addr: (g1\w+)", out))
NAMES = ["alice", "bob", "carol"]

INIT = """
window.LD_TEST_WALLET = {
  connect: () => Promise.resolve(%r),
  doContract: (req) => fetch('/sign', {method: 'POST', body: JSON.stringify({key: %r, msg: req.messages[0].value})}).then(r => r.json()),
};
"""

errors = []


def shot(page, name, full=True):
    page.screenshot(path=f"{SHOTS}/{name}.png", full_page=full)
    print("  📸", name)


def wait_idle(page):
    page.wait_for_function("!document.body.classList.contains('busy')", timeout=60000)
    time.sleep(0.3)


with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=CHROME, args=["--no-sandbox"])
    pages = {}
    for n in NAMES:
        ctx = browser.new_context(viewport={"width": 1280, "height": 900})
        ctx.add_init_script(INIT % (ADDR[n], n))
        pg = ctx.new_page()
        pg.on("console", lambda m, n=n: errors.append(f"{n}: {m.text}") if m.type == "error" else None)
        pg.on("pageerror", lambda e, n=n: errors.append(f"{n}: {e}"))
        pg.goto(BASE)
        pages[n] = pg
    a, b, c = pages["alice"], pages["bob"], pages["carol"]

    print("Home + create")
    a.wait_for_selector("#create")
    a.wait_for_selector("#me:not(.hidden)")
    shot(a, "01-home")
    a.fill("input[name=name]", "UI test table")
    a.select_option("select[name=maxPlayers]", "3")
    a.select_option("select[name=startDice]", "2")
    a.select_option("select[name=timeoutSec]", "60")
    a.fill("input[name=stake]", "1.5")
    a.click("#create button[type=submit]")
    a.wait_for_url(re.compile(r"#/game/\d+"), timeout=60000)
    gid = int(re.search(r"#/game/(\d+)", a.url).group(1))
    print("  game", gid)
    a.wait_for_selector(".seat")

    print("Join from the lobby list")
    for pg in (b, c):
        pg.goto(BASE + "#/")
        btn = pg.locator("#lists li", has_text=f"#{gid} UI test table").locator("button")
        btn.wait_for(timeout=20000)
        assert "1.5 GNOT" in btn.inner_text(), btn.inner_text()
        btn.click()
        pg.wait_for_url(re.compile(rf"#/game/{gid}$"), timeout=60000)
        wait_idle(pg)
    a.wait_for_function("document.querySelectorAll('.seat').length === 3", timeout=20000)
    shot(a, "02-lobby")

    print("Start")
    a.click("text=Start the game")
    wait_idle(a)

    shots_done = set()
    for step in range(120):
        progressed = False
        for n in NAMES:
            pg = pages[n]
            pg.wait_for_timeout(200)
            banner = pg.inner_text("#g-banner")
            if "wins" in banner or "You win" in banner:
                continue
            roll = pg.locator("button", has_text="Roll my dice")
            reveal = pg.locator("button", has_text="Reveal my dice")
            liar = pg.locator("button.danger", has_text="LIAR")
            bid = pg.locator("#g-actions button.primary", has_text=re.compile(r"^Bid "))
            if roll.count():
                roll.click(); wait_idle(pg); progressed = True
            elif bid.count() and pg.locator(".hand .die").count():
                if "bidding" not in shots_done:
                    pg.wait_for_timeout(900); shot(pg, "03-my-turn-bidding"); shots_done.add("bidding")
                if liar.count():
                    liar.click()
                else:
                    pg.locator(".qty button", has_text="+").click()
                    bid.click()
                wait_idle(pg); progressed = True
            elif reveal.count():
                if "reveal" not in shots_done:
                    shot(pg, "04-reveal"); shots_done.add("reveal")
                reveal.click(); wait_idle(pg); progressed = True
        if all(("win" in pages[n].inner_text("#g-banner").lower()) for n in NAMES):
            break
        if not progressed:
            time.sleep(1.5)
    else:
        raise SystemExit("game did not finish")

    for n in NAMES:
        pages[n].wait_for_timeout(500)
    winner = [n for n in NAMES if "You win" in pages[n].inner_text("#g-banner")]
    print("  winner:", winner)
    assert len(winner) == 1
    shot(pages[winner[0]], "05-finished")
    pages[winner[0]].goto(BASE + "#/")
    pages[winner[0]].wait_for_selector("table.lb")
    shot(pages[winner[0]], "06-home-after")

    # mobile layout
    m = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2)
    m.add_init_script(INIT % (ADDR["bob"], "bob"))
    mp = m.new_page()
    mp.goto(BASE + f"#/game/{gid}")
    mp.wait_for_selector(".round")
    shot(mp, "07-mobile-game")
    mp.goto(BASE + "#/rules")
    mp.wait_for_selector(".prose")
    shot(mp, "08-mobile-rules")
    browser.close()

print("console errors:", errors or "none")
print("UI E2E PASSED")
