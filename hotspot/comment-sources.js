const {createHash}=require('node:crypto');
const hash=text=>createHash('sha256').update(text).digest('hex').slice(0,16);
const day=86400000;

function provider(material){
  const url=new URL(material.url),path=url.pathname;
  if(url.hostname==='www.bilibili.com'){
    const bv=path.match(/^\/video\/(BV\w{10})\/?$/)?.[1];
    if(bv)return {kind:'bilibili',id:bv};
  }
  if(['www.zhihu.com','zhuanlan.zhihu.com'].includes(url.hostname)){
    const match=path.match(/\/(answer|p|question)\/(\d+)\/?$/);
    if(match)return {kind:{answer:'answers',p:'articles',question:'questions'}[match[1]],id:match[2]};
  }
  if(url.protocol==='https:'&&!url.port&&!url.username&&!url.password&&['www.bjnews.com.cn','www.caixin.com','www.ithome.com','news.mydrivers.com','www.chinanews.com.cn','www.thepaper.cn','www.news.cn'].includes(url.hostname))return {kind:'article',url:url.href};
}
async function json(url){
  const response=await fetch(url,{signal:AbortSignal.timeout(4500),redirect:'error'});
  if(!response.ok)throw Error('http_'+response.status);
  return response.json();
}
function plain(text){
  return String(text||'').replace(/<br\s*\/?>/gi,'\n').replace(/<[^>]*>/g,'').replace(/&nbsp;/g,' ').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&').trim().slice(0,320);
}
async function read(p){
  if(p.kind==='article'){
    const response=await fetch(p.url,{redirect:'error',signal:AbortSignal.timeout(5000)});
    if(!response.ok)throw Error('http_'+response.status);
    const reader=response.body.getReader(),decoder=new TextDecoder();let html='';
    try{while(html.length<600000){const part=await reader.read();if(part.done)break;html+=decoder.decode(part.value,{stream:true})}}finally{await reader.cancel()}
    const rows=[];
    function visit(o){
      if(!o||typeof o!=='object')return;
      if(o['@type']==='Comment'){
        const likes=[].concat(o.interactionStatistic||[]).find(s=>String(s?.interactionType?.['@type']||s?.interactionType).endsWith('LikeAction'));
        rows.push({text:plain(o.text||o.commentText),likes:likes?.userInteractionCount});
      }
      Object.values(o).forEach(visit);
    }
    for(const tag of html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)){
      try{visit(JSON.parse(tag[1]))}catch{}
    }
    if(!rows.length)throw Error('no_published_comment_feed');
    return rows;
  }
  if(p.kind==='bilibili'){
    const video=await json('https://api.bilibili.com/x/web-interface/view?bvid='+p.id);
    if(video.data?.bvid!==p.id||!Number.isSafeInteger(video.data.aid))throw Error('video_unavailable');
    const id=video.data.aid;
    const rows=[],threads=new Map();
    const add=c=>{
      if(String(c?.oid)!==String(id))return;
      rows.push({text:c.content?.message?.trim().slice(0,320),likes:c.like});
    };
    for(let page=1;page<=4;page++){
      let res;try{res=await json('https://api.bilibili.com/x/v2/reply?type=1&sort=2&pn='+page+'&ps=20&oid='+id);if(res.code!==0)throw Error('platform_'+res.code)}catch(e){if(!rows.length)throw e;rows.partial=e.message;break}
      const replies=res.data?.replies||[];
      for(const c of [...(res.data?.hots||[]),...replies]){
        if(String(c.oid)!==String(id))continue;
        add(c);
        for(const child of c.replies||[])add(child);
        const root=c.rpid_str||String(c.rpid);
        if(/^\d+$/.test(root)&&c.rcount>(c.replies?.length||0))threads.set(root,c);
      }
      if(Number.isInteger(res.data?.page?.count)&&page*20>=res.data.page.count){
        rows.endOfRoots=true;break;
      }
      if(!replies.length)break;
    }
    if(threads.size)rows.endOfRoots=false;
    const hottest=[...threads].sort(([,a],[,b])=>b.like-a.like||b.rcount-a.rcount).slice(0,4);
    await Promise.allSettled(hottest.map(async ([root])=>{
      const sub=await json('https://api.bilibili.com/x/v2/reply/reply?type=1&pn=1&ps=20&oid='+id+'&root='+root);
      if(sub.code===0)for(const c of sub.data?.replies||[])if(String(c.root_str||c.root)===root)add(c);
    }));
    return rows;
  }
  const path='/api/v4/comment_v5/'+p.kind+'/'+p.id+'/root_comment';
  let url=new URL(path+'?order_by=score&limit=20','https://www.zhihu.com');const rows=[];
  for(let page=0;page<4;page++){
    let res;try{res=await json(url);if(!Array.isArray(res.data))throw Error('comments_unavailable')}catch(e){if(!rows.length)throw e;rows.partial=e.message;break}
    rows.push(...res.data.map(c=>({text:plain(c.content),likes:c.like_count})));
    if(res.paging?.is_end===true){rows.endOfRoots=true;break}
    if(ranked(rows).length>=20||!res.paging?.next)break;
    const next=new URL(res.paging.next,url);
    if(next.origin!==url.origin||next.pathname!==path||next.href===url.href)break;
    url=next;
  }
  return rows;
}
function ranked(rows){
  const unique=new Map();
  for(const {text,likes} of rows){
    if(!text)continue;
    const known=Number.isSafeInteger(likes)&&likes>=0?likes:null;
    if(!unique.has(text)||(known??-1)>(unique.get(text)??-1))unique.set(text,known);
  }
  return [...unique].sort((a,b)=>(b[1]??-1)-(a[1]??-1));
}
function save(t,id,rows){
  let added=0;
  if(!rows.length)return 0;
  const stored=new Map();
  for(const [key,body] of Object.entries(t.comments))if(key.startsWith(id+':'))stored.set(plain(body),key);
  for(const [body,likes] of ranked(rows)){
    const normalized=plain(body);if(!normalized)continue;
    const key=stored.get(normalized)||id+':'+hash(normalized);
    stored.set(normalized,key);
    if(!Object.hasOwn(t.comments,key))added++;
    t.comments[key]??=normalized;
    if(likes!==null)(t.commentLikes||={})[key]=likes;
  }
  return added;
}
function retain(material,rows){
  const bodies=new Set(material.comments||[]);
  for(const {text,likes} of rows){
    const body=plain(text);if(!body)continue;
    bodies.add(body);
    if(Number.isSafeInteger(likes)&&likes>=0)(material.commentLikes||={})[body]=likes;
  }
  material.comments=[...bodies];
}
// Reconcile each approved parent before the archive and its index pointer are published.
function reconcile(t){
  t.comments||={};
  const ledger={},target=require('./node-coverage').targets.commentsPerSource;
  for(const [id,r] of Object.entries(t.evidence?.records||{})){
    const m=t.materials[id];
    if(!m||['排除','评论出处'].includes(r.use))continue;
    const rows=(m.comments||[]).filter(body=>typeof body==='string').map(body=>({text:body,likes:m.commentLikes?.[body]}));
    save(t,id,rows);
    ledger[id]={count:0,status:t.commentSourceChecks?.[id]?.status||(provider(m)?'queued':'no_public_feed')};
  }
  for(const key of Object.keys(t.comments)){
    const parent=ledger[key.split(':')[0]];if(parent)parent.count++;
  }
  for(const parent of Object.values(ledger))parent.missing=Math.max(0,target-parent.count);
  t.commentIntake=ledger;
  return ledger;
}
// Search exposes selected comments together with their parent item. Only use an
// exact parent match, or another answer to an already verified question.
async function searchComments(t,eligible,now,focused){
  const audit=t.commentSearch||={};
  const exact=new Map(),questions=new Set();
  for(const [id] of eligible){
    const m=t.materials[id],p=provider(m);
    if(!p||!['answers','articles','questions'].includes(p.kind))continue;
    exact.set(p.kind+':'+p.id,id);
    const q=new URL(m.url).pathname.match(/^\/question\/(\d+)(?:\/|$)/)?.[1];
    if(q)questions.add(q);
  }
  if(!exact.size)return [];
  const queries=[...(focused?[]:[t.title]),...eligible.filter(([id])=>['answers','articles'].includes(provider(t.materials[id])?.kind)).sort(([a],[b])=>(t.materials[b].metrics?.CommentCount||0)-(t.materials[a].metrics?.CommentCount||0)).map(([id])=>t.materials[id].title)];
  const selected=[...new Set(queries.map(s=>s?.replace(/\s*[-–]\s*知乎\s*$/,'').trim().slice(0,100)).filter(Boolean))].filter(q=>!audit[q]||now-audit[q].at>(audit[q].status==='ok'?3*day:day)).slice(0,2);
  const results=[];
  for(const query of selected){
    let matched=0,added=0,returned=0,status='ok';
    try{
      const res=await require('./live').zhihu('/api/v1/content/zhihu_search',{Query:query,Count:10});
      for(const item of res.Data?.Items||[]){
        const rows=(item.CommentInfoList||[]).map(c=>({text:plain(c.Content),likes:c.LikeCount??c.VoteUpCount}));
        if(!rows.length||!item.Url)continue;
        const url=new URL(item.Url);if(url.protocol!=='https:'||url.username||url.password||url.port)continue;
        const p=provider({url:url.href});if(!p)continue;
        let id=exact.get(p.kind+':'+p.id);
        if(!id){
          if(focused)continue;
          const q=url.pathname.match(/^\/question\/(\d+)\/answer\/\d+\/?$/)?.[1];
          if(p.kind!=='answers'||!questions.has(q))continue;
          const canonical=url.origin+url.pathname.replace(/\/$/,'');
          id=hash(canonical);
          if(t.evidence?.records?.[id]?.use==='排除')continue;
          t.materials[id]||={url:canonical,title:item.Title||query,text:plain(item.ContentText||item.Summary),kind:'answer',author:item.AuthorName,metrics:{}};
          exact.set(p.kind+':'+p.id,id);
        }
        matched++;returned+=ranked(rows).length;added+=save(t,id,rows);
      }
    }catch(e){status=e.message.slice(0,80)}
    audit[query]={at:now,status,matched,returned,added};results.push(audit[query]);
  }
  return results;
}
function coverage(t){
  const comments=Object.keys(t.comments||{}),bySource=new Map();
  for(const key of comments){
    const id=key.split(':')[0],row=bySource.get(id)||{count:0,measured:0,positive:0};
    row.count++;if(Number.isSafeInteger(t.commentLikes?.[key]))row.measured++;
    if(t.commentLikes?.[key]>0)row.positive++;
    bySource.set(id,row);
  }
  const counts=[...bySource.values()];
  return {comments:comments.length,withLikes:counts.reduce((n,r)=>n+r.measured,0),classified:comments.filter(k=>t.attitudes?.[k]).length,sources:counts.length,sourcesWithTen:counts.filter(r=>r.count>=10).length,sourcesWithTenMeasured:counts.filter(r=>r.measured>=10).length,sourcesWithTenLiked:counts.filter(r=>r.positive>=10).length};
}
async function discoverVideos(t,nodes,now){
  if(!nodes?.length||t.discussionVideoSearch?.version===2&&now-t.discussionVideoSearch.at<3*day)return;
  const materialIds=new Set(Object.values(t.materials).map(m=>provider(m)).filter(p=>p?.kind==='bilibili').map(p=>p.id));
  const seeds=Object.entries(t.evidence?.records||{}).filter(([id,r])=>r.use!=='排除'&&provider(t.materials[id])?.kind==='bilibili').slice(0,3);
  const found=new Set(),q=t.researchPlan?.video||t.title;
  const channels=await Promise.allSettled([
    require('./live').zhihu('/api/v1/content/global_search',{Query:q,Count:20,Filter:'host=="www.bilibili.com"'}).then(r=>(r.Data?.Items||[]).map(i=>provider({url:i.Url})).filter(p=>p?.kind==='bilibili').map(p=>p.id)),
    (async()=>{
      const u=new URL('https://api.bilibili.com/x/web-interface/search/type');
      u.search=new URLSearchParams({search_type:'video',keyword:q});
      const r=await json(u);if(r.code!==0)throw Error('platform_search_unavailable');
      return (r.data?.result||[]).map(v=>v.bvid);
    })(),
    (async()=>{
      const r=await fetch('https://api.deepseek.com/v1/tools/search',{method:'POST',signal:AbortSignal.timeout(12000),headers:{Authorization:'Bearer '+process.env.DEEPSEEK_API_KEY,'Content-Type':'application/json'},body:JSON.stringify({query:(t.title+' site:bilibili.com/video').slice(0,128),count:10,need_content:false})});
      if(!r.ok)throw Error('web_search_'+r.status);
      return ((await r.json()).results||[]).map(i=>provider({url:i.url})).filter(p=>p?.kind==='bilibili').map(p=>p.id);
    })(),
    ...seeds.map(async ([id])=>{
      const bv=provider(t.materials[id]).id;
      const r=await json('https://api.bilibili.com/x/web-interface/archive/related?bvid='+bv);
      if(r.code!==0)throw Error('related_unavailable');
      return (r.data||[]).slice(0,12).map(v=>v.bvid);
    })
  ]);
  for(const c of channels)for(const bv of c.value||[])if(/^BV\w{10}$/.test(bv)&&!materialIds.has(bv))found.add(bv);
  const candidates=[];
  const ids=[...found].slice(0,40);
  for(let i=0;i<ids.length;i+=6){
    await Promise.allSettled(ids.slice(i,i+6).map(async bv=>{
      const {data:m}=await json('https://api.bilibili.com/x/web-interface/view?bvid='+bv);
      if(m?.bvid!==bv||!m.owner?.name||!(m.stat?.reply>=10))return;
      candidates.push({url:'https://www.bilibili.com/video/'+bv+'/',kind:'video',videoId:bv,title:m.title,text:(m.title+'\n'+(m.desc||'')).slice(0,900),author:m.owner.name,cover:(m.pic||'').replace(/^http:/,'https:'),metrics:{CommentCount:m.stat.reply,ViewCount:m.stat.view,LikeCount:m.stat.like}});
    }));
  }
  candidates.sort((a,b)=>b.metrics.CommentCount-a.metrics.CommentCount);
  const direct=new Set(channels.slice(0,3).flatMap(c=>c.value||[]));
  const shortlist=[...candidates.filter(m=>direct.has(m.videoId)),...candidates.filter(m=>!direct.has(m.videoId))].slice(0,24);
  const materials=Object.fromEntries(shortlist.map(m=>[hash(m.url),m]));
  const stats={version:2,at:now,channels:channels.filter(c=>c.status==='fulfilled').length,candidates:ids.length,withDiscussion:candidates.length,reviewed:shortlist.length,accepted:0,linked:0};
  if(Object.keys(materials).length){
    const library=require('./evidence'),subset={...t,materials};
    subset.evidence=await library.review(subset);
    const links=await library.linkNodes(subset,nodes);
    for(const [id,r] of Object.entries(subset.evidence.records)){
      if(r.use==='排除'||r.use==='研究背景'||!Object.values(links).some(map=>map[id]))continue;
      t.materials[id]=materials[id];t.evidence.records[id]=r;stats.accepted++;
      if(Object.values(links).some(map=>map[id]))stats.linked++;
      for(const [node,map] of Object.entries(links))if(map[id]&&t.evidence.nodeLinks)(t.evidence.nodeLinks[node]||={})[id]=map[id];
    }
  }
  t.discussionVideoSearch=stats;return stats;
}
function feedState(t,id){
  const m=t.materials[id],a=t.commentSourceChecks?.[id];
  if(!provider(m))return 'unsupported';
  if(a?.endOfRoots&&a.observedCount===(m.metrics?.CommentCount??null))return 'exhausted';
  if(a?.status==='no_published_comment_feed')return 'no_public_feed';
  if(!a)return 'unchecked';
  return a.status==='ok'?'sampled':'retry';
}
async function collect(t,nodes,focusIds,{skipSearch=false}={}){
  const audit=t.commentSourceChecks||={},now=Date.now();
  let discovery;
  if(!focusIds&&coverage(t).sourcesWithTenLiked<3){
    try{discovery=await discoverVideos(t,nodes,now)}catch(e){discovery={error:e.message.slice(0,80)}}
  }
  const eligible=Object.entries(t.evidence?.records||{}).filter(([id,r])=>r.use!=='排除'&&t.materials[id]&&(!focusIds||focusIds.includes(id)));
  const ledger=reconcile(t);
  const jobs=eligible.map(([id])=>({id,p:provider(t.materials[id])})).filter(j=>j.p);
  const available=jobs.filter(({id})=>feedState(t,id)!=='exhausted');
  const due=available.filter(({id,p})=>!audit[id]||(p.kind==='bilibili'&&audit[id].rankedVersion!==4&&audit[id].status==='ok')||now-audit[id].at>(['http_403','no_published_comment_feed'].includes(audit[id].status)?7*day:audit[id].status==='ok'?3*day:day)).sort((a,b)=>(audit[a.id]?.at||0)-(audit[b.id]?.at||0)||(ledger[b.id]?.missing||0)-(ledger[a.id]?.missing||0));
  const batch=due.slice(0,16);
  for(let i=0;i<batch.length;i+=4){
    await Promise.all(batch.slice(i,i+4).map(async({id,p})=>{
      try{
        const rows=await read(p),picks=ranked(rows);
        const added=save(t,id,rows);
        audit[id]={at:now,status:rows.partial?'partial':'ok',error:rows.partial,rankedVersion:4,endOfRoots:rows.endOfRoots===true&&!rows.partial,observedCount:t.materials[id].metrics?.CommentCount??null,count:picks.length,added,withLikes:picks.filter(([,n])=>n!==null).length};
      }catch(e){audit[id]={at:now,status:e.message.slice(0,60)}}
    }));
  }
  t.commentSourceChecks=audit;
  const search=skipSearch?[]:await searchComments(t,eligible.filter(([id])=>feedState(t,id)!=='exhausted'),now,!!focusIds);
  return {discovery,search,coverage:coverage(t),eligible:eligible.length,supported:jobs.length,attempted:batch.length,remaining:due.length-batch.length,statuses:Object.values(audit).reduce((counts,j)=>{counts[j.status]=(counts[j.status]||0)+1;return counts},{})};
}
module.exports={feedState,retain,reconcile,provider,plain,save,collect,ranked,coverage};
