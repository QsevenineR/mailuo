"""Extract dated actions from source passages and retain their evidence."""
import re
from collections import defaultdict
from datetime import date, datetime

EVENT_DATE = re.compile(r"(?<![\d年])(?:(20\d{2})\s*(?:年|[./-])\s*)?(\d{1,2})\s*(?:月|[./-])\s*(\d{1,2})(?:日|号)?(?![\d.])")


def passages(source, tz):
    timestamp = source.get("created") or source.get("edited")
    if not timestamp:
        return
    observed = datetime.fromtimestamp(timestamp, tz).date()
    for sentence in re.split(r"[。！？\n]", source["excerpt"]):
        sentence = sentence.strip()
        matches = list(EVENT_DATE.finditer(sentence))
        for i, match in enumerate(matches):
            year, month, day = match.groups()
            if not year and "月" not in match[0]:
                continue
            end = matches[i+1].start() if i+1 < len(matches) else len(sentence)
            quote = sentence[match.start():end].strip("，、；; ")
            if len(quote) < len(match[0])+6:
                continue
            try:
                d = date(int(year or observed.year),int(month),int(day))
                if not year and d > observed:
                    d = d.replace(year=d.year-1)
            except ValueError:
                continue
            if d>observed or (not year and (observed-d).days>60):
                continue
            yield d.isoformat(), quote[:250], "explicit" if year else "month_day_near_source"


def reported_events(job, topic, sources, coverage, tz):
    by_day = defaultdict(list)
    roles = {sid:role for node in coverage for role,ids in node["sourceRoles"].items() for sid in ids}
    for sid in roles:
        for day,quote,basis in passages(sources[sid],tz):
            by_day[day].append((sid,quote,basis))
    nodes=[]
    for day,items in sorted(by_day.items()):
        events=[]
        # Reuse the day's existing headings when later batches describe the same action.
        for start in range(0,len(items),24):
            batch=items[start:start+24]
            rows=[(i,row[1]) for i,row in enumerate(batch)]
            def valid(o):
                return isinstance(o["events"],list) and all(isinstance(e["title"],str) and e["title"].strip()
                    and type(e["previous"]) is int and -1<=e["previous"]<len(events)
                    and isinstance(e["rows"],list) and e["rows"]
                    and all(type(i) is int and 0<=i<len(batch) for i in e["rows"]) for e in o["events"])
            result=job.model('依据带日期原句找专题在该日实际发生的具体行动。略去电头、仅报道日期、计划、无关背景和无法确定动作日期的句子。保留主体和动作。同一行动合并；沿用既有行动时previous填既有序号，新行动填-1。rows仅列直接证明该日该行动的句子序号。输出 {"events":[{"title":"简短中文事实","previous":-1,"rows":[0]}]}，允许空数组',
                             {"topic":topic,"date":day,"previous":[n["title"] for n in events],"rows":rows},valid)
            for event in result["events"]:
                if event["previous"]>=0:
                    node=events[event["previous"]]
                else:
                    node=next((n for n in events if n["title"]==event["title"]),None)
                    if node is None:
                        node=dict(title=event["title"],date=day,dateBasis="reported_action",kind="reported_event",
                                  sources=[],sourceRoles={},evidence=[])
                        events.append(node)
                for i in dict.fromkeys(event["rows"]):
                    sid,quote,basis=batch[i]
                    evidence=dict(id=sid,quote=quote,timeBasis=basis)
                    if evidence not in node["evidence"]:
                        node["evidence"].append(evidence)
                    if sid not in node["sources"]:
                        node["sources"].append(sid)
                        node["sourceRoles"].setdefault(roles[sid],[]).append(sid)
        nodes.extend(events)
    return nodes
