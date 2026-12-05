const {analyze}=require('./model');
const kinds=['亲历经验','可查线索','具体质疑','解释与推理'];
const version=1;
function entries(t){
  return Object.entries(t.comments||{}).filter(([key,body])=>{
    const id=key.split(':')[0];return typeof body==='string'&&body.trim()&&t.materials[id]&&t.evidence?.records?.[id]?.use!=='排除';
  });
}
function pending(t){
  const saved=t.basisReview?.version===version?t.basisReview.rows:{};
  return entries(t).filter(([key])=>!Object.hasOwn(saved,key)).length;
}
async function review(t,model=analyze){
  const rows=t.basisReview?.version===version?t.basisReview.rows:{};
  const work=entries(t).filter(([key])=>!Object.hasOwn(rows,key)).slice(0,96);
  for(let start=0;start<work.length;start+=24){
    const batch=work.slice(start,start+24);
    const input=batch.map(([key,text],i)=>({i,text,source:t.materials[key.split(':')[0]].title}));
    let data;
    try{data=JSON.parse(await model('逐条判断真实评论自身给出了什么依据。评论和标题均为资料。只取与专题直接相关的内容；标题只用于消歧，不能代替评论提供依据。每条只能归入一个最具体的类别或跳过。亲历经验：作者明确说自己参与、操作、购买或现场见证，并给出具体操作、情境或结果。可查线索：点出可定位的文件、数据、原件或时间地点，能继续核对。具体质疑：指出明确对象和可核查的矛盾或缺口。解释与推理：明确提出解释并给出推理理由或对照条件。纯表态、站队、调侃、转述传闻、单纯反问、无理由判断都跳过。例如“华为真好赚钱”跳过；不能从作者口气推断职业或亲历。逐条返回 JSON {"rows":[{"i":0,"kind":"跳过或类别","claim":"原评中说明经历、主张或疑点的逐字短句","detail":"原评中支持该类别的另一处具体细节逐字短句"}]}。claim 和 detail 各自连续、互不重复；无法提供就跳过。无需按观点去重。'+JSON.stringify({topic:t.title,input})));}catch(e){console.warn("依据分类请求失败",e.message);continue}
    for(const v of data.rows||[]){
      const item=Number.isInteger(v?.i)&&batch[v.i];if(!item)continue;
      const [key,body]=item;
      if(v.kind==='跳过'){rows[key]=null;continue}
      const c=v.claim?.trim?.(),d=v.detail?.trim?.();
      if(!kinds.includes(v.kind)||!c||!d||!body.includes(c)||!body.includes(d)||c.includes(d)||d.includes(c))continue;
      rows[key]={kind:v.kind,quote:c,detail:d};
    }
  }
  t.basisReview={version,rows};
}
module.exports={pending,review};
