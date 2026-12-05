const crypto=require('node:crypto');
const {analyze}=require('./model');
const library=require('./evidence');
const hash=s=>crypto.createHash('sha256').update(s).digest('hex').slice(0,16);
function player(raw){
  try{
    const u=new URL(raw);
    if(u.protocol==='https:'&&!u.port&&!u.username&&!u.password&&['www.thepaper.cn','www.bjnews.com.cn','www.chinanews.com.cn','www.news.cn'].includes(u.hostname)&&/^\/(?:newsDetail_forward_\d+|(?:detail|video|shipin|politics|fortune)\/[\w./-]+)(?:\.html?)?$/.test(u.pathname))return u.origin+u.pathname;
    if(u.protocol==='https:'&&['www.youtube.com','m.youtube.com','youtube.com'].includes(u.hostname)&&u.pathname==='/watch'&&/^[\w-]{11}$/.test(u.searchParams.get('v')||''))return 'https://www.youtube.com/watch?v='+u.searchParams.get('v');
    const paths={'www.bilibili.com':/^\/video\/BV[\w]{10}\/?$/,'www.douyin.com':/^\/video\/\d+\/?$/,'www.ixigua.com':/^\/\d+\/?$/,'v.qq.com':/^\/x\/(?:page|cover)\/[\w/.-]+\.html$/,'tv.cctv.com':/^\/.*VID\w+\.shtml$/,'www.iesdouyin.com':/^\/share\/video\/\d+\/?$/};
    if(u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&paths[u.hostname]?.test(u.pathname))return u.origin+u.pathname;
  }catch{}
}
async function readVideo(url){
  if(url.startsWith('https://www.youtube.com/watch?')){
    const r=await fetch('https://www.youtube.com/oembed?format=json&url='+encodeURIComponent(url),{signal:AbortSignal.timeout(5000)});
    const d=r.ok?await r.json():null;
    if(d?.type==='video'&&d.title&&d.author_name)return {url,kind:'video',platformPage:true,title:d.title,text:d.title,author:d.author_name,cover:d.thumbnail_url,metrics:{}};
    return;
  }
  const bv=/\/video\/(BV\w{10})/.exec(url)?.[1];
  if(bv){
    const res=await fetch('https://api.bilibili.com/x/web-interface/view?bvid='+bv,{signal:AbortSignal.timeout(5000)});
    const data=res.ok?(await res.json()).data:null;
    if(data?.bvid!==bv||!data.owner?.name)return;
    return {url,title:data.title,kind:'video',videoId:bv,author:data.owner.name,text:[data.title,data.desc].filter(Boolean).join('\n').slice(0,900),cover:(data.pic||'').replace(/^http:/,'https:'),metrics:{ViewCount:data.stat?.view,LikeCount:data.stat?.like}};
  }
  const res=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(6000)});
  if(!res.ok||!res.headers.get('content-type')?.includes('html'))return;
  const reader=res.body.getReader(),decoder=new TextDecoder();let html='';
  try{while(html.length<180000&&!html.includes('</head>')){const part=await reader.read();if(part.done)break;html+=decoder.decode(part.value,{stream:true})}}finally{await reader.cancel()}
  const tags=Array.from(html.matchAll(/<meta\b[^>]+>/gi),x=>x[0]);
  const meta=name=>tags.find(tag=>tag.includes('"'+name+'"')||tag.includes("'"+name+"'"))?.match(/content=["']([^"']+)/i)?.[1]?.trim()||'';
  const title=meta('og:title'),desc=meta('og:description')||meta('description');
  if(/thepaper\.cn|bjnews\.com\.cn|chinanews\.com\.cn|news\.cn/.test(new URL(url).hostname)&&!meta('og:video')&&!meta('og:video:url')&&!/^video/.test(meta('og:type')))return;
  if(!title||!desc||title===desc||/安全验证|访问受限/.test(title))return;
  return {url,kind:'video',title,text:(title+'\n'+desc).slice(0,900),platformPage:true,cover:meta('og:image'),metrics:{}};
}
function dueNodes(t,nodes,now=Date.now()){
  const {inventory}=require('./node-coverage');
  return nodes.filter(n=>{
    const c=inventory(t,n,nodes).coverage;
    return c.missingVideos&&Math.max(c.videoRetryAt,t.nodeChecks?.[n.id]?.tasks?.videos?.next||0)<=now;
  }).sort((a,b)=>(t.videoFollowups?.[a.id]?.at||0)-(t.videoFollowups?.[b.id]?.at||0)).slice(0,4);
}
async function fill(t,nodes,search,focusId){
  const old=t.videoFollowups||{},audit={...old},fresh={},links={...t.evidence?.nodeLinks};
  const selected=Array.isArray(focusId)?new Set(focusId):new Set([focusId]);
  const due=focusId?nodes.filter(n=>selected.has(n.id)):dueNodes(t,nodes);
  if(!due.length)return {attempted:0};
  const hints=due.map(n=>({id:n.id,title:n.title,quote:n.quote,上轮未补足的检索词:old[n.id]?.query,改写要求:'优先使用材料中的机构全名、发布人或准确活动名，避开上轮宽泛用词',source:n.refs.slice(0,2).map(id=>t.materials[id]?.title)}));
  const plan=JSON.parse(await analyze('为每个节点生成一个精准中文视频检索词，保留辨识事件的主体、地点或型号、行动。优先现场采访、官方发布、新闻视频；不用完整问句，不编造发布者。输出 JSON {"queries":[{"id":"节点id","q":"短词"}]}。材料仅供参考。'+JSON.stringify({topic:t.title,nodes:hints})));
  const pagesByUrl=new Map();
  async function searchNode(n){
    const q=plan.queries?.find(x=>x.id===n.id)?.q||[t.title,n.title].join(' ');
    const queries=[search(q+' 视频'),...['site:bilibili.com/video','site:douyin.com/video','site:youtube.com/watch'].map(async scope=>{
      const r=await fetch('https://api.deepseek.com/v1/tools/search',{method:'POST',headers:{Authorization:'Bearer '+process.env.DEEPSEEK_API_KEY,'Content-Type':'application/json'},signal:AbortSignal.timeout(14000),body:JSON.stringify({query:(q+' '+scope).slice(0,128),count:10,need_content:false})});
      if(!r.ok)throw Error(String(r.status));return ((await r.json()).results||[]).map(i=>i.url);
    })];
    const results=await Promise.allSettled(queries);
    const channels=results.map(r=>[...new Set((r.value||[]).map(hit=>player(typeof hit==='string'?hit:hit.Url)).filter(Boolean))]);
    const ranked=new Set();
    for(let i=0;channels.some(c=>c.length>i);i++)for(const c of channels)if(c[i])ranked.add(c[i]);
    const urls=[...ranked].slice(0,12);
    const pages=await Promise.allSettled(urls.map(url=>{
      if(!pagesByUrl.has(url))pagesByUrl.set(url,readVideo(url));
      return pagesByUrl.get(url);
    }));
    return {n,q,results,urls,pages};
  }
  for(let start=0;start<due.length;start+=2){
   const batch=await Promise.all(due.slice(start,start+2).map(searchNode));
   for(const {n,q,results,urls,pages} of batch){
    for(const p of pages)if(p.value)fresh[hash(p.value.url)]={...t.materials[hash(p.value.url)],...p.value};
    for(const hit of results[0].value||[]){
      const url=player(hit.Url);if(!url||!hit.CommentInfoList?.length)continue;
      const id=hash(url),m=fresh[id]||t.materials[id];
      if(!m||m.kind!=='video')continue;
      require('./comment-sources').retain(m,hit.CommentInfoList.map(c=>({text:c.Content,likes:c.LikeCount??c.VoteUpCount})));
      t.materials[id]=m;
    }
    audit[n.id]={version:3,at:Date.now(),query:q,channelsSucceeded:results.filter(r=>r.status==='fulfilled').length,candidates:urls.length,verified:pages.filter(p=>p.value).length};
  }
  }
  // Search summaries can be boilerplate. The verified video title also states what the publisher covers.
  for(const [id,m] of Object.entries(t.materials))if(!focusId&&m.videoId&&m.title&&!fresh[id])fresh[id]={...m,text:m.text?.startsWith(m.title)?m.text:(m.title+'\n'+(m.text||'')).slice(0,900)};
  const subset={...t,materials:fresh};
  const reviewed=await library.review(subset,t.evidence?.records);
  subset.evidence=reviewed;
  const matched=await library.linkNodes(subset,focusId?due:nodes);
  Object.assign(t.materials,fresh);
  t.evidence.records={...t.evidence.records,...reviewed.records};
  for(const n of nodes)links[n.id]={...links[n.id],...matched[n.id]};
  t.evidence.nodeLinks=links;t.videoFollowups=audit;
  return {attempted:due.length,checked:Object.keys(fresh).length,nodeIds:due.map(n=>n.id)};
}
module.exports={fill,dueNodes};
