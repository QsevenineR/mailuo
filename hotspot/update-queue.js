const fs=require('node:fs');
const crypto=require('node:crypto');
const {storage}=require('./live');
const path='/mailuo/live/update-queue-v1.json',minute=60000;
const stages=['attitudes','timeline','reading','nodes','comments','guide'];
const version=crypto.createHash('sha256');
for(const f of fs.readdirSync(__dirname).filter(f=>f.endsWith('.js')&&f!=='topic-worker.js'&&f!=='progress.js').sort())version.update(fs.readFileSync(__dirname+'/'+f));
const revision=version.digest('hex').slice(0,16);
async function change(edit){
  for(let i=0;i<12;i++){
    const {topics:data,etag}=await storage('GET',undefined,{},path);
    const state=data.jobs?data:{revision:'',jobs:[]};
    const result=edit(state);
    if(!result.write)return result.value;
    try{await storage('PUT',JSON.stringify(state),etag?{'If-Match':etag}:{'If-None-Match':'*'},path);return result.value}
    catch(e){if(!/storage PUT (409|412)/.test(e.message)||i===11)throw e}
  }
}
function report(state){
 const jobs=state.jobs||[];
 return {revision:state.revision,round:state.round,started:state.started,topics:new Set(jobs.map(j=>j.id)).size,counts:jobs.reduce((a,j)=>{a[j.status]=(a[j.status]||0)+1;return a},{}),jobs:jobs.map(({token,...j})=>j)};
}
async function status(){return report((await storage('GET',undefined,{},path)).topics)}
async function prepare(request){
 const {topics}=await storage('GET');
 const entries=topics.filter(t=>t.path);
 return change(s=>{
   const reset=s.revision!==revision||(request&&request!==s.request);
   const lastTurns=reset?new Map(s.jobs.map(j=>[j.id+'/'+j.stage,j.last||0])):null;
   if(reset){s.revision=revision;s.round=crypto.randomUUID();s.started=Date.now();s.request=request||'';s.jobs=[]}
   let write=reset;
   for(const e of entries)for(const stage of stages){
     let j=s.jobs.find(j=>j.id===e.id&&j.stage===stage);
     const current=stage==='attitudes'&&e.attitudeVersion===require('./attitudes').version&&e.attitudePending===0;
     if(!j){s.jobs.push({id:e.id,title:e.title,stage,status:current?'done':'waiting',attempts:0,next:0,last:lastTurns?.get(e.id+'/'+stage)||0});write=true;continue}
     // Normal collection may add evidence after the deployment pass finishes.
     const stale=j.status==='done'&&((stage==='attitudes'&&!current)||(stage==='nodes'&&(!e.nodeNext||e.nodeNext<=Date.now()))||(stage==='comments'&&Date.now()-(e.commentRunAt||j.last)>3*86400000)||e.path!==j.seenPath&&
       (stage==='reading'&&(e.reviewPending>0||e.reviewVersion!==3)||stage==='comments'&&e.commentPending>0));
     if(stale){j.status='waiting';j.next=Date.now();write=true}
   }
   return {write,value:s.round};
 });
}
function choose(jobs,now,stage,topicId){
 const locked=new Set(jobs.filter(j=>j.status==='running'&&j.next>now).map(j=>j.id));
 return jobs.filter(j=>(!topicId||j.id===topicId)&&(!stage||(stage==='research'?j.stage!=='attitudes':j.stage===stage))&&j.status!=='done'&&j.next<=now&&!locked.has(j.id))
   .sort((a,b)=>(a.last||0)-(b.last||0)||stages.indexOf(a.stage)-stages.indexOf(b.stage)||a.id.localeCompare(b.id))[0];
}
async function tick(run,request,stage,topicId){
 const round=await prepare(request);
 const job=await change(s=>{
   if(s.round!==round)return {};
   const now=Date.now(),j=choose(s.jobs,now,stage,topicId);
   if(!j)return {};
   Object.assign(j,{token:crypto.randomUUID(),status:'running',last:now,next:now+4*minute,attempts:j.attempts+1});
   return {write:true,value:{...j}};
 });
 if(!job)return {round,status:'idle'};
 let result;
 try{result=await run(job)}catch(e){result={reason:e.message.slice(0,120)}}
 return change(s=>{
   const j=s.jobs.find(j=>j.token===job.token);
   if(!j)return {value:{round,status:'superseded'}};
   delete j.token;
   j.failures=result.ok||result.progress?0:(j.failures||0)+1;
   j.status=result.ok?'done':result.progress?'waiting':'retry';j.reason=result.reason||'';j.seenPath=result.path;
   if(result.ok&&j.stage==='nodes'){
     const comments=s.jobs.find(x=>x.id===j.id&&x.stage==='comments');
     if(comments?.status==='done'){comments.status='waiting';comments.next=0}
   }
   if(result.ok&&j.stage!=='guide'&&j.stage!=='attitudes'){
     const guide=s.jobs.find(x=>x.id===j.id&&x.stage==='guide');
     if(guide?.status==='done'){guide.status='waiting';guide.next=0}
   }
   j.next=result.ok||result.progress?0:Date.now()+Math.max(result.delay||0,Math.min(360,2**Math.min(9,j.failures))*minute);
   return {write:true,value:{round,id:j.id,stage:j.stage,status:j.status,reason:j.reason,next:j.next,nodeResult:result.nodeResult}};
 });
}
module.exports={tick,status,choose};
