"""Build distinct publisher events and dated coverage with attributable evidence."""
import hashlib
import json
import re
import urllib.request
from collections import defaultdict
from datetime import date, datetime
from events import reported_events
from urllib.parse import urlsplit

DATE = re.compile(r"(?<!\d)(20\d\d)[./年-](\d{1,2})[./月-](\d{1,2})(?!\d)")


def discover_primary(job, topic):
    query=topic+" 官方公告 原文"
    payload,stamp=job.call(["search","global","--query",query,"--count","10"])
    candidates=[dict(title=item.get("Title"),url=item.get("Url"))
                for item in payload["Data"].get("Items",[]) if item.get("Url")]
    return dict(query=query,observed=stamp,candidates=candidates)


def primary_document(job, url, kind="primary"):
    key = hashlib.sha256((kind+":" + url).encode()).hexdigest()
    row = job.db.execute("SELECT payload,observed FROM calls WHERE run=? AND key=?", (job.run,key)).fetchone()
    if row:
        return json.loads(row[0]),row[1]
    if urlsplit(url).scheme != "https":
        raise ValueError("Primary documents require an HTTPS URL")
    with urllib.request.urlopen(url, timeout=30) as response:
        raw = response.read(2_000_001)
    if len(raw)>2_000_000:
        raise ValueError("Primary document exceeds 2 MB")
    doc = raw.decode("utf-8-sig")
    stamp = datetime.now().astimezone().isoformat(timespec="seconds")
    with job.db:
        job.db.execute("INSERT INTO calls VALUES(?,?,?,?,?,?)",
                       (job.run,key,json.dumps([url]),json.dumps(doc),stamp,kind))
    return doc,stamp


def build_nodes(job, topic, sources, ordered, urls, tz):
    nodes = []
    for url in urls:
        doc,stamp = primary_document(job,url)
        sid = hashlib.sha256(url.encode()).hexdigest()[:16]
        lines = []
        for line in doc.splitlines():
            match = DATE.search(line)
            if match:
                try:
                    day = date(*map(int,match.groups())).isoformat()
                except ValueError:
                    continue
                lines.append((day,line.strip()))
        entries = []
        for start in range(0,len(lines),24):
            batch = lines[start:start+24]
            def valid(o):
                return isinstance(o["events"],list) and all(type(e["i"]) is int and 0<=e["i"]<len(batch) and isinstance(e["title"],str) and e["title"].strip() for e in o["events"])
            result = job.model('选择与主题有直接关系的官方更新，包括报道窗口之前的相关技术进展。中英文实体名应对应识别，相关更新无需与新闻标题描述完全相同。相同条目仅一次，中文标题准确翻译，只使用该行明示的动作。返回 {"events":[{"i":0,"title":"..."}]}，允许空数组',
                               {"topic":topic,"lines":list(enumerate(line[:850] for _,line in batch))},valid)
            for event in result["events"]:
                day,quote = batch[event["i"]]
                if (day,quote) in entries:
                    continue
                entries.append((day,quote))
                headline=DATE.split(quote,maxsplit=1)[-1].lstrip(" ]】*：:—-") or quote
                nodes.append(dict(title=headline,date=day,dateBasis="publisher_entry",
                                  kind="publisher_event",sources=[sid],evidence=[dict(id=sid,quote=quote)]))
        if entries:
            sources[sid]=dict(id=sid,url=url,title=doc.splitlines()[0].strip("# "),excerpt="\n".join(q for _,q in entries),
                              mediaKind="webpage",channel="primary",observed=stamp,created=None,edited=None,metrics={},comments=[])
            if sid not in ordered:
                ordered.append(sid)
    publisher_nodes=nodes.copy()
    daily=defaultdict(list)
    for sid in ordered:
        s=sources[sid]
        time=s.get("created") or s.get("edited")
        if time and s["channel"]!="primary":
            daily[datetime.fromtimestamp(time,tz).date().isoformat()].append(sid)
    for day,ids in sorted(daily.items()):
        groups=defaultdict(list)
        evidence=[]
        for start in range(0,len(ids),16):
            batch=ids[start:start+16]
            rows=[(i,sources[s]["title"],sources[s]["excerpt"][:260]) for i,s in enumerate(batch)]
            roles=("report","analysis","discussion")
            def valid(o):
                return isinstance(o["items"],list) and all(type(i) is int and role in roles for i,role in o["items"]) and len({i for i,_ in o["items"]})==len(o["items"])
            result=job.model('围绕指定事件筛选报道、技术解读和社区讨论。摘要只是顺带提及、针对另一条新闻或无法判断的请略去。按主要用途为每项选一个角色 report/analysis/discussion。输出 {"items":[[序号,"角色"]]}',
                             {"topic":topic,"rows":rows},valid)
            for i,role in result["items"]:
                if not 0<=i<len(batch):
                    continue
                sid=batch[i]
                groups[role].append(sid)
                evidence.append(dict(id=sid,timeBasis="created" if sources[sid]["created"] else "edited"))
        if evidence:
            nodes.append(dict(title=topic+"：当日相关报道与讨论",date=day,dateBasis="source_record_time",
                              kind="coverage",sources=[e["id"] for e in evidence],sourceRoles=dict(groups),evidence=evidence))
    for node in publisher_nodes:
        node["sourceRoles"]={"primary":node["sources"].copy()}
        for coverage in (n for n in nodes if n["kind"]=="coverage" and n["date"]>=node["date"]):
            roles={sid:role for role,ids in coverage["sourceRoles"].items() for sid in ids}
            ids=coverage["sources"]
            for start in range(0,len(ids),16):
                batch=ids[start:start+16]
                rows=[(i,sources[s]["title"],sources[s]["excerpt"][:320]) for i,s in enumerate(batch)]
                def supported(o):
                    return isinstance(o["ids"],list) and all(type(i) is int and 0<=i<len(batch) for i in o["ids"])
                result=job.model('找直接报道、讨论或解释这项具体技术或事件进展的材料，要求摘要明确涉及该行动或同一项具体优化。仅同一公司或同一产品不够。允许空数组，返回 {"ids":[序号]}',
                                 {"event":node["evidence"][0]["quote"],"rows":rows},supported)
                for i in dict.fromkeys(result["ids"]):
                    sid=batch[i]
                    node["sourceRoles"].setdefault(roles[sid],[]).append(sid)
                    node["sources"].append(sid)
    nodes.extend(reported_events(job,topic,sources,[n for n in nodes if n['kind']=='coverage'],tz))
    return nodes
