#!/usr/bin/env python3
"""Serves the web app and a test-only /sign endpoint that signs MsgCalls with
local gnokey keys, standing in for the Adena wallet during UI tests."""
import json, os, re, subprocess, sys
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from functools import partial

WEB = sys.argv[1]
PORT = int(sys.argv[2]) if len(sys.argv) > 2 else 8080
RPC = os.environ.get("RPC", "http://127.0.0.1:26657")
CHAIN = os.environ.get("CHAIN", "dev")
HOME = os.environ.get("GNOHOME", "/tmp/gnohome")


class H(SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_POST(self):
        if self.path != "/sign":
            self.send_error(404)
            return
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        key, msg = body["key"], body["msg"]
        cmd = ["gnokey", "maketx", "call", "-pkgpath", msg["pkg_path"], "-func", msg["func"],
               "-gas-fee", os.environ.get("FEE", "1000000ugnot"), "-gas-wanted", os.environ.get("GAS", "50000000"), "-broadcast",
               "-chainid", CHAIN, "-remote", RPC, "-home", HOME, "-insecure-password-stdin"]
        for a in msg.get("args") or []:
            cmd += ["-args", a]
        if msg.get("send"):
            cmd += ["-send", msg["send"]]
        cmd.append(key)
        p = subprocess.run(cmd, input="pw\n", capture_output=True, text=True)
        out = p.stdout + p.stderr
        if p.returncode == 0 and "OK!" in out:
            res = {"status": "success", "data": {"log": out[-300:]}}
        else:
            m = re.search(r"panic: ([^\n]+)", out) or re.search(r"Exception:\s*\n?\s*([^\n]+)", out)
            res = {"status": "failure", "message": (m.group(1) if m else out[-400:])}
        data = json.dumps(res).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


ThreadingHTTPServer(("127.0.0.1", PORT), partial(H, directory=WEB)).serve_forever()
