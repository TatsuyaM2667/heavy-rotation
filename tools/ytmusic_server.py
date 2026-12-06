"""Local helper for YouTube Music login + history (YouTube has no official history API).

Uses the unofficial ytmusicapi with Google's TV-device OAuth flow. Runs on 127.0.0.1 only;
Vite proxies /yt/* here (see vite.config.js), so the client secret never reaches the browser.
Needs YTMUSIC_CLIENT_ID / YTMUSIC_CLIENT_SECRET in .env (a Google Cloud OAuth client of type
"TVs and Limited Input devices" with YouTube Data API v3 enabled).
"""
import json, os, threading, time
from urllib.parse import parse_qs, urlparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from ytmusicapi import YTMusic
from ytmusicapi.auth.oauth import OAuthCredentials, RefreshingToken

ROOT = Path(__file__).resolve().parent.parent
TOKEN = ROOT / ".ytmusic-oauth.json"  # gitignored; holds the refresh token


def env():
    vals = dict(os.environ)
    if (ROOT / ".env").exists():
        for line in (ROOT / ".env").read_text().splitlines():
            if "=" in line and not line.lstrip().startswith("#"):
                k, v = line.split("=", 1)
                vals.setdefault(k.strip(), v.strip())
    return vals


E = env()
CREDS = (OAuthCredentials(E["YTMUSIC_CLIENT_ID"], E["YTMUSIC_CLIENT_SECRET"])
         if E.get("YTMUSIC_CLIENT_ID") and E.get("YTMUSIC_CLIENT_SECRET") else None)
pending = {}  # the device code the user is currently entering, if any
public = None  # unauthenticated client: video search needs no login or keys


def search_videos(q):
    global public
    public = public or YTMusic(language="ja", location="JP")
    return [{
        "id": r.get("videoId"), "title": r.get("title") or "", "type": r.get("videoType"),
        "artists": [a["name"] for a in r.get("artists") or []], "duration": r.get("duration_seconds") or 0,
    } for r in public.search(q, filter="videos", limit=10) if r.get("videoId")]


def poll(code):
    """Wait for the user to finish entering the code on google.com/device, then store the token."""
    deadline = time.time() + int(code.get("expires_in", 1800))
    while time.time() < deadline and pending.get("device_code") == code["device_code"]:
        time.sleep(int(code.get("interval", 5)))
        try:
            token = CREDS.token_from_code(code["device_code"])
        except Exception:
            continue  # network hiccup: try again at the next interval
        if "access_token" in token:
            # same construction as ytmusicapi's own prompt_for_token
            ref = RefreshingToken(
                credentials=CREDS, access_token=token["access_token"], refresh_token=token["refresh_token"],
                scope=token["scope"], token_type=token["token_type"],
                expires_in=token.get("refresh_token_expires_in", token["expires_in"]),
            )
            ref.update(token)
            ref.store_token(str(TOKEN))
            pending.clear()
            return
        if token.get("error") not in ("authorization_pending", "slow_down"):
            pending.clear()  # denied or expired
            return


class Handler(BaseHTTPRequestHandler):
    def send(self, status, body):
        data = json.dumps(body, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        url = urlparse(self.path)
        if url.path == "/yt/videos":
            q = parse_qs(url.query).get("q", [""])[0].strip()
            if not q:
                return self.send(400, {"error": "q がありません"})
            try:
                return self.send(200, search_videos(q))
            except Exception as e:
                return self.send(502, {"error": f"YouTube で動画を検索できませんでした（{e}）"})
        if self.path == "/yt/status":
            return self.send(200, {
                "configured": CREDS is not None, "linked": TOKEN.exists(),
                "pending": {k: pending[k] for k in ("user_code", "verification_url")} if pending else None,
            })
        if self.path == "/yt/history":
            if not TOKEN.exists():
                return self.send(401, {"error": "YouTube Music にログインしていません"})
            try:
                items = YTMusic(str(TOKEN), oauth_credentials=CREDS).get_history()
            except Exception as e:  # expired/revoked token or a YouTube-side change
                return self.send(502, {"error": f"YouTube Music から取得できませんでした（{e}）"})
            return self.send(200, [{
                "id": i.get("videoId"), "title": i.get("title"),
                "artist": ", ".join(a["name"] for a in i.get("artists") or []),
                "art": (i.get("thumbnails") or [{}])[-1].get("url"), "played": i.get("played"),
                "ms": (i.get("duration_seconds") or 0) * 1000,
            } for i in items if i.get("videoId")])
        self.send(404, {"error": "not found"})

    def do_POST(self):
        if self.path == "/yt/login":
            if not CREDS:
                return self.send(400, {"error": ".env に YTMUSIC_CLIENT_ID と YTMUSIC_CLIENT_SECRET がありません"})
            try:
                code = CREDS.get_code()
            except Exception:  # BadOAuthClient: wrong id/secret, or YouTube Data API v3 not enabled
                return self.send(502, {"error": "Google のログインを始められませんでした。.env の YTMUSIC_CLIENT_ID / SECRET と、YouTube Data API v3 が有効になっているかを確認してください。"})
            if "device_code" not in code:
                return self.send(502, {"error": f"Google のログインを始められませんでした（{code.get('error')}）"})
            pending.clear()
            pending.update(code)
            threading.Thread(target=poll, args=(code,), daemon=True).start()
            return self.send(200, {"user_code": code["user_code"], "verification_url": code["verification_url"]})
        if self.path == "/yt/logout":
            pending.clear()
            TOKEN.unlink(missing_ok=True)
            return self.send(200, {})
        self.send(404, {"error": "not found"})

    def log_message(self, *args):
        pass


if __name__ == "__main__":
    port = int(E.get("YTMUSIC_PORT", 5791))
    print(f"YouTube Music helper on http://127.0.0.1:{port}")
    ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()
