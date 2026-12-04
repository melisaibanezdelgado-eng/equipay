const assets = new Set(['/', '/app.js', '/bill.js', '/optimizer.js', '/qr.js', '/style.css', '/worker.js']);
const api = /^\/api\/(?:session|guest|register|login|logout|bills(?:\/[a-f0-9]{20}(?:\/(?:invitation|join|edit))?)?)$/;
function error(status, message) {
  return Response.json({error:message}, {status, headers:{'Cache-Control':'no-store'}});
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.protocol !== 'https:') {
      if (request.method !== 'GET') return error(400,'Usa HTTPS para ingresar a Equipay.');
      url.protocol = 'https:';
      return Response.redirect(url, 308);
    }
    const isApi = api.test(url.pathname);
    if (!isApi && !assets.has(url.pathname)) return error(404,'Página no encontrada.');
    if (request.method !== 'GET' && !(isApi && request.method === 'POST')) return error(405,'Método no permitido.');
    const origin = request.headers.get('Origin');
    if (request.method === 'POST' && origin && origin !== url.origin) return error(403,'Origen no autorizado.');
    try {
      const upstream = new URL(env.EQUIPAY_ORIGIN);
      if (upstream.protocol !== 'https:' || upstream.origin === url.origin) return error(502,'El servidor de Equipay no está disponible.');
      const headers = new Headers();
      const contentType = request.headers.get('Content-Type');
      const cookie = request.headers.get('Cookie')?.match(/(?:^|;\s*)(equipay_sid=[a-f0-9]{64})(?:;|$)/)?.[1];
      if (contentType) headers.set('Content-Type', contentType);
      if (cookie && isApi) headers.set('Cookie', cookie);
      const target = new URL(url.pathname + url.search, upstream.origin);
      const response = await fetch(target, {method:request.method, headers, body:request.body, redirect:'manual'});
      if (response.status >= 300 && response.status < 400) return error(502,'El servidor de Equipay no está disponible.');
      const output = new Headers({'Cache-Control':'no-store'});
      for (const name of ['Content-Type','Content-Security-Policy','X-Content-Type-Options','Referrer-Policy']) {
        const value = response.headers.get(name);
        if (value) output.set(name,value);
      }
      const sessionCookie = response.headers.getSetCookie().find(value => value.startsWith('equipay_sid='));
      if (sessionCookie) output.set('Set-Cookie',sessionCookie);
      if (url.pathname === '/api/session' && response.ok) {
        const session = await response.json();
        return Response.json({...session,publicUrl:url.origin,lanUrls:[]},{headers:output});
      }
      return new Response(response.body,{status:response.status,headers:output});
    } catch {
      return error(502,'No se pudo conectar con Equipay. Inténtalo nuevamente.');
    }
  }
};
