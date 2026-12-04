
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


const day=86400000;
const encoder=new TextEncoder();
const hex=bytes=>Array.from(bytes,value=>value.toString(16).padStart(2,'0')).join('');
const secret=size=>hex(crypto.getRandomValues(new Uint8Array(size)));
const randomUUID=()=>crypto.randomUUID();
const digest=async value=>hex(new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(value))));
async function passwordKey(password,salt) {
  // Limit each Web Crypto call to the hosted Worker's PBKDF2 iteration ceiling.
  let key=encoder.encode(password);
  for (let round=0;round<6;round++) {
    const material=await crypto.subtle.importKey('raw',key,'PBKDF2',false,['deriveBits']);
    const bits=await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt:encoder.encode(salt+':'+round),iterations:100000},material,256);
    key=new Uint8Array(bits);
  }
  return hex(key);
}
function repository(db) {
const query=sql=>db.prepare(sql);
const clean = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const cash = value => Number.isSafeInteger(value) && value >= 0 && value <= 1000000000;
function fail(status, message) { throw Object.assign(new Error(message), {status}); }

function token(req) { return /(?:^|;\s*)equipay_sid=([a-f0-9]{64})(?:;|$)/.exec(req.headers.get('cookie')||'')?.[1]; }
async function identity(req) {
  const key=token(req);
  return key&&query('SELECT u.id,u.name,u.email FROM users u JOIN sessions s ON s.user=u.id WHERE s.token=? AND s.expires>?').bind(await digest(key),Date.now()).first();
}
async function signedIn(req,res,id) {
  const key=secret(32);
  const previous=token(req);
  const commands=[];
  if (previous) commands.push(query('DELETE FROM sessions WHERE token=?').bind(await digest(previous)));
  commands.push(query('INSERT INTO sessions VALUES(?,?,?)').bind(await digest(key),id,Date.now()+30*day));
  await db.batch(commands);
  res.set('Set-Cookie','equipay_sid='+key+'; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000; Secure');
  return query('SELECT id,name,email FROM users WHERE id=?').bind(id).first();
}
async function body(req) {
  if (req.headers.get('content-type')?.split(';')[0]!=='application/json') fail(415,'Envía los datos como JSON.');
  const reader=req.body?.getReader();
  if (!reader) fail(400,'Solicitud inválida.');
  let size=0,raw='';
  const decoder=new TextDecoder();
  for (;;) {
    const {done,value}=await reader.read();
    if (done) break;
    size+=value.byteLength;
    if (size>65536) {await reader.cancel();fail(413,'La solicitud es demasiado grande.');}
    raw+=decoder.decode(value,{stream:true});
  }
  try {
    const data=JSON.parse(raw+decoder.decode());
    if (!data||typeof data!=='object'||Array.isArray(data)) throw new Error();
    return data;
  } catch {fail(400,'Solicitud inválida.');}
}
async function billFor(code,user) {
  const bill=await query('SELECT b.* FROM bills b JOIN members m ON m.code=b.code WHERE b.code=? AND m.user=?').bind(code,user.id).first();
  if (!bill) fail(404,'No tienes acceso a esta cuenta.');
  return bill;
}
function view(bill) { return {code:bill.code,title:bill.title,version:bill.version,updated:bill.updated,...JSON.parse(bill.state)}; }

function writeBill(bill,state,version) {
  return query('UPDATE bills SET state=?,version=version+1,updated=? WHERE code=? AND version=? RETURNING *').bind(JSON.stringify(state),Date.now(),bill.code,version);
}
async function update(bill,state,version) {
  const write=await writeBill(bill,state,version).first();
  if (!write) fail(409,'Alguien actualizó la cuenta. Revisa los cambios e inténtalo nuevamente.');
  return view(write);
}
async function throttle(req) {
  const window=Math.floor(Date.now()/60000);
  const ip=await digest(req.headers.get('CF-Connecting-IP')||'local');
  const limit=await query('INSERT INTO auth_limits VALUES (?,?,1) ON CONFLICT(ip,window) DO UPDATE SET count=count+1 RETURNING count').bind(ip,window).first();
  if (limit.count===1) await query('DELETE FROM auth_limits WHERE window<?').bind(window-60).run();
  if (limit.count>20) fail(429,'Espera un minuto antes de volver a intentar.');
}
async function api(req,res,path) {
  const method=req.method;
  const user=await identity(req);
  if (method==='GET' && path==='/api/session') {
    return {user:user||null,publicUrl:new URL(req.url).origin,lanUrls:[]};
  }
  const data=method==='POST' ? await body(req) : {};
  if (method==='POST' && path==='/api/logout') {
    if (token(req)) await query('DELETE FROM sessions WHERE token=?').bind(await digest(token(req))).run();
    res.set('Set-Cookie','equipay_sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure');
    return {};
  }
  if (method==='POST' && path==='/api/guest') {
    if (user) return {user};
    await throttle(req);
    const name=clean(data.name,50);
    if (!name) fail(400,'Escribe tu nombre.');
    const id=randomUUID();
    await query('INSERT INTO users (id,name) VALUES (?,?)').bind(id,name).run();
    return {user:await signedIn(req,res,id)};
  }
  if (method==='POST' && ['/api/register','/api/login'].includes(path)) {
    await throttle(req);
    const email=clean(data.email,254).toLowerCase();
    const password=typeof data.password==='string'?data.password:'';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length<8 || password.length>128) fail(400,'Ingresa un correo válido y una contraseña de 8 a 128 caracteres.');
    const existing=await query('SELECT * FROM users WHERE email=?').bind(email).first();
    if (path.endsWith('/login')) {

      const [salt,hash]=existing?.password.split(':')||['00000000000000000000000000000000','0'.repeat(64)];
      const key=await passwordKey(password,salt);
      let diff=key.length^hash.length;
      for (let i=0;i<key.length;i++) diff|=key.charCodeAt(i)^hash.charCodeAt(i);
      if (diff||!existing) fail(401,'Correo o contraseña incorrectos.');
      return {user:await signedIn(req,res,existing.id)};
    }
    const name=clean(data.name,50);
    if (!name) fail(400,'Escribe tu nombre.');
    if (existing) fail(409,'Ya existe una cuenta con ese correo.');
    const salt=secret(16);
    const hash=await passwordKey(password,salt);
    const id=user&&!user.email?user.id:randomUUID();
    try {
      if (id===user?.id) {

        const write=await query('UPDATE users SET name=?,email=?,password=? WHERE id=? AND email IS NULL').bind(name,email,salt+':'+hash,id).run();
        if (!write.meta.changes) fail(409,'Esta sesión ya tiene un perfil.');
      } else await query('INSERT INTO users VALUES(?,?,?,?)').bind(id,name,email,salt+':'+hash).run();
    } catch (error) {
      if (String(error.message).includes('UNIQUE')) fail(409,'Ya existe una cuenta con ese correo.');
      throw error;
    }
    return {user:await signedIn(req,res,id)};
  }
  const invite=/^\/api\/bills\/([a-f0-9]{20})\/invitation$/.exec(path);
  if (method==='GET'&&invite) {
    const bill=await query('SELECT title FROM bills WHERE code=?').bind(invite[1]).first();
    if (!bill) fail(404,'El código de invitación no existe.');
    return {title:bill.title};
  }
  if (!user) fail(401,'Ingresa o continúa como invitado.');
  if (method==='GET' && path==='/api/bills') {
    return (await query('SELECT b.code,b.title,b.updated,b.state FROM bills b JOIN members m ON m.code=b.code WHERE m.user=? ORDER BY b.updated DESC').bind(user.id).all()).results
      .map(({state,...row})=>{
        const bill=JSON.parse(state);
        const summary=summarizeBill(bill);
        return {...row,itemCount:bill.items.length,total:summary.total,settled:Boolean(bill.settled&&summary.ready)};
      });
  }
  if (method==='POST' && path==='/api/bills') {
    const title=clean(data.title,80);
    if (!title) fail(400,'Dale un nombre a la cuenta.');
    const code=secret(10);
    const state={people:[{id:user.id,name:user.name}],items:[],tip:10};

    await db.batch([
      query('INSERT INTO bills (code,owner,title,state,updated) VALUES(?,?,?,?,?)').bind(code,user.id,title,JSON.stringify(state),Date.now()),
      query('INSERT INTO members VALUES(?,?)').bind(code,user.id)
    ]);
    return view(await billFor(code,user));
  }
  const match=/^\/api\/bills\/([a-f0-9]{20})(?:\/(join|edit))?$/.exec(path);
  if (!match) fail(404,'Página no encontrada.');
  const [,code,action]=match;
  if (method==='POST' && action==='join') {
    const bill=await query('SELECT * FROM bills WHERE code=?').bind(code).first();
    if (!bill) fail(404,'El código de invitación no existe.');
    if (await query('SELECT 1 FROM members WHERE code=? AND user=?').bind(code,user.id).first()) return view(bill);
    const state=JSON.parse(bill.state);
    const placeholder=data.linkByName===true&&state.people.find(person=>person.manual&&person.name.toLocaleLowerCase('es')===user.name.toLocaleLowerCase('es'));
    if (placeholder) {
      const previous=placeholder.id;
      Object.assign(placeholder,{id:user.id,manual:false});
      state.items.forEach(item=>{item.people=item.people.map(id=>id===previous?user.id:id);});
      if (state.payments?.[previous]!==undefined) {
        state.payments[user.id]=state.payments[previous];
        delete state.payments[previous];
      }
      if (state.completedTransfers) {
        state.completedTransfers=state.completedTransfers.map(id=>id.split(':').map(part=>part===previous?user.id:part).join(':'));
      }
    } else {
      if (state.people.some(person=>person.manual&&person.name.toLocaleLowerCase('es')===user.name.toLocaleLowerCase('es'))) {
        fail(422,'Tu nombre ya está en la cuenta. Confirma que quieres vincularlo.');
      }
      if (state.people.length>=40) fail(409,'La cuenta alcanzó el máximo de participantes.');
      state.people.push({id:user.id,name:user.name});
    }

    const [,updated]=await db.batch([
      query('INSERT INTO members (code,user) SELECT code,? FROM bills WHERE code=? AND version=?').bind(user.id,code,bill.version),
      writeBill(bill,state,bill.version)
    ]);
    if (!updated.results[0]) fail(409,'La cuenta cambió. Vuelve a abrir la invitación.');
    return view(updated.results[0]);
  }
  const bill=await billFor(code,user);
  if (method==='GET'&&!action) return view(bill);
  if (method!=='POST'||action!=='edit') fail(404,'Acción no encontrada.');
  if (data.version!==bill.version) fail(409,'Alguien actualizó la cuenta. Revisa los cambios e inténtalo nuevamente.');
  const state=JSON.parse(bill.state);
  const item=state.items.find(entry=>entry.id===data.item);
  const previousSummary=summarizeBill(state);
  function resetDiscounts() {
    state.items.forEach(entry=>{entry.discount=0;});
    delete state.plan;
  }
  switch(data.action) {
    case 'add':
    case 'edit-item': {
      const name=clean(data.name,80);
      const quantity=data.quantity??1;
      const price=data.price*quantity;
      if (!name||!cash(data.price)||!data.price||!Number.isSafeInteger(quantity)||quantity<1||quantity>99||!cash(price)) {
        fail(400,'Ingresa un nombre, un precio válido y una cantidad de 1 a 99.');
      }
      if (data.action==='add') {
        if (state.items.length>=60) fail(400,'Máximo 60 líneas de productos.');
        state.items.push({id:randomUUID(),name,price,quantity,unitPrice:data.price,people:[user.id],discount:0});
        resetDiscounts();
      } else {
        if (!item) fail(404,'El producto ya no existe.');
        const priceChanged=item.price!==price;
        Object.assign(item,{name,price,quantity,unitPrice:data.price});
        if (priceChanged) resetDiscounts();
      }
      break;
    }
    case 'share-all':
      if (!item) fail(404,'El producto ya no existe.');
      item.people=state.people.map(person=>person.id);
      break;
    case 'remove':
      if (!item) fail(404,'El producto ya no existe.');
      state.items=state.items.filter(entry=>entry!==item);
      resetDiscounts();
      break;
    case 'toggle':
      if (!item||!state.people.some(person=>person.id===data.person)) fail(400,'Producto o persona inválidos.');
      item.people=item.people.includes(data.person)?item.people.filter(id=>id!==data.person):[...item.people,data.person];
      break;
    case 'add-person': {
      const name=clean(data.name,50);
      if (!name) fail(400,'Escribe el nombre de la persona.');
      if (state.people.length>=40) fail(409,'La cuenta alcanzó el máximo de participantes.');
      if (state.people.some(person=>person.name.toLocaleLowerCase('es')===name.toLocaleLowerCase('es'))) {
        fail(409,'Ya hay una persona con ese nombre.');
      }
      state.people.push({id:randomUUID(),name,manual:true});
      break;
    }
    case 'remove-person':
      if (!state.people.some(person=>person.id===data.person&&person.manual)) fail(404,'Solo puedes quitar personas agregadas manualmente.');
      state.people=state.people.filter(person=>person.id!==data.person);
      state.items.forEach(entry=>entry.people=entry.people.filter(id=>id!==data.person));
      if (state.payments) delete state.payments[data.person];
      break;
    case 'tip':
      if (![0,5,10,15,20].includes(data.tip)) fail(400,'Propina inválida.');
      state.tip=data.tip;
      break;
    case 'payments': {
      if (!Array.isArray(data.amounts)||data.amounts.length!==state.people.length||
        data.amounts.some(amount=>!Number.isSafeInteger(amount)||amount<0||amount>72000000000)) fail(400,'Ingresa pagos válidos en pesos enteros.');
      state.payments=Object.fromEntries(state.people.map((person,i)=>[person.id,data.amounts[i]]));
      break;
    }
    case 'transfer': {
      if (state.settled) fail(409,'Reabre la cuenta antes de cambiar una transferencia.');
      if (typeof data.value!=='boolean'||!transfersFor(previousSummary).some(transfer=>transfer.id===data.transfer)) {
        fail(400,'La transferencia ya no corresponde a esta cuenta.');
      }
      const completed=new Set(state.completedTransfers||[]);
      if (data.value) completed.add(data.transfer);
      else completed.delete(data.transfer);
      state.completedTransfers=[...completed];
      break;
    }
    case 'settled':
      if (typeof data.value!=='boolean'||(data.value&&!summarizeBill(state).ready)) fail(400,'Asigna los consumos y registra todos los pagos antes de saldar.');
      state.settled=data.value;
      break;
    case 'discount':
      if (!Array.isArray(data.discounts)||data.discounts.length!==state.items.length||
          data.discounts.some((amount,i)=>!cash(amount)||amount>state.items[i].price)) fail(400,'Los descuentos no corresponden a esta cuenta.');
      if (!Array.isArray(data.methods)||data.methods.length!==state.items.length||
          data.methods.some(method=>!clean(method,60))) fail(400,'Faltan los medios de pago de la propuesta.');
      state.items.forEach((entry,i)=>entry.discount=data.discounts[i]);
      state.plan=Object.fromEntries(state.items.map((entry,i)=>[entry.id,clean(data.methods[i],60)]));
      break;
    default: fail(400,'Cambio desconocido.');
  }
  if (['add','edit-item','remove','toggle','share-all','remove-person','tip','discount','payments'].includes(data.action)) {
    const nextSummary=summarizeBill(state);
    const balances=summary=>JSON.stringify([summary.total,summary.ready,summary.balances.filter(person=>person.share||person.paid).map(({id,share,paid})=>[id,share,paid])]);
    if (balances(previousSummary)!==balances(nextSummary)) {
      state.settled=false;
      delete state.completedTransfers;
    }
  }
  return update(bill,state,data.version);
}


return api;
}
const mimes={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8'};
export default {
  async fetch(req,env) {
    const path=new URL(req.url).pathname;
    const headers=new Headers({
      'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Cache-Control':'no-store',
      'Content-Security-Policy':"default-src 'self'; frame-ancestors 'none'; img-src 'self' data:; object-src 'none'; base-uri 'none'"
    });
    try {
      if (path.startsWith('/api/')) {
        const data=await repository(env.DB)(req,headers,path);
        headers.set('Content-Type','application/json; charset=utf-8');
        return new Response(JSON.stringify(data),{headers});
      }
      const asset=path==='/'?'index.html':path.slice(1);
      if (req.method==='GET'&&Object.hasOwn(assets,asset)) {
        headers.set('Content-Type',mimes[asset.slice(asset.lastIndexOf('.'))]);
        return new Response(assets[asset],{headers});
      }
      failResponse(404,'Página no encontrada.');
    } catch(error) {
      const status=error.status||500;
      if(status===500) console.error(error.message);
      headers.set('Content-Type','application/json; charset=utf-8');
      return new Response(JSON.stringify({error:status===500?'Ocurrió un error en el servidor.':error.message}),{status,headers});
    }
  }
};
function failResponse(status,message){throw Object.assign(new Error(message),{status});}
