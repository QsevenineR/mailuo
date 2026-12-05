const targets={articles:3,videos:2,commentsPerSource:10,commentsPerNode:30};
const day=86400000;

function inventory(t,n,nodes){
  const records=t.evidence?.records;
  const links=t.evidence?.nodeLinks?.[n.id]||{};
  const direct=new Set([...Object.keys(links),...(n.refs||[])]);
  const single=nodes.length===1&&n.kind==='brief';
  const ids=records?Object.entries(records).filter(([id,r])=>t.materials[id]&&
    !['排除','评论出处'].includes(r.use)&&(single||direct.has(id))).map(([id])=>id):
    [...(n.reading?.zhihu||[]),...(n.reading?.external||[])].map(r=>r.id).concat([...direct].filter(id=>t.materials[id]?.kind==='video'));
  const byUrl=new Map();
  for(const id of ids){
    const url=t.materials[id]?.url?.split('#')[0].replace(/\/$/,'');
    if(url&&!byUrl.has(url))byUrl.set(url,id);
  }
  const sourceIds=[...byUrl.values()],counts=new Map(sourceIds.map(id=>[id,0]));
  const commentIds=Object.keys(t.comments||{}).filter(key=>{
    const id=key.split(':')[0];
    if(!counts.has(id)||!t.comments[key])return false;
    counts.set(id,counts.get(id)+1);return true;
  });
  const videos=sourceIds.filter(id=>t.materials[id].kind==='video').length;
  const articles=sourceIds.filter(id=>t.materials[id].kind!=='video'&&records?.[id]?.use!=='研究背景').length;
  const measured=new Map(sourceIds.map(id=>[id,0]));
  for(const key of commentIds)if(Number.isSafeInteger(t.commentLikes?.[key])&&t.commentLikes[key]>=0){
    const id=key.split(':')[0];measured.set(id,measured.get(id)+1);
  }
  const sources=sourceIds.map(id=>({id,count:counts.get(id),withLikes:measured.get(id),feed:require('./comment-sources').feedState(t,id)}));
  const shortSources=sources.filter(s=>s.withLikes<targets.commentsPerSource&&!['exhausted','unsupported','no_public_feed'].includes(s.feed)).map(s=>s.id);
  const video=t.videoFollowups?.[n.id];
  const coverage={articles,videos,comments:commentIds.length,shortSources,sources,
    videoRetryAt:video?.at?video.at+(video.channelsSucceeded===0?3600000:day):0,
    videoReason:!video?'not_checked':video.channelsSucceeded===0?'channels_failed':!video.candidates?'no_supported_candidates':!video.verified?'pages_unverified':videos?'below_target':'no_approved_node_match',
    missingArticles:Math.max(0,targets.articles-articles),missingVideos:Math.max(0,targets.videos-videos),
    missingComments:Math.max(targets.commentsPerNode-commentIds.length,shortSources.reduce((sum,id)=>sum+targets.commentsPerSource-measured.get(id),0))};
  coverage.coverageStatus=missingKinds(coverage).length?'partial':'target_met';
  coverage.commentReason=commentIds.length?'below_target':!sources.length?'no_approved_parent':
    sources.every(s=>s.feed==='exhausted')?'accessible_feeds_exhausted':
    sources.every(s=>['unsupported','no_public_feed','exhausted'].includes(s.feed))?'no_more_accessible_feeds':
    sources.some(s=>s.feed==='retry')?'feed_retry_pending':'awaiting_parent_comments';
  if(!coverage.missingComments)coverage.commentReason='target_met';
  if(!coverage.missingVideos)coverage.videoReason='target_met';
  coverage.nextAction=plan(coverage,t.nodeChecks?.[n.id]);
  return {sourceIds,commentIds,coverage};
}

function missingKinds(coverage){
  return ['articles','videos','comments'].filter((kind,i)=>coverage[['missingArticles','missingVideos','missingComments'][i]]>0);
}
function plan(c,last,now=Date.now()){
  const priority=!c.articles&&!c.videos?['articles','videos','comments']:!c.videos?['videos','comments','articles']:!c.comments?['comments','articles','videos']:['articles','videos','comments'];
  const tasks=priority.filter(k=>missingKinds(c).includes(k)).map(kind=>{
    const previous=last?.tasks?.[kind];
    const at=Math.max(previous?.next||0,kind==='videos'?c.videoRetryAt||0:0);
    const reason=kind==='videos'?c.videoReason:kind==='articles'?(c.articles?'below_target':'no_node_article'):
      c.shortSources.length?'collect_parent_comments':'find_additional_parents';
    return {kind,at,reason};
  });
  return tasks.sort((a,b)=>Math.max(now,a.at)-Math.max(now,b.at))[0]||null;
}
function nextAttempt(coverage,last){return plan(coverage,last)?.at??Infinity}
function gaps(t,nodes){
  return nodes.map(n=>({node:n,...inventory(t,n,nodes),last:t.nodeChecks?.[n.id]}))
    .filter(x=>x.coverage.missingArticles||x.coverage.missingVideos||x.coverage.missingComments)
    .sort((a,b)=>nextAttempt(a.coverage,a.last)-nextAttempt(b.coverage,b.last)||(a.last?.at||0)-(b.last?.at||0)||a.coverage.comments-b.coverage.comments||a.sourceIds.length-b.sourceIds.length);
}

function suggestions(t,n,ids){
  const scoped=new Set(ids);
  const pool=[...(t.readerGuide?.byNode?.[n.id]||[]),...(t.readerGuide?.byNode?[]:t.readerGuide?.suggestions||[])];
  const seen=new Set(),out=[];
  for(const item of pool){
    if(!item.refs?.length||!item.refs.every(id=>scoped.has(id))||seen.has(item.q))continue;
    seen.add(item.q);out.push(item);
  }
  if(ids.length&&(!out.length||!t.readerGuide?.byNode&&t.nodes?.length>1))out.unshift({q:'关于「'+n.title+'」，材料记录了哪些具体进展？',refs:ids.slice(0,3)});
  return out;
}

async function findReading(t,node,gap,previous,forComments){
  const live=require('./live'),library=require('./evidence'),comments=require('./comment-sources');
  let query=[t.researchPlan?.evidence?.primary||t.title.slice(0,36),node.title].join(' ').slice(0,120);
  try{
    const plan=JSON.parse(await require('./model').analyze('为此节点生成一个知乎检索词，寻找具体讨论这项行动的报道、原帖或回答。保留可辨识的主体和动作，结合日期或别称，避免重复旧查询。输出 JSON {"query":"短检索词"}。'+JSON.stringify({topic:t.title,node:node.title,date:node.date,summary:node.quote,previous})));
    if(typeof plan.query==='string'&&plan.query.trim())query=plan.query.trim().slice(0,120);
  }catch{}
  const searches=[live.zhihu('/api/v1/content/zhihu_search',{Query:query,Count:10})];
  if(forComments){
    const alternate=[t.title.split(/[，？?]/)[0],node.title].join(' ').slice(0,120);
    if(alternate!==query)searches.push(live.zhihu('/api/v1/content/zhihu_search',{Query:alternate,Count:10}));
  }else searches.push(live.zhihu('/api/v1/content/global_search',{Query:query,Count:10}));
  const channels=await Promise.allSettled(searches);
  const candidates=new Map(),current=new Set(gap.sourceIds);
  const parentKey=m=>{
    const u=new URL(m.url);
    if(!['https:','http:'].includes(u.protocol)||u.username||u.password||u.port)return '';
    const p=comments.provider(m);
    if(p?.id)return p.kind+'/'+p.id;
    u.hash='';for(const k of [...u.searchParams.keys()])if(k.startsWith('utm_'))u.searchParams.delete(k);
    return u.href;
  };
  const known=new Map();
  for(const id of [...gap.sourceIds,...Object.keys(t.materials)]){
    const key=parentKey(t.materials[id]);if(key&&!known.has(key))known.set(key,id);
  }
  let returned=0,added=0,linked=0;
  for(const channel of channels){
    for(const item of channel.value?.Data?.Items||[]){
      const rows=(item.CommentInfoList||[]).map(c=>({text:comments.plain(c.Content),likes:c.LikeCount??c.VoteUpCount})).filter(c=>c.text);
      if(!item.Url||forComments&&!rows.length)continue;
      let key,u;try{u=new URL(item.Url);key=parentKey({url:u.href})}catch{continue}
      if(!key)continue;
      u.hash='';for(const k of [...u.searchParams.keys()])if(k.startsWith('utm_'))u.searchParams.delete(k);
      const id=known.get(key)||require('node:crypto').createHash('sha256').update(u.href).digest('hex').slice(0,16);
      known.set(key,id);returned+=rows.length;
      if(current.has(id)){added+=comments.save(t,id,rows);continue}
      const m=t.materials[id]||{url:u.href,title:item.Title||'',text:String(item.ContentText||item.Summary||'').replace(/<[^>]*>/g,'').slice(0,900),kind:String(item.ContentType||'webpage').toLowerCase(),author:item.AuthorName,authority:Number(item.AuthorityLevel)||0,metrics:{}};
      if(m.kind==='video'||!library.provenance(m))continue;
      if(!t.materials[id]&&/(^|\.)zhihu\.com$/.test(u.hostname))for(const k of ['VoteUpCount','ViewCount','ReadCount','CommentCount'])if(Number.isFinite(item[k]))m.metrics[k]=item[k];
      const candidate=candidates.get(id)||{m,rows:[]};candidate.rows.push(...rows);candidates.set(id,candidate);
    }
  }
  // Recheck strong existing evidence with original comments before spending more searches.
  if(forComments){
    const counts={};
    for(const k of Object.keys(t.comments)){const id=k.split(':')[0];counts[id]=(counts[id]||0)+1}
    const archived=Object.entries(counts).filter(([id])=>{
      const r=t.evidence.records[id];
      return r&&!['排除','评论出处','研究背景'].includes(r.use)&&t.materials[id]&&known.get(parentKey(t.materials[id]))===id&&!current.has(id)&&!candidates.has(id);
    }).sort((a,b)=>b[1]-a[1]);
    for(const [id] of archived.slice(0,8))candidates.set(id,{m:t.materials[id],rows:[]});
  }
  const subset={...t,materials:Object.fromEntries([...candidates].map(([id,c])=>[id,c.m]))};
  // Keep parent-bound originals if review or node linking needs a later attempt.
  for(const [id,{m,rows}] of candidates){
    if(!rows.length)continue;
    comments.retain(m,rows);
    t.materials[id]=m;
  }
  subset.evidence=await library.review(subset,t.evidence.records);
  const links=await library.linkNodes(subset,[node]);
  for(const [id,quote] of Object.entries(links[node.id]||{})){
    const record=subset.evidence.records[id];if(record.use==='评论出处')continue;
    t.materials[id]=subset.materials[id];t.evidence.records[id]=record;
    ((t.evidence.nodeLinks||={})[node.id]||={})[id]=quote;
    added+=comments.save(t,id,candidates.get(id).rows);linked++;
  }
  return {query,failedChannels:channels.filter(r=>r.status==='rejected').length,returned,added,linked,pending:subset.evidence.pending};
}

async function replenish(t,nodes){
  const now=Date.now(),gap=gaps(t,nodes).find(x=>nextAttempt(x.coverage,x.last)<=now);
  if(!gap)return;
  const {node,coverage}=gap,live=require('./live'),comments=require('./comment-sources');
  const errors=[],checks=t.nodeChecks||={};
  const tasks={...gap.last?.tasks};
  const kind=plan(coverage,gap.last,now).kind;
  let search,collection;
  if(kind==='articles'||kind==='comments'&&coverage.comments<targets.commentsPerNode&&!coverage.shortSources.length){
    try{
      search=await findReading(t,node,gap,tasks[kind]?.query,kind==='comments');
      tasks[kind]={...tasks[kind],query:search.query};
      if(search.failedChannels)errors.push('reading_search');
      if(search.pending)errors.push('reading_review');
    }catch(e){errors.push('reading: '+e.message.slice(0,80))}
  }
  if(kind==='videos'){
    try{await live.fillNodeVideos(t,nodes,node.id)}catch{errors.push('video_search')}
  }
  const current=inventory(t,node,nodes);
  if(kind==='comments'){
    try{
      collection=await comments.collect(t,nodes,current.coverage.shortSources,{skipSearch:!!search&&!search.failedChannels});
      const collected=inventory(t,node,nodes);
      if(!search&&collected.coverage.comments<targets.commentsPerNode&&collected.coverage.comments===coverage.comments){
        search=await findReading(t,node,collected,tasks[kind]?.query,true);
        tasks[kind]={...tasks[kind],query:search.query};
        if(search.failedChannels||search.pending)errors.push('comment_search_incomplete');
      }
    }catch(e){errors.push('comments: '+e.message.slice(0,80))}
  }
  const after=inventory(t,node,nodes).coverage;
  const improved=after[kind]>coverage[kind];
  const misses=improved?0:(tasks[kind]?.misses||0)+1;
  tasks[kind]={...tasks[kind],at:now,next:now+(errors.length?6*3600000:Math.min(7,2**Math.min(misses,3))*day),misses,errors};
  const result={nodeId:node.id,title:node.title,kind,before:coverage[kind],after:after[kind],
    articles:after.articles,videos:after.videos,search,attemptedFeeds:collection?.attempted,errors};
  checks[node.id]={at:now,tasks,coverage:after,result};
  return result;
}
module.exports={plan,inventory,targets,suggestions,gaps,nextAttempt,replenish};
