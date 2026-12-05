function makeProgress(loader,duration){
 const track=loader.querySelector('.track'),fill=track.querySelector('i'),marker=track.querySelector('img'),output=loader.querySelector('output');
 // Use three clipped copies of the same cutout so the boots can swing independently.
 const walker=document.createElement('span');
 walker.className='walker';
 walker.setAttribute('aria-hidden','true');
 walker.innerHTML='<span class="coat"></span><span class="boot left"></span><span class="boot right"></span>';
 walker.style.setProperty('--portrait','url("'+marker.src+'")');
 track.querySelector('.walker')?.remove();
 track.append(walker);
 marker.style.opacity='0';
 const motion=matchMedia('(prefers-reduced-motion:reduce)');
 let pose='';
 let width=track.clientWidth,last=-1;
 const resize=new ResizeObserver(()=>{width=track.clientWidth});resize.observe(track);
 return function run(start,ready){
  const finishStart=Math.max(Date.now()-start,duration*.7);
  return new Promise(done=>{
   function tick(){
    if(loader.hidden){resize.disconnect();done();return}
    const elapsed=Math.max(0,Date.now()-start),x=elapsed/(duration*.23);
    const base=.97*(1-(1+x)*Math.exp(-x));
    const t=ready?Math.min(1,Math.max(0,(elapsed-finishStart)/(duration*.3))):0;
    const value=base+(1-base)*t*t*(3-2*t);
    fill.style.transform='scaleX('+value+')';
    walker.style.transform='translate3d('+(value*width)+'px,0,0) translateX(-50%)';
    const nextPose=motion.matches||t===1?'rest':Math.floor(elapsed/225)%2?'stride':'plant';
    if(nextPose!==pose){walker.dataset.pose=nextPose;pose=nextPose}
    const n=t===1?100:Math.floor(100*value);
    if(n!==last){output.textContent=n+'%';track.setAttribute('aria-valuenow',n);last=n}
    if(t===1){resize.disconnect();done()}else requestAnimationFrame(tick)
   }
   tick();
  });
 };
}
