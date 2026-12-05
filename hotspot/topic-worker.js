/* A short, in-memory cache of exact topic navigation responses. */
const warm=new Map();
const freshness=45000;
function valid(url){
 return url.origin===self.location.origin && url.pathname===self.location.pathname &&
        /^[a-f0-9]{16}$/.test(url.searchParams.get('topic')||'') && [...url.searchParams.keys()].length===1;
}
function read(url){
 const key=url.href, now=Date.now(), found=warm.get(key);
 if(found && now-found.start<freshness)return found.task.then(r=>r.clone());
 for(const [k,e] of warm)if(now-e.start>=freshness)warm.delete(k);
 if(warm.size>=4)warm.delete(warm.keys().next().value);
 const entry={start:now};
 entry.task=fetch(key,{cache:'no-store'}).then(async r=>{
   if(!r.ok || !(r.headers.get('content-type')||'').includes('text/html')){
     if(warm.get(key)===entry)warm.delete(key);
     return r;
   }
   const bytes=await r.arrayBuffer();
   const headers=new Headers(r.headers);headers.delete('content-encoding');headers.delete('content-length');
   return new Response(bytes,{status:r.status,headers});
 }).catch(err=>{if(warm.get(key)===entry)warm.delete(key);throw err});
 warm.set(key,entry);
 return entry.task.then(r=>r.clone());
}
self.addEventListener('install',event=>event.waitUntil(self.skipWaiting()));
self.addEventListener('activate',event=>event.waitUntil(self.clients.claim()));
self.addEventListener('message',event=>{
 if(event.data?.type!=='warm-topic')return;
 const url=new URL(event.data.url,self.location.href);
 if(valid(url))event.waitUntil(read(url).catch(()=>{}));
});
self.addEventListener('fetch',event=>{
 const url=new URL(event.request.url);
 if(event.request.method==='GET' && event.request.mode==='navigate' && valid(url))event.respondWith(read(url));
});
