
export function allocate(total,weights) {
  const sum=weights.reduce((a,b)=>a+b,0);
  if(!sum) return weights.map(()=>0);
  // Integer arithmetic preserves the total, even for large bills in pesos.
  const unit=BigInt(sum);
  const amounts=weights.map(weight=>BigInt(total)*BigInt(weight));
  const shares=amounts.map(amount=>Number(amount/unit));
  const remainder=total-shares.reduce((a,b)=>a+b,0);
  const order=amounts.map((amount,i)=>({i,rest:amount%unit})).sort((a,b)=>b.rest>a.rest?1:b.rest<a.rest?-1:a.i-b.i);
  for(let i=0;i<remainder;i++) shares[order[i].i]++;
  return shares;
}
export function discountFor(amount,promo) {
  return amount>=promo.min?Math.min(promo.cap,Math.round(amount*promo.rate/100)):0;
}
export function compareSinglePayment(subtotal,promos) {
  return promos.map((promo,index)=>({index,discount:discountFor(subtotal,promo)}))
    .sort((a,b)=>b.discount-a.discount||a.index-b.index);
}
export function search({prices,promos,start,end}) {
  let best=-1, idx=start;
  const totals=[0,0,0];
  for(let candidate=start;candidate<end;candidate++){
    totals.fill(0);
    let encoded=candidate;
    for(const price of prices){
      totals[encoded%3]+=price;
      encoded=Math.floor(encoded/3);
    }
    const saving=discountFor(totals[0],promos[0])+discountFor(totals[1],promos[1])+discountFor(totals[2],promos[2]);
    if(saving>best){best=saving;idx=candidate;}
  }
  return {best,idx};
}
export async function runSearch(prices,promos,count) {
  const combinations=3**prices.length;
  count=Math.min(combinations,count);
  const workers=[];
  let timer;
  const start=performance.now();
  try {
    const tasks=Array.from({length:count},(_,i)=>new Promise((resolve,reject)=>{
      const worker=new Worker(new URL('./worker.js',import.meta.url),{type:'module'});
      workers.push(worker);
      worker.onmessage=event=>resolve(event.data);
      worker.onerror=()=>reject(new Error('El navegador no pudo iniciar el cálculo.'));
      worker.onmessageerror=()=>reject(new Error('No se pudo leer un resultado del cálculo.'));
      worker.postMessage({prices,promos,start:Math.floor(combinations*i/count),end:Math.floor(combinations*(i+1)/count)});
    }));
    const deadline=new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('La búsqueda superó 25 segundos. Prueba con menos productos.')),25000);});
    const parts=await Promise.race([Promise.all(tasks),deadline]);
    const winner=parts.reduce((a,b)=>b.best>a.best||(b.best===a.best&&b.idx<a.idx)?b:a);
    return {...winner,ms:performance.now()-start};
  } finally {
    clearTimeout(timer);
    workers.forEach(worker=>worker.terminate());
  }
}
export function plan(items,promos,assignment) {
  const indices=[[],[],[]];
  items.forEach((_,index)=>{indices[assignment%3].push(index);assignment=Math.floor(assignment/3);});
  const discounts=items.map(()=>0);
  const groups=indices.map((group,i)=>{
    const weights=group.map(index=>items[index].price);
    const subtotal=weights.reduce((a,b)=>a+b,0);
    const discount=discountFor(subtotal,promos[i]);
    const shares=allocate(discount,weights);
    group.forEach((index,j)=>{discounts[index]=shares[j];});
    return {items:group.map(index=>items[index]),subtotal,discount};
  });
  return {groups,discounts,subtotal:groups.reduce((sum,group)=>sum+group.subtotal,0)};
}
