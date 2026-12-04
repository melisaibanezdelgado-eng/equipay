
import {createServer} from 'node:http';
import {DatabaseSync} from 'node:sqlite';
import {randomBytes, randomUUID, createHash, scrypt as derive, timingSafeEqual} from 'node:crypto';
import {promisify} from 'node:util';
import {mkdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {networkInterfaces} from 'node:os';
import {summarizeBill, transfersFor} from './public/bill.js';

const scrypt = promisify(derive);
const directory = process.env.DATA_DIR || 'data';
mkdirSync(directory, {recursive: true});
const db = new DatabaseSync(join(directory, 'equipay.db'));
db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;');
db.exec('CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT UNIQUE, password TEXT); CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user TEXT REFERENCES users(id), expires INTEGER); CREATE TABLE IF NOT EXISTS bills(code TEXT PRIMARY KEY, owner TEXT REFERENCES users(id), title TEXT, state TEXT, version INTEGER DEFAULT 0, updated INTEGER); CREATE TABLE IF NOT EXISTS members(code TEXT REFERENCES bills(code), user TEXT REFERENCES users(id), PRIMARY KEY(code,user));');
const query = sql => db.prepare(sql);
const digest = value => createHash('sha256').update(value).digest('hex');
const secret = bytes => randomBytes(bytes).toString('hex');
const day = 86400000;
const types = {'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8'};
const pages = new Map([['/','index.html'],['/app.js','app.js'],['/style.css','style.css'],['/worker.js','worker.js'],['/optimizer.js','optimizer.js'],['/bill.js','bill.js'],['/qr.js','qr.js']]);
const publicDir = new URL('./public/', import.meta.url);
const secure = req => process.env.NODE_ENV === 'production' || req.socket.encrypted || req.headers['x-forwarded-proto'] === 'https';
const clean = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const cash = value => Number.isSafeInteger(value) && value >= 0 && value <= 1000000000;
function fail(status, message) { throw Object.assign(new Error(message), {status}); }
function token(req) { return /(?:^|;\s*)equipay_sid=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1]; }
function identity(req) {
  const key = token(req);
  return key && query('SELECT u.id,u.name,u.email FROM users u JOIN sessions s ON s.user=u.id WHERE s.token=? AND s.expires>?').get(digest(key), Date.now());
}
function signedIn(req, res, id) {
  const key = secret(32);
  if (token(req)) query('DELETE FROM sessions WHERE token=?').run(digest(token(req)));
  query('INSERT INTO sessions VALUES(?,?,?)').run(digest(key), id, Date.now()+30*day);
  res.setHeader('Set-Cookie','equipay_sid='+key+'; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000'+(secure(req)?'; Secure':''));
  return query('SELECT id,name,email FROM users WHERE id=?').get(id);
}
async function body(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') fail(415,'Envía los datos como JSON.');
  let size=0;
  const chunks=[];
  for await (const chunk of req) {
    size+=chunk.length;
    if(size>65536) fail(413,'La solicitud es demasiado grande.');
    chunks.push(chunk);
  }
  try {
    const data=JSON.parse(Buffer.concat(chunks).toString());
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error();
    return data;
  } catch { fail(400,'Solicitud inválida.'); }
}
function billFor(code,user) {
  const bill=query('SELECT b.* FROM bills b JOIN members m ON m.code=b.code WHERE b.code=? AND m.user=?').get(code,user.id);
  if (!bill) fail(404,'No tienes acceso a esta cuenta.');
  return bill;
}
function view(bill) { return {code:bill.code,title:bill.title,version:bill.version,updated:bill.updated,...JSON.parse(bill.state)}; }
function update(bill,state,version) {
  const write=query('UPDATE bills SET state=?,version=version+1,updated=? WHERE code=? AND version=?').run(JSON.stringify(state),Date.now(),bill.code,version);
  if (!write.changes) fail(409,'Alguien actualizó la cuenta. Revisa los cambios e inténtalo nuevamente.');
  return view(query('SELECT * FROM bills WHERE code=?').get(bill.code));
}
const attempts=new Map();
const dummySalt=secret(16);
function throttle(req) {
  const now=Date.now();
  for (const [ip,entry] of attempts) if(entry.until<=now) attempts.delete(ip);
  const ip=req.socket.remoteAddress;
  const entry=attempts.get(ip)||{count:0,until:now+60000};
  if (++entry.count>20) fail(429,'Espera un minuto antes de volver a intentar.');
  attempts.set(ip,entry);
}

async function api(req,res,path) {
  const method=req.method;
  const user=identity(req);
  if (method==='GET' && path==='/api/session') {
    const lanUrls=Object.values(networkInterfaces()).flat().filter(entry=>entry.family==='IPv4'&&!entry.internal)
      .map(entry=>'http://'+entry.address+':'+server.address().port);
    return {user:user||null,publicUrl:process.env.PUBLIC_URL||null,lanUrls};
  }
  const data=method==='POST' ? await body(req) : {};
  if (method==='POST' && path==='/api/logout') {
    if (token(req)) query('DELETE FROM sessions WHERE token=?').run(digest(token(req)));
    res.setHeader('Set-Cookie','equipay_sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0'+(secure(req)?'; Secure':''));
    return {};
  }
  if (method==='POST' && path==='/api/guest') {
    if (user) return {user};
    throttle(req);
    const name=clean(data.name,50);
    if (!name) fail(400,'Escribe tu nombre.');
    const id=randomUUID();
    query('INSERT INTO users (id,name) VALUES (?,?)').run(id,name);
    return {user:signedIn(req,res,id)};
  }
  if (method==='POST' && ['/api/register','/api/login'].includes(path)) {
    throttle(req);
    const email=clean(data.email,254).toLowerCase();
    const password=typeof data.password==='string'?data.password:'';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length<8 || password.length>128) fail(400,'Ingresa un correo válido y una contraseña de 8 a 128 caracteres.');
    const existing=query('SELECT * FROM users WHERE email=?').get(email);
    if (path.endsWith('/login')) {
      const [salt,hash]=existing?.password.split(':')||[dummySalt,'0'.repeat(128)];
      const key=await scrypt(password,salt,64);
      if (!timingSafeEqual(Buffer.from(hash,'hex'),key)||!existing) fail(401,'Correo o contraseña incorrectos.');
      return {user:signedIn(req,res,existing.id)};
    }
    const name=clean(data.name,50);
    if (!name) fail(400,'Escribe tu nombre.');
    if (existing) fail(409,'Ya existe una cuenta con ese correo.');
    const salt=secret(16);
    const hash=(await scrypt(password,salt,64)).toString('hex');
    const id=user&&!user.email?user.id:randomUUID();
    try {
      if (id===user?.id) {
        if (!query('UPDATE users SET name=?,email=?,password=? WHERE id=? AND email IS NULL').run(name,email,salt+':'+hash,id).changes) fail(409,'Esta sesión ya tiene un perfil.');
      } else query('INSERT INTO users VALUES(?,?,?,?)').run(id,name,email,salt+':'+hash);
    } catch (error) {
      if (String(error.message).includes('UNIQUE')) fail(409,'Ya existe una cuenta con ese correo.');
      throw error;
    }
    return {user:signedIn(req,res,id)};
  }
  const invite=/^\/api\/bills\/([a-f0-9]{20})\/invitation$/.exec(path);
  if (method==='GET'&&invite) {
    const bill=query('SELECT title FROM bills WHERE code=?').get(invite[1]);
    if (!bill) fail(404,'El código de invitación no existe.');
    return {title:bill.title};
  }
  if (!user) fail(401,'Ingresa o continúa como invitado.');
  if (method==='GET' && path==='/api/bills') {
    return query('SELECT b.code,b.title,b.updated,b.state FROM bills b JOIN members m ON b.code=m.code WHERE m.user=? ORDER BY b.updated DESC').all(user.id)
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
    db.exec('BEGIN');
    try {
      query('INSERT INTO bills (code,owner,title,state,updated) VALUES(?,?,?,?,?)').run(code,user.id,title,JSON.stringify(state),Date.now());
      query('INSERT INTO members VALUES(?,?)').run(code,user.id);
      db.exec('COMMIT');
    } catch(error) {db.exec('ROLLBACK');throw error;}
    return view(billFor(code,user));
  }
  const match=/^\/api\/bills\/([a-f0-9]{20})(?:\/(join|edit))?$/.exec(path);
  if (!match) fail(404,'Página no encontrada.');
  const [,code,action]=match;
  if (method==='POST' && action==='join') {
    const bill=query('SELECT * FROM bills WHERE code=?').get(code);
    if (!bill) fail(404,'El código de invitación no existe.');
    if (query('SELECT 1 FROM members WHERE code=? AND user=?').get(code,user.id)) return view(bill);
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
    db.exec('BEGIN');
    try {
      query('INSERT INTO members VALUES(?,?)').run(code,user.id);
      const result=update(bill,state,bill.version);
      db.exec('COMMIT');
      return result;
    } catch(error){db.exec('ROLLBACK');throw error;}
  }
  const bill=billFor(code,user);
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

const server=createServer(async (req,res)=>{
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('Cache-Control','no-store');
  res.setHeader('Content-Security-Policy',"default-src 'self'; frame-ancestors 'none'; img-src 'self' data:; object-src 'none'; base-uri 'none'");
  try {
    const path=new URL(req.url,'http://local').pathname;
    if (path.startsWith('/api/')) {
      const result=await api(req,res,path);
      res.setHeader('Content-Type','application/json; charset=utf-8');
      res.end(JSON.stringify(result));
    } else if (pages.has(path)&&req.method==='GET') {
      const file=pages.get(path);
      res.setHeader('Content-Type',types[file.slice(file.lastIndexOf('.'))]);
      res.end(readFileSync(new URL(file,publicDir)));
    } else fail(404,'Página no encontrada.');
  } catch(error) {
    const status=error.status||500;
    if(status===500) console.error(error);
    res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});
    res.end(JSON.stringify({error:status===500?'Ocurrió un error en el servidor.':error.message}));
  }
});
server.listen(Number(process.env.PORT||3000),process.env.HOST||'0.0.0.0',()=>console.log('Equipay en el puerto '+server.address().port));
