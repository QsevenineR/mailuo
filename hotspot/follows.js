const crypto=require('node:crypto');
const {storage}=require('./live');
const root='/mailuo/private/';
const topicId=/^[a-f0-9]{16}$/;
const token=()=>crypto.randomBytes(32).toString('hex');
const digest=s=>crypto.createHash('sha256').update(s).digest('hex');
function progress(timeline,previous,time){
 const ids=new Set((timeline.revisionChanges||[]).filter(v=>v.op==='add').map(v=>v.node));
 const added=timeline.nodes.filter(n=>ids.has(n.id));
 return added.length?{at:time,node:added[added.length-1].id,title:added[added.length-1].title}:previous;
}
function result(statusCode,body,headers={}){
 return {statusCode,isBase64Encoded:false,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer',...headers},body:JSON.stringify(body)};
}
async function route(event,action,query){
 const method=event.httpMethod||event.requestContext?.httpMethod;
 const headers=Object.fromEntries(Object.entries(event.headers||{}).map(([k,v])=>[k.toLowerCase(),v]));
 const cookies=Object.fromEntries(String(headers.cookie||'').split(';').map(s=>s.trim().split('=')));
 const {ZHIHU_OAUTH_APP_ID:id,ZHIHU_OAUTH_APP_KEY:key,ZHIHU_OAUTH_REDIRECT_URI:redirect}=process.env;
 const enabled=!!(id&&key&&redirect);
 const base=enabled?new URL(redirect):null;
 const cookie=(name,value,age)=>name+'='+value+'; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age='+age;
 const jump=(url,c)=>result(302,{},Object.assign({Location:url},c?{'Set-Cookie':c}:{}));
 const get=async path=>(await storage('GET',undefined,{},path)).topics;
 const put=(path,value,cond={})=>storage('PUT',JSON.stringify(value),cond,path);
 if(action==='login'&&method==='GET'){
   if(!enabled)return result(503,{error:'知乎登录尚未配置'});
   const state=token(),browser=token();
   await put(root+'login/'+digest(state),{browser:digest(browser),until:Date.now()+600000,topic:topicId.test(query.topic)?query.topic:'',follow:query.follow==='1'});
   const u=new URL('https://openapi.zhihu.com/authorize');
   u.search=new URLSearchParams({app_id:id,response_type:'code',redirect_uri:redirect,state});
   return jump(u.href,cookie('ml_flow',browser,600));
 }
 if(action==='callback'&&method==='GET'){
   if(!enabled)return result(503,{error:'知乎登录尚未配置'});
   const reject=()=>jump(base.pathname+'?login=failed',cookie('ml_flow','',0));
   if(!/^[a-f0-9]{64}$/.test(query.state||'')||!cookies.ml_flow)return reject();
   const path=root+'login/'+digest(query.state),flow=await get(path);
   if(flow.until<=Date.now()||flow.browser!==digest(cookies.ml_flow))return reject();
   try{await put(path+'.used',true,{'x-cos-forbid-overwrite':'true'})}catch{return reject()}
   const code=query.authorization_code||query.code;
   if(!code)return reject();
   const exchange=await fetch('https://openapi.zhihu.com/access_token',{method:'POST',body:new URLSearchParams({app_id:id,app_key:key,redirect_uri:redirect,grant_type:'authorization_code',code}),signal:AbortSignal.timeout(8000)});
   if(!exchange.ok)return reject();
   const raw=await exchange.json(),auth=raw.data||raw;
   if(!auth.access_token)return reject();
   const profile=await fetch('https://openapi.zhihu.com/user',{headers:{Authorization:'Bearer '+auth.access_token},signal:AbortSignal.timeout(8000)});
   if(!profile.ok)return reject();
   const info=await profile.json(),user=info.data||info.Data||info.user||info;
   const hash=user.hash_id||user.HashId;
   if(typeof hash!=='string'||!hash)return reject();
   const displayName=[user.fullname,user.Fullname,user.name,user.nickname].find(v=>typeof v==='string'&&v.trim())?.trim()||'';
   const sid=token(),owner=crypto.createHmac('sha256',key).update(hash).digest('hex');
   const ttl=Math.min(Number(auth.expires_in)||3600,7*86400);
   await put(root+'sessions/'+digest(sid),{owner,displayName,until:Date.now()+ttl*1000});
   const back=new URLSearchParams({login:'welcome'});
   if(flow.topic){back.set('topic',flow.topic);if(flow.follow)back.set('follow','1')}
   return jump(base.pathname+'?'+back,cookie('ml_session',sid,ttl));
 }
 const path=root+'sessions/'+digest(cookies.ml_session||'');
 const session=enabled&&/^[a-f0-9]{64}$/.test(cookies.ml_session||'')?await get(path):{};
 if(action!=='inbox'||method!=='GET'){
   const sameOrigin=(base&&headers.origin===base.origin)||headers['sec-fetch-site']==='same-origin';
   if(method!=='POST'||!sameOrigin||headers['x-mailuo-action']!=='1')return result(403,{});
 }
 if(action==='logout'){
   if(session.owner&&session.until>Date.now())await put(path,{until:0});
   return result(200,{ok:true,signedIn:false,enabled},{'Set-Cookie':cookie('ml_session','',0)});
 }
 if(!session.owner||!(session.until>Date.now()))return result(action==='inbox'?200:401,{signedIn:false,enabled});
 const index=(await storage('GET')).topics;
 const userPath=root+'follows/'+session.owner;
 for(let i=0;i<6;i++){
   const previous=await storage('GET',undefined,{},userPath);
   const follows=Array.isArray(previous.topics)?{}:previous.topics;
   if(action==='inbox'){
     const messages=index.filter(t=>Object.hasOwn(follows,t.id)&&t.progress?.at>follows[t.id]).map(t=>({id:t.id,title:t.title,node:t.progress.node,at:t.progress.at,progressTitle:t.progress.title})).sort((a,b)=>b.at-a.at);
     return result(200,{signedIn:true,enabled,displayName:session.displayName||'',following:Object.keys(follows),messages});
   }
   const t=index.find(t=>t.id===query.topic);
   if(!t||!topicId.test(t.id))return result(404,{error:'专题未找到'});
   if(action==='follow'){if(Object.hasOwn(follows,t.id))return result(200,{ok:true});follows[t.id]=t.progress?.at||0}
   else if(action==='unfollow')delete follows[t.id];
   else if(action==='read'&&Object.hasOwn(follows,t.id)&&Number(query.at)===t.progress?.at)follows[t.id]=t.progress.at;
   else if(action==='read')return result(200,{ok:true});
   else return result(400,{});
   try{await put(userPath,follows,previous.etag?{'If-Match':previous.etag}:{'If-None-Match':'*'});return result(200,{ok:true})}catch(e){if(!/409|412/.test(e.message))throw e}
 }
 return result(409,{error:'请重试'});
}
module.exports={route,progress};
