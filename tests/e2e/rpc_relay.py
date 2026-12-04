#!/usr/bin/env python3
"""Local relay to a remote Tendermint RPC, for tools that ignore HTTPS_PROXY."""
import sys, urllib.request
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler

TARGET = sys.argv[1].rstrip("/")
PORT = int(sys.argv[2])


class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _relay(self, body=None):
        req = urllib.request.Request(TARGET + self.path, data=body, method=self.command,
                                     headers={"Content-Type": self.headers.get("Content-Type", "application/json")})
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                data, code = r.read(), r.status
        except urllib.error.HTTPError as e:
            data, code = e.read(), e.code
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        self._relay()

    def do_POST(self):
        self._relay(self.rfile.read(int(self.headers.get("Content-Length", 0))))


ThreadingHTTPServer(("127.0.0.1", PORT), H).serve_forever()
