
import {allocate, compareSinglePayment, plan, runSearch} from './optimizer.js';
import {summarizeBill, transfersFor} from './bill.js';

const $ = id => document.getElementById(id);
const money = new Intl.NumberFormat('es-CL',{style:'currency',currency:'CLP'});
const pesos = amount => money.format(amount);
const esc = value => String(value).replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const codePattern = /^[a-f0-9]{20}$/;
const maxWorkers = Math.min(8,navigator.hardwareConcurrency||1);
let user, room, returnFromHistory=false, paymentsVersion, publicUrl, lanUrls=[], pending, authMode, result, poll, editing=false, calculation=false;
const show = id => {
  for (const view of ['home','auth','history','room']) $(view).hidden = view!==id;
  $('nav-login').hidden = Boolean(user) || id === 'auth';
  $('nav-history').hidden = $('nav-logout').hidden = !user;
};
const notice = message => { $('notice').textContent=message; };
function setTheme(theme) {
  const light=theme==='light';
  document.documentElement.dataset.theme=light?'light':'dark';
  $('theme').textContent=light?'Modo oscuro':'Modo claro';
  $('theme').setAttribute('aria-pressed',String(light));
  try {localStorage.setItem('equipay-theme',theme);} catch {}
}
try {setTheme(localStorage.getItem('equipay-theme')==='light'?'light':'dark');} catch {setTheme('dark');}
const discountStatus = message => { $('discount-status').textContent=message; };
function clearResult(message='') {
  result=null;
  $('discount-result').replaceChildren();
  discountStatus(message);
}
async function api(path,data) {
  const init=data===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)};
  const response=await fetch('/api/'+path,init);
  const payload=await response.json();
  if (!response.ok) throw Object.assign(new Error(payload.error),{status:response.status});
  return payload;
}
function homepage() {
  stopPolling();
  returnFromHistory=false;
  pending=null;
  room=null;
  history.replaceState(null,'','/');
  $('welcome').textContent=user
    ? 'Hola, '+user.name+'. '+(user.email?'Puedes encontrar tus cuentas en Historial.':'Ingresaste como invitado. Puedes crear un perfil para conservar el historial en otros dispositivos.')
    : 'Puedes participar como invitado o crear un perfil para ver tu historial en otros dispositivos.';
  show('home');
}
function authenticate(mode='guest') {
  authMode=mode;
  $('auth-heading').textContent={guest:'Continuar como invitado',login:'Iniciar sesión',register:'Crear perfil'}[mode];
  $('auth-help').textContent=pending?.code?'Te invitaron a '+pending.title+'. Usa tu nombre para unirte.':'Usa tu nombre para participar o abre un perfil para recuperar tu historial.';
  const form=$('auth-form');
  const fields={name:mode!=='login',email:mode!=='guest',password:mode!=='guest'};
  for (const [key,visible] of Object.entries(fields)) {
    $('auth-'+key).hidden=!visible;
    form.elements[key].disabled=!visible;
    form.elements[key].required=visible;
  }
  form.elements.password.autocomplete=mode==='register'?'new-password':'current-password';
  if (mode==='register'&&user&&!user.email) form.elements.name.value=user.name;
  $('auth-submit').textContent={guest:'Entrar como invitado',login:'Ingresar',register:'Crear perfil'}[mode];
  $('auth-options').querySelector('[data-action="auth-guest"]').hidden=Boolean(user);
  show('auth');
}
function inviteCode(value) {
  const clean=value.trim();
  if (codePattern.test(clean.toLowerCase())) return clean.toLowerCase();
  try {
    const code=new URL(clean).searchParams.get('join')?.toLowerCase();
    if (codePattern.test(code||'')) return code;
  } catch {}
  throw new Error('Pega un enlace de Equipay o un código válido.');
}
async function openIntent(intent) {
  pending=intent;
  if (!user) {
    if (intent.code) intent.title=(await api('bills/'+intent.code+'/invitation')).title;
    authenticate();
    return;
  }
  let next;
  if (intent.code) {
    const path='bills/'+intent.code+'/join';
    try {next=await api(path,{});}
    catch(error){
      if (error.status!==422||!confirm('Tu nombre ya está en esta cuenta. ¿Quieres recuperar los consumos asignados a ese nombre?')) throw error;
      next=await api(path,{linkByName:true});
    }
  } else next=await api('bills',{title:intent.title});
  pending=null;
  setRoom(next);
}
function stopPolling() { clearInterval(poll); }
async function refresh(code) {
  const next=await api('bills/'+code);
  if (room?.code===code&&next.version>room.version) {
    const tipChanged=next.tip!==room.tip;
    const before=JSON.stringify(room.items.map(({id,price})=>[id,price]));
    const after=JSON.stringify(next.items.map(({id,price})=>[id,price]));
    room=next;
    if ((before!==after||tipChanged)&&result) clearResult('Cambió la cuenta. Vuelve a buscar el descuento.');
    renderBill();
  }
}
function setRoom(next) {
  stopPolling();
  room=next;
  $('add-consumption').open=false;
  returnFromHistory=false;
  history.replaceState(null,'','/?join='+next.code);
  renderBill();
  renderPromos();
  clearResult();
  $('timings').replaceChildren();
  tab('bill');
  show('room');
  poll=setInterval(()=>{if(!editing)refresh(next.code).catch(()=>{});},2200);
}
async function edit(data) {
  if (!room||editing) throw new Error('Espera a que se guarde el cambio anterior.');
  editing=true;
  const code=room.code;
  try {
    const next=await api('bills/'+code+'/edit',{version:room.version,...data});
    if (room?.code!==code) return;
    room=next;
    if (['add','edit-item','remove','tip'].includes(data.action)) clearResult();
    renderBill();
  } catch(error) {
    if (error.status===409) await refresh(code);
    throw error;
  } finally { editing=false; }
}
function renderItems() {
  const root=$('items');
  const count=room.items.length;
  $('item-count').textContent=count===1?'1 producto':count+' productos';
  const contentKey=JSON.stringify([room.code,room.items,room.people,room.plan]);
  if (root.dataset.contentKey===contentKey) return;
  const expanded=new Set(root.dataset.room===room.code
    ? Array.from(root.querySelectorAll('details[open]'),element=>element.dataset.item) : []);
  const active=root.contains(document.activeElement)?document.activeElement.dataset:null;
  root.dataset.room=room.code;
  root.dataset.contentKey=contentKey;
  root.innerHTML=count?room.items.map(item=>{
    const quantity=item.quantity||1;
    const selected=room.people.filter(person=>item.people.includes(person.id));
    const names=selected.map(person=>esc(person.name));
    const all=selected.length>0&&selected.length===room.people.length;
    const caption=all?'Entre todos':names.length
      ? names.slice(0,2).join(', ')+(names.length>2?' y '+(names.length-2)+' más':'')
      : 'Sin asignar';
    const method=room.plan?.[item.id];
    const assigned=room.people.map(person=>'<button class="chip person-choice" aria-pressed="'+item.people.includes(person.id)+'" data-action="toggle" data-item="'+item.id+'" data-person="'+person.id+'">'+esc(person.name)+'</button>').join('');
    return '<details class="consumption" data-item="'+item.id+'"'+(expanded.has(item.id)?' open':'')+'>'+
      '<summary class="consumption-summary"><span class="consumption-meta"><strong>'+esc(item.name)+'</strong><span class="'+(selected.length?'muted':'unassigned')+'">'+caption+'</span></span>'+
      '<span class="consumption-price"><strong>'+pesos(item.price)+'</strong>'+(quantity>1?'<small>'+quantity+' × '+pesos(item.unitPrice)+'</small>':'')+'</span></summary>'+
      '<div class="consumption-body"><div class="assignment-heading"><strong>¿Quién comparte?</strong><button class="quiet" data-action="share-all" data-item="'+item.id+'"'+(all?' disabled':'')+'>'+(all?'Todos incluidos':'Incluir a todos')+'</button></div>'+
      '<div class="assignment-options">'+assigned+'</div>'+
      (method?'<p class="muted consumption-method">Pagar con '+esc(method)+(item.discount?' · Ahorro '+pesos(item.discount):'')+'</p>':'')+
      '<div class="consumption-actions"><button class="secondary" data-action="edit-item" data-item="'+item.id+'">Editar producto</button><button class="quiet remove-item" data-action="remove" data-item="'+item.id+'">Quitar</button></div></div></details>';
  }).join(''):'<p class="muted consumption-empty">Aún no hay consumos. Agrega el primer producto.</p>';
  if (active?.action) {
    const matching=Array.from(root.querySelectorAll('button[data-action]')).find(button=>button.dataset.action===active.action&&button.dataset.item===active.item&&button.dataset.person===active.person);
    if (!matching?.disabled) matching?.focus({preventScroll:true});
  }
}
function renderBill() {
  $('room-title').textContent=room.title;
  $('room-people').textContent=room.people.map(person=>person.name+(person.id===user.id?' (tú)':'')).join(' · ');
  document.querySelectorAll('[data-action="tip"]').forEach(button=>button.setAttribute('aria-pressed',String(Number(button.dataset.tip)===room.tip)));
  $('people-list').innerHTML=room.people.map(person=>'<span class="person">'+esc(person.name)+(person.id===user.id?' (tú)':'')+(person.manual?'<button class="quiet" data-action="remove-person" data-person="'+person.id+'" aria-label="Quitar a '+esc(person.name)+'">Quitar</button>':'')+'</span>').join('');
  const total=summarizeBill(room);
  renderItems();
  renderAmounts(total);
  renderPayments(total);
}
function renderAmounts(total) {
  const rows=[
    ['Productos',pesos(total.subtotal)],
    ...(total.discount?[['Descuentos','−'+pesos(total.discount)]]:[]),
    ['Propina ('+room.tip+'%)',pesos(total.tip)]
  ];
  $('bill-total').innerHTML='<dl class="bill-breakdown">'+rows.map(([label,amount])=>'<div><dt>'+label+'</dt><dd>'+amount+'</dd></div>').join('')+
    '<div class="bill-grand-total"><dt>Total de la cuenta</dt><dd>'+pesos(total.total)+'</dd></div></dl>';
  const target=$('totals');
  if (!room.items.length) {
    target.innerHTML='<p class="muted amount-note">Agrega un producto para calcular el reparto.</p>';
    return;
  }
  if (total.unassigned.length) {
    target.innerHTML='<p class="amount-note allocation-note">Falta asignar: '+total.unassigned.map(esc).join(', ')+'. Abre cada consumo para elegir quién lo comparte.</p>';
    return;
  }
  target.innerHTML='<ul class="person-amounts">'+total.balances.map(person=>{
    const description=!person.share?'Sin monto por pagar':person.tipShare?'Incluye '+pesos(person.tipShare)+' de propina':'';
    return '<li><div class="person-amount-name"><strong>'+esc(person.name)+(person.id===user.id?' <span class="muted">(tú)</span>':'')+'</strong>'+
      (description?'<small>'+description+'</small>':'')+'</div><strong class="person-amount">'+pesos(person.share)+'</strong></li>';
  }).join('')+'</ul>';
}
function paymentMessage(total) {
  if (total.unassigned.length) return 'Asigna todos los productos para calcular las transferencias.';
  if (total.paid<total.total) return 'Falta registrar '+pesos(total.total-total.paid)+' en pagos.';
  if (total.paid>total.total) return 'Los pagos superan el total en '+pesos(total.paid-total.total)+'.';
  return '';
}
function renderPayments(total) {
  const container=$('payment-summary');
  container.hidden=!room.items.length;
  if (container.hidden) {container.replaceChildren();return;}
  const payer=total.ready||total.paid===total.total ? total.balances.find(person=>person.paid>0&&person.paid===total.total):null;
  const transfers=transfersFor(total);
  const done=transfer=>room.settled||room.completedTransfers?.includes(transfer.id);
  const pending=transfers.filter(transfer=>!done(transfer));
  const rows=total.balances.map(person=>{
    if (!person.share&&!person.paid) return '';
    const owes=pending.filter(transfer=>transfer.fromId===person.id).reduce((sum,transfer)=>sum+transfer.amount,0);
    const status=!total.ready?(person.paid?'Pago registrado':'Por confirmar')
      :owes?'Pendiente '+pesos(owes):person.paid>=person.share?'Ya pagó':'Transferencia registrada';
    return '<li class="payment-row"><span><strong>'+esc(person.name)+'</strong><small>Su parte: '+pesos(person.share)+(person.paid?' · Pagó al local: '+pesos(person.paid):'')+'</small></span><span class="payment-status '+(total.ready&&!owes?'paid':'')+'">'+status+'</span></li>';
  }).join('');
  container.innerHTML='<h3>Estado de los pagos</h3><p class="payment-lead">'+(payer?'<strong>'+esc(payer.name)+'</strong> pagó toda la cuenta · '+pesos(total.total):'Pagos al local: '+pesos(total.paid)+' de '+pesos(total.total))+'</p>'+
    '<button class="secondary" data-action="payments">'+(total.paid?'Editar quién pagó':'Registrar quién pagó')+'</button>'+
    (rows?'<ul class="payment-list">'+rows+'</ul>':'')+
    (total.ready?(room.settled?'<p><strong>Cuenta saldada</strong></p>':
      (transfers.length?'<h3>Transferencias del grupo</h3><ul class="payment-list">'+transfers.map(transfer=>'<li class="payment-row"><span><strong>'+esc(transfer.from)+' a '+esc(transfer.to)+'</strong><small>'+pesos(transfer.amount)+(done(transfer)?' · Pagada':' · Pendiente')+'</small></span><button class="quiet" data-action="transfer" data-transfer="'+transfer.id+'" data-value="'+!done(transfer)+'">'+(done(transfer)?'Desmarcar':'Marcar pagada')+'</button></li>').join('')+'</ul>':'<p>Todos pagaron su parte. No hay transferencias pendientes.</p>'))+
      '<div class="row"><button class="secondary" data-action="settled">'+(room.settled?'Reabrir cuenta':'Marcar cuenta saldada')+'</button><button class="quiet" data-action="share-summary">Compartir resumen</button></div>':'<p>'+paymentMessage(total)+'</p>');
}
function updatePaymentFields() {
  const single=$('payment-mode').value==='single';
  $('payment-single').hidden=!single;
  $('payment-payer').disabled=!single;
  $('payment-multiple').hidden=single;
  $('payments-people').querySelectorAll('input').forEach(input=>{input.disabled=single;});
}
function paymentDialog() {
  paymentsVersion=room.version;
  const total=summarizeBill(room);
  const payers=total.balances.filter(person=>person.paid>0);
  const single=!payers.length||(payers.length===1&&payers[0].paid===total.total);
  $('payments-error').textContent='';
  $('payment-mode').value=single?'single':'multiple';
  $('payment-payer').innerHTML='<option value="">Selecciona una persona</option>'+room.people.map(person=>'<option value="'+person.id+'">'+esc(person.name)+'</option>').join('');
  $('payment-payer').required=true;
  if (payers.length===1) $('payment-payer').value=payers[0].id;
  $('payment-total').textContent='Total de la cuenta: '+pesos(total.total);
  $('payments-people').innerHTML=room.people.map(person=>'<label>'+esc(person.name)+'<input name="'+person.id+'" type="number" min="0" max="72000000000" step="1" inputmode="numeric" value="'+(room.payments?.[person.id]||'')+'"></label>').join('');
  updatePaymentFields();
  $('payments-dialog').showModal();
}
async function shareSummary() {
  const summary=summarizeBill(room);
  const transfers=transfersFor(summary);
  const lines=[room.title+' · '+pesos(summary.total),...summary.balances.map(person=>person.name+': '+pesos(person.share))];
  if (room.settled) lines.push('Cuenta saldada.');
  else lines.push(...transfers.map(t=>t.from+' → '+t.to+': '+pesos(t.amount)+(room.completedTransfers?.includes(t.id)?' (pagada)':' (pendiente)')));
  const text=lines.join('\n');
  if (navigator.share) {
    try {await navigator.share({title:room.title,text});return;}
    catch(error){if(error.name==='AbortError')return;}
  }
  try {await navigator.clipboard.writeText(text);notice('Resumen copiado.');}
  catch {window.prompt('Copia el resumen de la cuenta',text);}
}

function tab(view) {
  for (const id of ['bill','discount']) {
    $(id+'-tab').hidden=id!==view;
    document.querySelector('[data-action="'+id+'-tab"]').setAttribute('aria-pressed',String(id===view));
  }
}
async function historyPage(fromBrowser=false) {
  if (!user) { authenticate('login');return; }
  const wasInRoom=Boolean(room)&&!$('room').hidden;
  if (wasInRoom&&!fromBrowser) {
    history.pushState({equipayHistory:true},'','/?view=historial');
    returnFromHistory=true;
  }
  $('history-back').hidden=!returnFromHistory;
  if (returnFromHistory) $('history-back').textContent='Volver a '+room.title;
  show('history');
  $('history-list').textContent='Cargando historial…';
  $('history-note').textContent=user.email?'Tus cuentas creadas y las que compartieron contigo.':'Tu historial como invitado se conserva en este navegador. Crea un perfil para consultarlo desde otros dispositivos.';
  const bills=await api('bills');
  if ($('history').hidden) return;
  $('history-list').innerHTML=(user.email?'':'<p><button class="secondary" data-action="auth-register">Crear perfil con mi historial</button></p>')+(bills.length?bills.map(bill=>'<div class="history-item split"><div><b>'+esc(bill.title)+'</b><div class="muted">'+bill.itemCount+' productos · '+pesos(bill.total)+' · '+(bill.settled?'Saldada':'Pendiente')+' · '+new Date(bill.updated).toLocaleDateString('es-CL')+'</div></div><button class="secondary" data-action="open" data-code="'+bill.code+'">Abrir</button></div>').join(''):'<p>Todavía no tienes cuentas.</p>');
}
function drawInvite() {
  const origin=$('network').value;
  const link=new URL('/', origin);
  link.searchParams.set('join',room.code);
  $('invite-link').value=link.href;
  $('invite-target').href=link.href;
  $('invite-origin').textContent=link.origin;
  $('invite-help').open=false;
  $('invite-code').textContent='Código: '+room.code;
  $('qr').replaceChildren();
  if (isLoopback(link.hostname)) {
    $('invite-notice').textContent='No hay una dirección Wi-Fi disponible para crear un QR. Conecta este equipo a la red o abre la app desde su dirección publicada.';
    return;
  }
  if (typeof globalThis.qrcode !== 'function') {
    $('invite-notice').textContent='El QR no se pudo cargar. Puedes compartir el enlace o el código.';
    return;
  }
  try {
    const qr=globalThis.qrcode(0,'M');
    qr.addData(link.href);
    qr.make();
    const canvas=document.createElement('canvas');
    const padding=4, size=qr.getModuleCount();
    const scale=Math.max(3,Math.floor(300/(size+2*padding)));
    canvas.width=canvas.height=(size+padding*2)*scale;
    canvas.setAttribute('role','img');
    canvas.setAttribute('aria-label','QR para abrir la cuenta '+room.title);
    const ctx=canvas.getContext('2d');
    ctx.fillStyle='white';ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.fillStyle='black';
    for(let y=0;y<size;y++) for(let x=0;x<size;x++) if(qr.isDark(y,x))ctx.fillRect((x+padding)*scale,(y+padding)*scale,scale,scale);
    $('qr').append(canvas);
    $('invite-notice').textContent=lanUrls.includes(link.origin)
      ? 'El teléfono y este equipo deben estar en la misma red Wi-Fi. Usa el QR que aparece aquí y mantén Equipay abierto.'
      : 'El QR abre esta cuenta de Equipay.';
  } catch { $('invite-notice').textContent='No se pudo generar el QR. Copia el enlace de invitación.'; }
}
function isLoopback(host) {
  return host==='localhost'||host==='[::1]'||host.startsWith('127.');
}
async function invitation() {
  ({publicUrl,lanUrls}=await api('session'));
  const sharedOrigin=publicUrl ? new URL(publicUrl).origin : null;
  const candidates=sharedOrigin ? [sharedOrigin] : isLoopback(location.hostname) ? lanUrls : [location.origin,...lanUrls];
  const origins=[...new Set(candidates.length ? candidates : [location.origin])];
  $('network').innerHTML=origins.map(url=>'<option>'+esc(url)+'</option>').join('');
  $('network-picker').hidden=origins.length<2;
  drawInvite();
  $('invite-heading').textContent='Invita a '+room.title;
  $('invite').showModal();
}
function renderPromos() {
  $('promo-list').innerHTML=Array.from({length:3},(_,i)=>'<fieldset class="promo"><legend>Forma de pago '+(i+1)+'</legend><label>Nombre (opcional)<input name="name'+i+'" maxlength="40" placeholder="Ej. Tarjeta del banco"></label><label>Descuento (%)<input name="rate'+i+'" type="number" min="0" max="100" step="any" placeholder="Ej. 25"></label><details><summary>Agregar condiciones</summary><label>Compra mínima ($)<input name="min'+i+'" type="number" min="0" max="1000000000" step="1"></label><label>Tope de ahorro ($)<input name="cap'+i+'" type="number" min="0" max="1000000000" step="1"></label></details></fieldset>').join('');
}
function promotions() {
  const fields=new FormData($('promos'));
  return Array.from({length:3},(_,i)=>{
    const name=fields.get('name'+i).trim(), rate=fields.get('rate'+i);
    const min=fields.get('min'+i), cap=fields.get('cap'+i);
    const available=Boolean(name||rate||min||cap);
    return {name:name||(available?'Medio '+(i+1):'Pago sin promoción'),available,rate:Number(rate),min:Number(min),cap:cap===''?Infinity:Number(cap)};
  });
}
function searchInput() {
  const items=room?.items||[];
  if(!items.length) throw new Error('Agrega al menos un producto para calcular descuentos.');
  return {items,promos:promotions(),code:room.code,tip:room.tip};
}
function signature({items,promos,code,tip}) {
  return JSON.stringify([code,items.map(({id,name,price})=>[id,name,price]),promos,tip]);
}
async function measure(action) {
  if (calculation) return;
  calculation=true;
  $('calculate').disabled=$('benchmark').disabled=true;
  try {await action();} finally {calculation=false;$('calculate').disabled=$('benchmark').disabled=false;}
}
function singlePayment(input,prices,subtotal,total) {
  const ranked=compareSinglePayment(subtotal,input.promos);
  const configured=ranked.filter(option=>input.promos[option.index].available);
  const options=configured.length?configured:[ranked[0]];
  const winner=options[0];
  const winners=options.filter(option=>option.discount===winner.discount);
  const method=input.promos[winner.index].name;
  const names=winners.map(option=>esc(input.promos[option.index].name)).join(', ');
  const title=winners.length>1?'Empate: '+names:esc(method);
  const html='<p><strong>'+title+'</strong></p><p>Pagas <strong>'+pesos(total(winner.discount))+'</strong> · Ahorro en productos '+pesos(winner.discount)+'</p>'+
    '<ul>'+options.map(({index,discount})=>'<li>'+esc(input.promos[index].name)+' · '+pesos(total(discount))+(subtotal<input.promos[index].min?' (no alcanza el mínimo)':'')+'</li>').join('')+'</ul>';
  return {discounts:allocate(winner.discount,prices),methods:prices.map(()=>method),html};
}
async function calculate() {
  clearResult();
  await measure(async()=>{
    const input=searchInput(), key=signature(input);
    const prices=input.items.map(item=>item.price);
    const subtotal=prices.reduce((sum,price)=>sum+price,0);
    const total=discount=>subtotal-discount+Math.round((subtotal-discount)*input.tip/100);
    const single=singlePayment(input,prices,subtotal,total);
    let combined=null;
    let combinedHtml='<p>La búsqueda combinada admite hasta 14 líneas de productos.</p>';
    if (prices.length<=14) {
      discountStatus('Comparando las formas de pago…');
      try {
        const winner=await runSearch(prices,input.promos,Math.min(4,maxWorkers));
        if (!room||room.code!==input.code) return;
        if (signature(searchInput())!==key) throw new Error('Cambió la cuenta o una promoción. Vuelve a buscar.');
        const proposed=plan(input.items,input.promos,winner.idx);
        const methods=new Map();
        const groups=proposed.groups.filter(group=>group.items.length);
        proposed.groups.forEach((group,i)=>group.items.forEach(item=>methods.set(item.id,input.promos[i].name)));
        combined={discounts:proposed.discounts,methods:input.items.map(item=>methods.get(item.id))};
        combinedHtml='<p>Pagas <strong>'+pesos(total(winner.best))+'</strong> · Ahorro en productos '+pesos(winner.best)+'</p>'+
          '<p>'+groups.length+' '+(groups.length===1?'pago':'pagos')+'</p>'+
          proposed.groups.map((group,i)=>group.items.length?'<div class="result-line"><b>'+esc(input.promos[i].name)+'</b><p>'+group.items.map(item=>esc(item.name)).join(', ')+' · '+pesos(group.subtotal-group.discount)+' en productos</p></div>':'').join('');
      } catch(error) {
        if (!room||room.code!==input.code) return;
        if (signature(searchInput())!==key) {discountStatus('Cambió la cuenta o una promoción. Vuelve a buscar.');return;}
        combinedHtml='<p>'+esc(error.message)+'</p>';
      }
    }
    if (!room||room.code!==input.code||signature(searchInput())!==key) return;
    discountStatus('');
    result={key,single,combined};
    $('discount-result').innerHTML='<p class="muted">Totales con '+input.tip+'% de propina. El ahorro mostrado corresponde al descuento sobre los productos.</p>'+
      '<div class="columns"><article class="card"><h3>Un solo medio</h3>'+single.html+'<button data-action="apply" data-plan="single">Aplicar este plan</button></article>'+
      '<article class="card"><h3>Mejor combinación</h3>'+combinedHtml+(combined?'<button data-action="apply" data-plan="combined">Aplicar este plan</button>':'')+'</article></div>';
  });
}
async function benchmark() {
  await measure(async()=>{
    const out=$('timings');
    try {
      const sample=$('sample').value;
      const count=Number($('workers').value);
      if (count<2) throw new Error('Se necesitan dos procesadores lógicos para comparar.');
      const input=sample==='current'?searchInput():{
        items:[10990,12990,15990,5990,7490,11490,3490,4990,9490,6490,13490,3990,2890,3190].slice(0,Number(sample)).map(price=>({price})),
        promos:[{rate:40,cap:20000,min:15000},{rate:25,cap:15000,min:10000},{rate:10,cap:5000,min:0}]
      };
      if(input.items.length>14) throw new Error('Usa hasta 14 productos para comparar el rendimiento.');
      const prices=input.items.map(item=>item.price), serial=[], parallel=[];
      for(let i=0;i<3;i++){
        out.textContent='Comparación '+(i+1)+' de 3…';
        if (i===1) parallel.push(await runSearch(prices,input.promos,count));
        serial.push(await runSearch(prices,input.promos,1));
        if(i!==1) parallel.push(await runSearch(prices,input.promos,count));
      }
      const best=serial[0];
      if([...serial,...parallel].some(value=>value.best!==best.best||value.idx!==best.idx))throw new Error('Los resultados difieren.');
      const median=values=>values.map(value=>value.ms).sort((a,b)=>a-b)[1];
      const a=median(serial),b=median(parallel);
      out.textContent=(3**prices.length).toLocaleString('es-CL')+' combinaciones por ejecución. Ambos modos obtuvieron '+pesos(best.best)+' de ahorro con la misma asignación. Medianas (incluyen inicio de workers): '+a.toFixed(2)+' ms secuencial, '+b.toFixed(2)+' ms paralelo. Aceleración: '+(b>0?(a/b).toFixed(2)+'×':'fuera de la resolución del reloj')+'.';
    } catch(error) {out.textContent=error.message;}
  });
}
const actions={
  home:homepage, history:()=>historyPage(),
  'history-back':()=>{if(returnFromHistory&&room)history.back();},
  theme:()=>setTheme(document.documentElement.dataset.theme==='light'?'dark':'light'),
  logout:async()=>{await api('logout',{});user=null;homepage();},
  'auth-guest':()=>authenticate('guest'),'auth-login':()=>authenticate('login'),'auth-register':()=>authenticate('register'),
  invite:invitation,
  copy:async()=>{
    const link=$('invite-link');link.select();
    try {await navigator.clipboard.writeText(link.value);$('invite-notice').textContent='Enlace copiado.';}
    catch {
      const copied=document.execCommand('copy');
      $('invite-notice').textContent=copied?'Enlace copiado.':'Seleccionamos el enlace. Cópialo con el comando de tu dispositivo.';
    }
  },
  'bill-tab':()=>tab('bill'),'discount-tab':()=>tab('discount'),
  open:async button=>setRoom(await api('bills/'+button.dataset.code)),
  payments:paymentDialog,
  'close-payments':()=>$('payments-dialog').close(),
  'close-item':()=>$('item-editor').close(),
  'share-summary':shareSummary,
  settled:()=>edit({action:'settled',value:!room.settled}),
  transfer:button=>edit({action:'transfer',transfer:button.dataset.transfer,value:button.dataset.value==='true'}),
  'share-all':button=>edit({action:'share-all',item:button.dataset.item}),
  'edit-item':button=>{
    const item=room.items.find(entry=>entry.id===button.dataset.item);
    if (!item) return;
    const fields=$('edit-item').elements;
    fields.item.value=item.id;
    fields.name.value=item.name;
    fields.price.value=item.unitPrice??item.price;
    fields.quantity.value=item.quantity??1;
    $('item-error').textContent='';
    $('item-editor').showModal();
  },
  remove:button=>edit({action:'remove',item:button.dataset.item}),
  tip:button=>edit({action:'tip',tip:Number(button.dataset.tip)}),
  'remove-person':button=>edit({action:'remove-person',person:button.dataset.person}),
  toggle:button=>edit({action:'toggle',item:button.dataset.item,person:button.dataset.person}),
  apply:async button=>{
    const selected=result?.[button.dataset.plan];
    if (!selected||signature(searchInput())!==result.key) throw new Error('Vuelve a calcular antes de aplicar los descuentos.');
    await edit({action:'discount',discounts:selected.discounts,methods:selected.methods});
    tab('bill');notice('Plan de pago aplicado a la cuenta compartida.');
  }, benchmark
};
document.addEventListener('click',async event=>{
  const button=event.target.closest('[data-action]');
  if(!button)return;
  notice('');
  try {await actions[button.dataset.action]?.(button);} catch(error){notice(error.message);}
});
const forms={
  'create-room':data=>openIntent({title:data.title}),
  'join-room':data=>openIntent({code:inviteCode(data.invite)}),
  'auth-form':async data=>{
    ({user}=await api(authMode,data));
    $('auth-form').reset();
    if (pending) {
      try {await openIntent(pending);} catch(error){homepage();throw error;}
    } else homepage();
  },
  'add-person':async data=>{await edit({action:'add-person',name:data.name});$('add-person').reset();},
  'add-item':async data=>{await edit({action:'add',name:data.name,price:Number(data.price),quantity:Number(data.quantity)});$('add-item').reset();$('add-consumption').open=false;$('add-consumption').querySelector('summary').focus({preventScroll:true});},
  'edit-item':async data=>{
    await edit({action:'edit-item',item:data.item,name:data.name,price:Number(data.price),quantity:Number(data.quantity)});
    $('item-editor').close();
  },
  'payments-form':async data=>{
    if (room.version!==paymentsVersion) {
      $('payments-dialog').close();
      paymentDialog();
      throw new Error('Cambió la cuenta. Revisa y vuelve a ingresar los pagos.');
    }
    const total=summarizeBill(room).total;
    const amounts=room.people.map(person=>data.mode==='single'?(person.id===data.payer?total:0):Number(data[person.id]||0));
    await edit({action:'payments',amounts,version:paymentsVersion});
    $('payments-dialog').close();
  },
  promos:calculate
};
document.addEventListener('submit',async event=>{
  const action=forms[event.target.id];
  if(!action)return;
  event.preventDefault();
  notice('');
  const button=event.submitter;
  if(button)button.disabled=true;
  try {await action(Object.fromEntries(new FormData(event.target)));}
  catch(error){if(event.target.id==='promos')discountStatus(error.message);else if(event.target.id==='edit-item')$('item-error').textContent=error.message;else if(event.target.id==='payments-form')$('payments-error').textContent=error.message;else notice(error.message);}
  finally {if(button)button.disabled=false;}
});
$('network').addEventListener('change',drawInvite);
$('payment-mode').addEventListener('change',updatePaymentFields);
$('promos').addEventListener('input',()=>clearResult());
window.addEventListener('popstate',()=>{
  if (!room||!returnFromHistory) return;
  if (history.state?.equipayHistory) historyPage(true).catch(error=>notice(error.message));
  else {show('room');refresh(room.code).catch(error=>notice(error.message));}
});
$('promos').addEventListener('invalid',event=>{const details=event.target.closest('details');if(details)details.open=true;},true);
$('workers').innerHTML=maxWorkers<2?'<option>1</option>':Array.from({length:maxWorkers-1},(_,i)=>'<option>'+(i+2)+'</option>').join('');
$('workers').value=String(Math.min(4,maxWorkers));
try {
  ({user,publicUrl,lanUrls}=await api('session'));
  const code=new URLSearchParams(location.search).get('join');
  if(codePattern.test(code||'')) await openIntent({code});else homepage();
} catch(error){homepage();notice(error.message);}
