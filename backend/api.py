"""Read-only API for completed collection runs. Start with python backend/api.py."""
import json
import re
import sqlite3
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

DATABASE = Path(__file__).parent / "data/archive.sqlite3"


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        path = urlsplit(self.path).path.rstrip("/")
        with sqlite3.connect(DATABASE.as_uri()+"?mode=ro", uri=True) as db:
            if path == "/v1/archives":
                rows = db.execute("SELECT id,topic,start,end FROM runs WHERE archive IS NOT NULL ORDER BY rowid DESC")
                payload = [dict(zip(("id","topic","start","end"),row)) for row in rows]
            elif re.fullmatch(r"/v1/sources/[0-9a-f]{16}/observations",path):
                sid=path.split("/")[3]
                payload=[]
                rows=db.execute("SELECT id,archive FROM runs WHERE archive IS NOT NULL ORDER BY rowid")
                for run,encoded in rows:
                    for source in json.loads(encoded)["sources"]:
                        if source["id"]==sid:
                            payload.append(dict(run=run,url=source["url"],observed=source["observed"],
                                                metrics=source["metrics"]))
                if not payload:
                    return self.send_error(404)
            else:
                match = re.fullmatch(r"/v1/archives/([0-9a-f]{32})(?:/nodes/(\d{1,6}))?",path)
                if not match:
                    return self.send_error(404)
                row = db.execute("SELECT archive FROM runs WHERE id=? AND archive IS NOT NULL",(match[1],)).fetchone()
                if not row:
                    return self.send_error(404)
                payload = json.loads(row[0])
                if match[2] is not None:
                    index=int(match[2])
                    if index >= len(payload["nodes"]):
                        return self.send_error(404)
                    node=payload["nodes"][index]
                    ids=set(node["sources"])
                    comments={k:v for k,v in payload["comments"].items() if k.split(":")[0] in ids}
                    views=[]
                    for group in payload["views"]:
                        subset=[key for key in group["ids"] if key in comments]
                        if subset:
                            views.append(dict(reason=group["reason"],ids=subset))
                    payload=dict(node=node,sources=[s for s in payload["sources"] if s["id"] in ids],
                                 comments=comments,views=views)
        data=json.dumps(payload,ensure_ascii=False).encode()
        self.send_response(200)
        self.send_header("Content-Type","application/json; charset=utf-8")
        self.send_header("Content-Length",str(len(data)))
        self.end_headers()
        self.wfile.write(data)


if __name__=="__main__":
    if not DATABASE.exists():
        raise SystemExit("Run collect.py first")
    ThreadingHTTPServer(("127.0.0.1",8766),Handler).serve_forever()
