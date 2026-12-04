
import {allocate} from './optimizer.js';

export function summarizeBill(state) {
  const shares=new Map(state.people.map(person=>[person.id,0]));
  let subtotal=0,discount=0;
  const unassigned=[];
  for (const item of state.items) {
    subtotal+=item.price;
    discount+=item.discount||0;
    const people=item.people.filter(id=>shares.has(id));
    if (!people.length) unassigned.push(item.name);
    allocate(item.price-(item.discount||0),people.map(()=>1)).forEach((amount,i)=>{
      shares.set(people[i],shares.get(people[i])+amount);
    });
  }
  const net=subtotal-discount;
  const tip=Math.round(net*state.tip/100);
  const tipShares=allocate(tip,[...shares.values()]);
  const total=net+tip;
  const balances=state.people.map((person,i)=>{
    const netShare=shares.get(person.id);
    const tipShare=tipShares[i];
    const share=netShare+tipShare;
    const paid=state.payments?.[person.id]||0;
    return {name:person.name,id:person.id,share,netShare,tipShare,paid,balance:paid-share};
  });
  const paid=balances.reduce((sum,person)=>sum+person.paid,0);
  return {subtotal,discount,tip,total,paid,balances,unassigned,ready:state.items.length>0&&!unassigned.length&&paid===total};
}

export function transfersFor(summary) {
  if (!summary.ready) return [];
  const creditors=summary.balances.filter(p=>p.balance>0).map(p=>({...p})).sort((a,b)=>b.balance-a.balance);
  const debtors=summary.balances.filter(p=>p.balance<0).map(p=>({...p})).sort((a,b)=>a.balance-b.balance);
  const transfers=[];
  let from=0,to=0;
  while(from<debtors.length&&to<creditors.length){
    const debtor=debtors[from], creditor=creditors[to];
    const amount=Math.min(-debtor.balance,creditor.balance);
    const id=[debtor.id,creditor.id,amount].join(':');
    transfers.push({id,fromId:debtor.id,toId:creditor.id,from:debtor.name,to:creditor.name,amount});
    debtor.balance+=amount;creditor.balance-=amount;
    if(!debtor.balance)from++;
    if(!creditor.balance)to++;
  }
  return transfers;
}
