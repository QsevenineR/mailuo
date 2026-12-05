const fs=require('node:fs');
const crypto=require('node:crypto');
const initialPath=__dirname+'/initial.gz';
const initial=fs.existsSync(initialPath)?JSON.parse(require('node:zlib').gunzipSync(fs.readFileSync(initialPath))):{};
const hash=x=>crypto.createHash('sha256').update(x).digest('hex').slice(0,16);
function build(topic,prior=null,rank=null){
  const base=prior||initial[topic.id];
  const data=base?JSON.parse(JSON.stringify(base)):{id:topic.id,title:topic.title,materials:{},nodes:[],comments:{},views:[]};
  if(!topic.materials)return data;
  data.history ||= [];
  const previousRound=data.history.length>1;
  const changed=new Set(topic.materials.filter(m=>{
    const old=data.materials[hash(m.url)];
    return !old || old.text!==m.text;
  }).map(m=>hash(m.url)));
  if(data.history.some(r=>r.at===topic.updated))return data;
  const oldNodeIds=new Set(data.nodes.map(n=>n.id));
  const oldSourceIds=new Set(Object.keys(data.materials));
  data.updated=new Date(topic.updated).toISOString();data.summary=topic.summary;
  const ids=topic.materials.map(m=>hash(m.url));
  topic.materials.forEach((m,i)=>{
    const sid=ids[i],old=data.materials[sid]||{};
    data.materials[sid]={...old,...m,kind:m.kind||old.kind||'webpage',metrics:{...old.metrics,...m.metrics},time:data.updated};
    const source=data.materials[sid];
    if(Number(m.time)>0)source.publishedAt=Number(m.time)*1000;
    source.observations=[...(old.observations||[])];
    if(m.metrics&&Object.keys(m.metrics).length)source.observations.push({at:topic.updated,metrics:{...m.metrics}});
    delete source.commentLikes;
    for(const body of m.comments||[]){
      const key=sid+':'+hash(body);
      data.comments[key]=body;
      if(Number.isSafeInteger(m.commentLikes?.[body]))(data.commentLikes||={})[key]=m.commentLikes[body];
    }
  });
  for(const g of topic.groups||[]){
    const keys=g.ids.map(k=>{const [i,j]=k.split(':');const v=topic.materials[i]?.comments?.[j];return v?ids[i]+':'+hash(v):''}).filter(k=>k in data.comments);
    if(keys.length){
      const existing=data.views.find(v=>v.reason===g.reason);
      if(existing)existing.ids=[...new Set([...existing.ids,...keys])];else data.views.push({reason:g.reason,ids:keys});
    }
  }
  data.views=data.views.filter(g=>g.reason!=='其他评论');
  const classified=new Set(data.views.flatMap(v=>v.ids));
  const pending=Object.keys(data.comments).filter(k=>!classified.has(k));
  if(pending.length)data.views.push({reason:'其他评论',ids:pending});
  const dayGroups=new Map();
  for(const f of topic.findings){
    const refs=[...new Set(f.refs.map(i=>ids[i]).filter(Boolean))];
    const explicit=f.date&&f.quote&&refs.some(k=>data.materials[k].text.includes(f.quote))&&/^\d{4}-\d\d-\d\d$/.test(f.date);
    const parts=explicit?f.date.split('-').map(Number):[];
    const dated=explicit&&new RegExp(parts[0]+'[-年./]0?'+parts[1]+'[-月./]0?'+parts[2]+'(?![0-9])').test(f.quote);
    const supported=typeof f.quote==='string' && f.quote.trim().length>=6 && refs.some(k=>data.materials[k].text.includes(f.quote));
    const fact=supported&&typeof f.reason==='string'&&f.reason.trim()&&f.action===true;
    const related=fact&&f.decision==='same_event'&&typeof f.oldQuote==='string'&&f.oldQuote.trim().length>=6&&
      data.nodes.find(n=>n.kind==='reported_event'&&n.id===f.existing&&n.quote?.includes(f.oldQuote));
    if(related){
      related.refs=[...new Set([...related.refs,...refs])];
      related.lastMerge={reason:f.reason,oldQuote:f.oldQuote,newQuote:f.quote,refs};
      continue;
    }
    const isNew=fact&&f.decision==='new_event';
    const nearDate=explicit && refs.some(k=>{
      const m=topic.materials[ids.indexOf(k)];
      if(!m?.time||!m.text.includes(f.quote))return false;
      const elapsed=m.time*1000-Date.parse(f.date+'T00:00:00+08:00');
      return elapsed>=0 && elapsed<60*86400000 && new RegExp('(?<![0-9年])0?'+parts[1]+'月0?'+parts[2]+'日').test(f.quote);
    });
    if(previousRound && !refs.some(k=>changed.has(k)) && !related)continue;
    const identity=hash((dated||nearDate?f.date:'undated:'+f.quote)+f.text);
    const exact=isNew&&data.nodes.find(n=>n.id===identity);
    if(exact){exact.refs=[...new Set([...exact.refs,...refs])];continue}
    if(isNew&&(dated||nearDate)){data.nodes.push({id:hash(f.date+f.text),date:f.date,title:f.text,quote:f.quote,refs,kind:'reported_event',decisionReason:f.reason,dateBasis:dated?'explicit':'month_day_near_source'});continue}
    if(isNew){
      data.nodes.push({id:hash('undated:'+f.quote+f.text),date:'',title:f.text,quote:f.quote,refs,kind:'reported_event',decisionReason:f.reason,dateBasis:'unknown'});
      continue;
    }
    for(const i of f.refs){const m=topic.materials[i];if(!m)continue;
      const day=m.time?new Date(m.time*1000+8*3600000).toISOString().slice(0,10):'';
      if(!dayGroups.has(day))dayGroups.set(day,new Set());dayGroups.get(day).add(ids[i]);
    }
  }
  for(const [day,refs] of dayGroups){
    const existing=data.nodes.find(n=>n.kind==='coverage'&&n.date===day);
    if(existing)existing.refs=[...new Set([...existing.refs,...refs])];
    else data.nodes.push({id:hash('coverage'+day),date:day,title:day?'当日报道与讨论':'日期待核实的材料',kind:'coverage',refs:[...refs],quote:''});
  }
  data.nodes.sort((a,b)=>(a.date||'9999').localeCompare(b.date||'9999'));
  data.history.push({at:topic.updated,rank,newNodes:data.nodes.filter(n=>!oldNodeIds.has(n.id)).map(n=>n.id),
    newSources:ids.filter(s=>!oldSourceIds.has(s)).length,observedSources:ids.length});
  return data;
}
async function restore(entry){
  if(!entry.path)return build(entry);
  const {topics:archive}=await require('./live').storage('GET',undefined,{},entry.path);
  if(archive?.id!==entry.id||!Array.isArray(archive.history))throw Error('Archive revision unavailable');
  // This launch presentation was briefly indexed as coverage of the pay increase.
  // Keep the original observations for auditing, outside the event's comment pool.
  if(entry.id==='26a72cf6f3e566b8'){
    const id=hash('https://www.bilibili.com/video/BV1W7421N7kp/');
    const record=archive.evidence?.records?.[id];
    if(record){
      record.use='排除';
      for(const [key,text] of Object.entries(archive.comments||{})){
        if(!key.startsWith(id+':'))continue;
        (archive.backgroundComments||={})[key]={text,likes:archive.commentLikes?.[key],attitude:archive.attitudes?.[key]};
        delete archive.comments[key];
        if(archive.commentLikes)delete archive.commentLikes[key];
        if(archive.attitudes)delete archive.attitudes[key];
      }
      if(archive.discussionDigest?.refs?.some(k=>k.startsWith(id+':')))delete archive.discussionDigest;
    }
  }
  if(!archive.answers?.length && entry.url){
    const question=/\/question\/(\d+)/.exec(entry.url);
    if(question)archive.answers=Object.entries(archive.materials).filter(([,m])=>m.text&&new URL(m.url).pathname.startsWith('/question/'+question[1]+'/answer/')).map(([id])=>id);
  }
  return archive;
}
const publishers=new Map(Object.entries({
 'www.bjnews.com.cn':'新京报','www.caixin.com':'财新网','www.ithome.com':'IT之家','news.mydrivers.com':'快科技','www.gamersky.com':'游民星空','www.xinhuanet.com':'新华网','www.news.cn':'新华网','www.chinanews.com.cn':'中国新闻网','news.cctv.com':'央视新闻','www.people.com.cn':'人民网','www.thepaper.cn':'澎湃新闻','news.qq.com':'腾讯新闻','finance.sina.com.cn':'新浪财经','www.163.com':'网易','m.163.com':'网易'
}));
function editorialOutlet(m,host){
 const publisher=publishers.get(host);
 return publisher&&!/澎湃号|网易号|企鹅号|头条号|自媒体/.test(m.title)&&!['腾讯新闻','新浪财经','网易','澎湃新闻'].includes(publisher);
}
function popularity(m){
 if(!/^https?:\/\/(?:www\.zhihu\.com\/(?:question\/\d+\/)?answer\/\d+|(?:www\.zhihu\.com|zhuanlan\.zhihu\.com)\/p\/\d+)(?:[/?#]|$)/i.test(m.url))return 0;
 const v=m.metrics?.VoteUpCount||0,h=m.metrics?.ViewCount??m.metrics?.ReadCount??0;
 if(v<3000&&h<300000)return 0;
 return Math.log2(1+v/3000)+Math.log2(1+h/300000);
}
function readingList(t,n){
 const groups={zhihu:[],external:[]};
 for(const id of new Set([...n.refs,...(t.readingMatches?.[n.id]||[])])){
  const m=t.materials[id];if(!m||m.kind==='video')continue;
  let u;try{u=new URL(m.url)}catch{continue}
  if(!['http:','https:'].includes(u.protocol))continue;
  const host=u.hostname,inside=/(^|\.)zhihu\.com$/.test(host);
  const gov=host.endsWith('.gov.cn'),publisher=publishers.get(host);
  const outlet=editorialOutlet(m,host);
  const level=Number(m.authority)||0;
  if(level===1||level<3&&!gov&&!outlet)continue;
  if(inside&&!popularity(m))continue;
  const label=inside?(m.author||'知乎'):publisher||host;
  const info=[inside?label:'来源：'+label];
  if(!inside&&m.author&&m.author!==label)info.push('署名：'+m.author);
  if(level>=3)info.push('平台权威等级 '+level+'/4');
  else info.push(gov?'政府网站':'媒体刊载');
  if(inside){
   const metrics=m.metrics||{};
   if(Number.isFinite(metrics.VoteUpCount))info.push(metrics.VoteUpCount+' 赞同');
   const views=metrics.ViewCount??metrics.ReadCount;if(Number.isFinite(views))info.push(views+' 浏览');
  }
  groups[inside?'zhihu':'external'].push({id,info:info.join(' · '),priority:inside?popularity(m):level+(gov?5:0)});
 }
 for(const rows of Object.values(groups))rows.sort((a,b)=>b.priority-a.priority||a.id.localeCompare(b.id));
 return groups;
}
function shortIntro(t){
 const sentences=(t.summary||'').match(/[^。！？]+[。！？]?/g)||[];
 const picked=[];
 for(const sentence of sentences.slice(0,2)){if(picked.join('').length+sentence.length>72)break;picked.push(sentence)}
 if(picked.length)return picked.join('');
 const clauses=(sentences[0]||'').split(/[，；。]/);let line='';
 for(const c of clauses){if(line.length+c.length+1>70)break;line+=(line?'，':'')+c}
 return (line||t.nodes.find(n=>n.quote&&n.quote.length<=70)?.quote||t.nodes[0]?.title||'').replace(/[。！？]$/,'')+'。';
}
function peerRanks(view){
 const groups=new Map(),scores={};
 for(const [id,r] of Object.entries(view.evidence?.records||{})){
   const m=view.materials[id];if(!m||r.use==='排除')continue;
   const host=new URL(m.url).hostname;
   const platform=host==='zhihu.com'||host.endsWith('.zhihu.com')?'zhihu':host;
   const kind=m.kind==='video'?'video':/\/answer\//.test(m.url)?'answer':'article';
   const group=platform+'/'+kind;
   if(!groups.has(group))groups.set(group,[]);
   groups.get(group).push([id,m.metrics||{}]);
 }
 for(const rows of groups.values()){
   const signals=[['VoteUpCount',2],['LikeCount',2],['ViewCount',1],['CommentCount',1]];
   const totals=new Map(rows.map(([id])=>[id,{sum:0,weight:0}]));
   for(const [key,weight] of signals){
     const values=rows.map(([,m])=>m[key]??(key==='ViewCount'?m.ReadCount:undefined)).filter(v=>Number.isFinite(v)&&v>=0);
     if(values.length<2)continue;
     for(const [id,m] of rows){
       const v=m[key]??(key==='ViewCount'?m.ReadCount:undefined);if(!Number.isFinite(v)||v<0)continue;
       const lower=values.filter(x=>x<v).length,ties=values.filter(x=>x===v).length;
       const rank=(lower+(ties-1)/2+1)/(values.length+1);
       const total=totals.get(id);total.sum+=weight*rank;total.weight+=weight;
     }
   }
   for(const [id,t] of totals)scores[id]=t.weight?t.sum/t.weight:0.5;
 }
 return scores;
}
function nodeLabels(n){
  const type=({brief:'事件概览',phase:'关键阶段',coverage:'报道汇总'})[n.kind]||'事件进展';
  const title=String(n.title||'').trim(),date=String(n.date||'').trim();
  const different=value=>value&&value!==title;
  const timeline=date||(n.kind==='brief'?type:'日期待核实');
  return {
    timeline:different(timeline)?timeline:'',
    detail:[...new Set([date,type])].filter(different).join(' · '),
    option:[...new Set([date,title])].filter(Boolean).join(' · ')
  };
}
async function load(id,raw=false){
  const {topics}=await require('./live').storage('GET');
  const catalog=new Map([...Object.values(initial),...topics].map(t=>[t.id,{id:t.id,title:t.title,updated:t.updated}]));
  const chosen=id||Object.keys(initial)[0]||topics[0]?.id;
  const topic=topics.find(t=>t.id===chosen)||initial[chosen];
  const archive=topic?(topics.includes(topic)?await restore(topic):topic):null;
  if(archive&&!raw){
    const view=await require('./phases').apply(archive);
    const {topics:board}=await require('./live').storage('GET',undefined,{},'/mailuo/live/board.json');
    const current=board.board?.find(b=>b.id===chosen);
    view.appearances=board.appearances?.[chosen]||(current?[{at:board.sampled,rank:current.rank}]:[]);
    view.intro=shortIntro(view);
    for(const [id,r] of Object.entries(view.evidence?.records||{})){
      r.section=r.use==='排除'||!view.materials[id]?'excluded':r.use==='评论出处'?'discussions':view.materials[id].kind==='video'?'videos':'reading';
    }
    const ranks=peerRanks(view);
    view.peerRanks=ranks;
    if(view.evidence&&!view.evidence.nodeLinks){
      const saved=await require('./live').storage('GET',undefined,{},require('./evidence').linksPath(view)).catch(()=>null);
      if(saved&&!Array.isArray(saved.topics))view.evidence.nodeLinks=saved.topics;
    }
    for(const n of view.nodes){
      n.labels=nodeLabels(n);
      n.reading=readingList(view,n);
      const scoped=require('./node-coverage').inventory(view,n,view.nodes);
      Object.assign(n,scoped);
      n.suggestions=require('./node-coverage').suggestions(view,n,n.sourceIds);
      if(!view.evidence)continue;
      const scope=new Set(n.sourceIds);
      const rows=Object.entries(view.evidence.records).filter(([id,r])=>scope.has(id)&&r.section==='reading'&&r.use!=='研究背景');
      rows.sort(([a],[b])=>(ranks[b]-ranks[a])||a.localeCompare(b));
      const seen=new Set(),inside=[],outside=[];
      for(const [id,r] of rows){
        const key=view.materials[id].text?.replace(/\s+/g,'').slice(0,160)||id;
        if(seen.has(key))continue;seen.add(key);
        (r.origin.startsWith('知乎')?inside:outside).push(id);
      }
      n.featured=[...inside.slice(0,7),...outside.slice(0,3)];
      n.featured.push(...[...inside.slice(7),...outside.slice(3)].slice(0,10-n.featured.length));
    }
    return {catalog:[...catalog.values()],topic:view};
  }
  return {catalog:[...catalog.values()],topic:archive};
}
const day=86400000;
function profile(t){
  return {id:t.id,title:t.title,search:t.title+' '+(t.summary||'').slice(0,200)};
}
async function discover(){
  const {topics}=await require('./live').storage('GET');
  const now=Date.now();
  const entries=new Map([...Object.values(initial),...topics].map(t=>[t.id,t]));
  const {topics:snapshot}=await require('./live').storage('GET',undefined,{},'/mailuo/live/board.json');
  const ranks=new Map((snapshot.board||[]).map(b=>[b.id,b.rank]));
  const recent=now-snapshot.sampled<3*day;
  const active=[...entries.values()].filter(t=>{
    const updated=typeof t.updated==='number'?t.updated:Date.parse(t.updated);
    const last=Math.max(snapshot?.lastSeen?.[t.id]||t.seen||0,t.lastActivity||updated||0);
    return (recent&&ranks.has(t.id))||now-last<3*day;
  });
  const live=require('./live');
  const {topics:samples}=await live.storage('GET',undefined,{},live.samplePath);
  const catalog=active.map(t=>{
    const p=t.profile||profile(t);
    const score=samples[t.id]?.score;
    const heat=score&&now-score.at<=3*day?score.heat:null;
    const rank=ranks.get(t.id)||null;
    const historical=snapshot.lastRanks?.[t.id]||snapshot.appearances?.[t.id]?.at(-1);
    return {id:p.id,title:p.title,search:p.search,rank,rankAt:rank?snapshot.sampled:null,previousRank:rank?null:historical?.rank||null,previousRankAt:rank?null:historical?.at||null,heat};
  });
  return catalog.sort((a,b)=>(b.heat??-1)-(a.heat??-1)||a.id.localeCompare(b.id));
}
module.exports={editorialOutlet,popularity,peerRanks,load,build,restore,profile,discover};
