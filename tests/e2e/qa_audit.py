#!/usr/bin/env python3
"""QA audit of the web app: screenshots at several widths + automated checks."""
import json, os, re, sys, subprocess, hashlib
from playwright.sync_api import sync_playwright

OUT = sys.argv[1]
GAME = int(open("/tmp/qa_game").read().split()[1])
os.makedirs(OUT, exist_ok=True)
ORIGIN = "http://127.0.0.1:8080"
REALM = "gno.land/r/g1hjjn0nfavfc669syed24yh2wwqvdqz0drqdne4/liarsdice"
BASE = ORIGIN + "/test01/?rpc=http://127.0.0.1:26658"
CHROME = os.environ.get("CHROME") or None
out = subprocess.run(["gnokey", "list", "-home", "/tmp/gnohome"], capture_output=True, text=True).stdout
ADDR = dict(re.findall(r"\d+\. (\w+) \(local\) - addr: (g1\w+)", out))
BOB = ADDR["bob"]
SECRET = f"qa-secret-bob-{GAME}-1"

WALLET = """
window.LD_TEST_WALLET = {
  connect: () => Promise.resolve(%r),
  doContract: (req) => fetch('/sign', {method: 'POST', body: JSON.stringify({key: 'bob', msg: req.messages[0].value})}).then(r => r.json()),
};
try { localStorage.setItem(%r, %r); } catch (e) {}
""" % (BOB, f"ld|{REALM}|{GAME}|1|{BOB}", SECRET)

CHECKS = r"""
() => {
  const vw = window.innerWidth;
  const res = {};
  res.scrollWidth = document.documentElement.scrollWidth;
  res.vw = vw;
  res.overflow = [];
  document.querySelectorAll('body *').forEach(e => {
    const r = e.getBoundingClientRect();
    if (r.width && (r.right > vw + 1 || r.left < -1) && getComputedStyle(e).position !== 'fixed')
      res.overflow.push(e.tagName + '.' + e.className + ' ' + Math.round(r.left) + '..' + Math.round(r.right));
  });
  res.overflow = res.overflow.slice(0, 8);
  res.h1 = document.querySelectorAll('h1').length;
  res.headings = [...document.querySelectorAll('h1,h2,h3,h4')].map(h => h.tagName + ':' + h.textContent.trim().slice(0, 30));
  // small text
  const small = new Map();
  document.querySelectorAll('body *').forEach(e => {
    const t = [...e.childNodes].filter(n => n.nodeType === 3 && n.textContent.trim()).map(n => n.textContent.trim()).join(' ');
    if (!t) return;
    const r = e.getBoundingClientRect(); if (!r.width) return;
    const fs = parseFloat(getComputedStyle(e).fontSize);
    if (fs < 16) { const k = e.tagName + '.' + (e.className || '') + ' ' + fs + 'px'; small.set(k, (small.get(k) || '') || t.slice(0, 30)); }
  });
  res.smallText = [...small.entries()].slice(0, 25).map(([k, v]) => k + ' "' + v + '"');
  // tap targets
  res.smallTargets = [];
  document.querySelectorAll('a, button, input, select, summary').forEach(e => {
    const r = e.getBoundingClientRect();
    if (!r.width) return;
    if (r.width < 44 || r.height < 44) res.smallTargets.push(e.tagName + ' "' + (e.textContent || e.name || '').trim().slice(0, 20) + '" ' + Math.round(r.width) + 'x' + Math.round(r.height));
  });
  res.smallTargets = res.smallTargets.slice(0, 30);
  // contrast
  function parse(c) { const m = c.match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(',').map(Number); return {r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1}; }
  function lum(c) { return [c.r, c.g, c.b].map(v => { v /= 255; return v <= .03928 ? v / 12.92 : Math.pow((v + .055) / 1.055, 2.4); }).reduce((a, v, i) => a + v * [.2126, .7152, .0722][i], 0); }
  function bgOf(e) {
    while (e) {
      const s = getComputedStyle(e);
      const bi = s.backgroundImage;
      if (bi && bi.includes('gradient')) {
        const cols = [...bi.matchAll(/rgba?\([^)]+\)/g)].map(m => parse(m[0])).filter(c => c.a > .5);
        if (cols.length) return cols[cols.length - 1];
      }
      const c = parse(s.backgroundColor);
      if (c && c.a > .5) return c;
      e = e.parentElement;
    }
    return {r: 27, g: 18, b: 12, a: 1};
  }
  const low = new Map();
  document.querySelectorAll('body *').forEach(e => {
    const t = [...e.childNodes].filter(n => n.nodeType === 3 && n.textContent.trim()).map(n => n.textContent.trim()).join(' ');
    if (!t) return;
    const r = e.getBoundingClientRect(); if (!r.width) return;
    const s = getComputedStyle(e);
    if (s.visibility === 'hidden' || parseFloat(s.opacity) < .5) return;
    const fg = parse(s.color), bg = bgOf(e);
    const L1 = lum(fg), L2 = lum(bg);
    const ratio = (Math.max(L1, L2) + .05) / (Math.min(L1, L2) + .05);
    const fs = parseFloat(s.fontSize), bold = parseInt(s.fontWeight) >= 700;
    const need = (fs >= 24 || (bold && fs >= 18.66)) ? 3 : 4.5;
    if (ratio < need) low.set(e.tagName + '.' + e.className, ratio.toFixed(2) + ' "' + t.slice(0, 25) + '"');
  });
  res.lowContrast = [...low.entries()].slice(0, 20).map(([k, v]) => k + ' ' + v);
  res.links = [...document.querySelectorAll('a[href]')].map(a => a.getAttribute('href'));
  res.imgsNoAlt = [...document.querySelectorAll('img:not([alt])')].length;
  res.unnamedButtons = [...document.querySelectorAll('button')].filter(b => !(b.textContent.trim() || b.getAttribute('aria-label') || b.title)).length;
  res.bodyText = document.querySelector('main').innerText.slice(0, 200).replace(/\s+/g, ' ');
  return res;
}
"""

report = {}
with sync_playwright() as p:
    br = p.chromium.launch(executable_path=CHROME, args=["--no-sandbox"])
    cases = [
        ("home", "#/", True), ("rules", "#/rules", True), ("game", f"#/game/{GAME}", True),
        ("game-visitor", f"#/game/{GAME}", False), ("unknown", "#/nope", False), ("home-nowallet", "#/", False),
    ]
    for w in [375, 390, 430, 768, 1280]:
        for name, route, withWallet in cases:
            if w in (390, 430) and name not in ("home", "game"):
                continue
            ctx = br.new_context(viewport={"width": w, "height": 844 if w < 700 else 1000},
                                 device_scale_factor=1, is_mobile=w < 700, has_touch=w < 700)
            if withWallet:
                ctx.add_init_script(WALLET)
            pg = ctx.new_page()
            msgs = []
            pg.on("console", lambda m: msgs.append(f"{m.type}: {m.text}") if m.type in ("error", "warning") else None)
            pg.on("pageerror", lambda e: msgs.append(f"pageerror: {e}"))
            pg.goto(BASE + route)
            pg.wait_for_timeout(4500)
            pg.screenshot(path=f"{OUT}/{w}-{name}.png", full_page=True)
            r = pg.evaluate(CHECKS)
            r["console"] = msgs
            r["title"] = pg.title()
            report[f"{w}-{name}"] = r
            ctx.close()
    # RPC down
    ctx = br.new_context(viewport={"width": 390, "height": 844})
    pg = ctx.new_page()
    msgs = []
    pg.on("console", lambda m: msgs.append(f"{m.type}: {m.text}") if m.type in ("error", "warning") else None)
    pg.goto(ORIGIN + "/test01/?rpc=http://127.0.0.1:59999#/game/1")
    pg.wait_for_timeout(5000)
    pg.screenshot(path=f"{OUT}/390-rpc-down-game.png", full_page=True)
    report["rpc-down-game"] = {"text": pg.inner_text("main")[:300], "console": msgs}
    pg.goto(ORIGIN + "/test01/?rpc=http://127.0.0.1:59999#/")
    pg.wait_for_timeout(5000)
    pg.screenshot(path=f"{OUT}/390-rpc-down-home.png", full_page=True)
    report["rpc-down-home"] = {"text": pg.inner_text("main")[:300]}
    # head tags
    pg.goto(BASE + "#/")
    report["head"] = pg.evaluate("""() => [...document.head.querySelectorAll('meta,link,title')].map(e => e.outerHTML.slice(0, 140))""")
    report["storage"] = None
    ctx.close()
    br.close()

json.dump(report, open(f"{OUT}/report.json", "w"), indent=1)
for k, v in report.items():
    print("=====", k)
    if isinstance(v, dict):
        for kk in ("vw", "scrollWidth", "h1", "headings", "overflow", "console", "lowContrast", "smallTargets", "smallText", "unnamedButtons", "bodyText", "text", "title"):
            if kk in v and v[kk] not in ([], None, 0, ""):
                val = v[kk]
                if isinstance(val, list) and len(val) > 12:
                    val = val[:12] + [f"... +{len(val)-12}"]
                print(f"  {kk}: {val}")
    else:
        print(" ", v)
