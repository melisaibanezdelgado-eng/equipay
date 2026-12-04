# Equipay

Aplicación web para crear una cuenta compartida, invitar con un código QR, repartir los consumos y buscar promociones. El frontend usa JavaScript y Web Workers. El servidor usa Node.js y SQLite.

**Usar Equipay en línea:** [equipay.cuentas-grupo.workers.dev](https://equipay.cuentas-grupo.workers.dev/)

## Ejecutar en local

Requiere Node.js 24 o superior. La biblioteca QR está incluida en el repositorio.

```bash
node server.mjs
```

Abre http://localhost:3000 desde el mismo equipo. Para probar el QR desde el teléfono, conecta ambos dispositivos a la misma red. Al abrir la invitación desde localhost, Equipay ofrece las direcciones IPv4 locales del servidor. Si hay varias, elige la correspondiente a la red Wi-Fi. El puerto 3000 debe estar accesible desde esa red.

## Alojamiento web

La dirección pública de Equipay usa un Worker como entrada HTTPS. Las cuentas y los consumos se guardan en una base D1 del servidor alojado. Los QR nuevos se generan con el origen público desde el que se abre la app.

- `hosting/worker.mjs` implementa el servidor para Workers. Ejecuta `node hosting/build.mjs` para generar `hosting/dist/index.mjs` con la interfaz incluida. Al desplegar el servidor, conecta una base D1 con el binding `DB` y aplica `hosting/schema.sql`.
- `hosting/gateway.mjs` implementa la entrada pública que conserva la base del servidor existente. Configura `EQUIPAY_ORIGIN` en el entorno del Worker con la URL HTTPS del servidor alojado.
- El directorio local `data/` y las credenciales de despliegue se gestionan fuera del repositorio.

## Publicar el servidor Node.js

Ejecuta `node server.mjs` en un alojamiento que admita Node.js y almacenamiento persistente. Configura `PUBLIC_URL` con el origen HTTPS de la app y `DATA_DIR` con la ruta del volumen persistente. `PORT` y `HOST` permiten cambiar el puerto y la interfaz. El código QR usará el origen de `PUBLIC_URL` cuando esté definido. GitHub aloja el código. La aplicación requiere un servidor en ejecución.

Para una demo en la misma red, puedes usar Windows PowerShell:

```powershell
$env:PUBLIC_URL = 'http://192.168.1.42:3000'
node server.mjs
```

Reemplaza la IP de ejemplo por la IP local del equipo que ejecuta la app.

## Cómo funciona

- Crea una cuenta vacía o únete a una cuenta existente con el enlace, el código o el QR. Cada participante puede agregar consumos y marcar quién los comparte. Los cambios se consultan cada pocos segundos. Si dos personas actualizan la misma versión, la segunda recibe un aviso y ve los cambios recientes.
- Puedes crear un perfil con correo y contraseña, iniciar sesión o continuar como invitado. Una sesión de invitado puede convertirse en perfil y conservar el historial. El historial se guarda en el servidor y se vincula a la identidad de la sesión. El acceso a un enlace de invitación permite unirse y editar esa cuenta.
- El optimizador busca las 3ⁿ asignaciones de hasta 14 productos entre tres formas de pago. Divide el rango entre Web Workers y conserva el mejor ahorro global. En caso de empate, elige la asignación con el índice más bajo. Los descuentos de cada promoción se reparten en pesos enteros sin perder el total.
- En **Descuentos**, abre **Prueba de rendimiento para la evaluación** para comparar un worker con varios. Puedes usar los casos de 4 y 14 productos sin cambiar tu cuenta. Se informa la mediana de tres mediciones por modo, incluido el inicio de los workers.

La aplicación usa pesos chilenos. Los datos del HTML anterior eran locales y deben ingresarse de nuevo si quieres incorporarlos a la aplicación.

## Uso de la cuenta compartida

En **Consumos**, abre un producto para elegir participantes, editar la cantidad o incluir a todos. **Resumen de la cuenta** separa el total, la propina y cuánto corresponde a cada persona.

En **Descuentos**, compara el mejor medio de pago único y la mejor combinación. Al aplicar un plan, la cuenta conserva el medio elegido para cada producto.

En **Estado de los pagos**, registra un solo pagador o varios, revisa quién debe transferir y marca cada transferencia cuando se complete. El historial indica si la cuenta sigue pendiente o está saldada.

La generación del QR usa qrcode-generator de Kazuhiko Arase, con licencia MIT en `public/qr-LICENSE.txt`.
