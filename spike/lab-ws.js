'use strict';

// LABORATORIO, no se distribuye. Conecta a un directo PROPIO con el diagnostico
// activo y provoca fallos a los N segundos de conectar.
//
//   npx electron spike/lab-ws.js <usuario> [--cortar=120] [--mudo=120]
//     [--cdp=120] [--renderer=120] [--red=120:60] [--cada=30]
//
// --cortar  cierra los WebSocket de la pagina (se capturan en su siguiente send)
// --mudo    intenta descartar la entrega (onmessage = null); puede no surtir efecto
// --cdp     desconecta el debugger (se pierde la observacion)
// --renderer mata el proceso de la ventana invisible
// --red=A:D a los A segundos emula sin internet durante D segundos (solo esa ventana)

const { app, BrowserWindow } = require('electron');
const { TikTokLiveClient } = require('../src');

const [username, ...flags] = process.argv.slice(2).filter((a) => !a.endsWith('.js'));
const options = Object.fromEntries(flags.map((f) => f.replace(/^--/, '').split('=')));
const stamp = (event, data) => console.log(JSON.stringify({ ts: new Date().toISOString(), event, ...data }));

if (!username) {
  console.error('Uso: npx electron spike/lab-ws.js <usuario> [--cortar=S] [--mudo=S] [--cdp=S] [--renderer=S] [--red=S:DUR]');
  process.exit(1);
}

const CAPTURE_SOCKETS = `(() => {
  if (window.__labSockets) return;
  window.__labSockets = new Set();
  const send = WebSocket.prototype.send;
  WebSocket.prototype.send = function (data) { window.__labSockets.add(this); return send.call(this, data); };
})()`;

const inPage = (win, code) => win.webContents.executeJavaScript(code);

const ACTIONS = {
  cortar: (win) => inPage(win, '[...(window.__labSockets||[])].map((s) => (s.close(), 1)).length'),
  mudo: (win) => inPage(win, '[...(window.__labSockets||[])].map((s) => (s.onmessage = null, 1)).length'),
  cdp: (win) => win.webContents.debugger.detach(),
  renderer: (win) => win.webContents.forcefullyCrashRenderer(),
};

const liveWindowOf = () => BrowserWindow.getAllWindows().find((w) => /tiktok\.com\/@.+\/live/.test(w.webContents.getURL()));

function schedule(name, seconds, run) {
  setTimeout(async () => {
    const win = liveWindowOf();
    if (!win) return stamp('accion_omitida', { name, motivo: 'sin ventana' });
    try {
      stamp('accion', { name, resultado: await run(win) });
    } catch (err) {
      stamp('accion_fallida', { name, error: err.message });
    }
  }, seconds * 1000);
}

function scheduleOffline(spec) {
  const [at, duration] = spec.split(':').map(Number);
  const conditions = (offline) => ({ offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  const emulate = (offline) => (win) => win.webContents.debugger.sendCommand('Network.emulateNetworkConditions', conditions(offline));
  schedule('red_off', at, emulate(true));
  schedule('red_on', at + duration, emulate(false));
}

app.on('browser-window-created', (_event, win) => {
  win.webContents.on('dom-ready', () => {
    if (win.webContents.getURL().includes('tiktok.com')) inPage(win, CAPTURE_SOCKETS).catch(() => {});
  });
});
app.on('window-all-closed', () => {});

app.whenReady().then(async () => {
  const client = new TikTokLiveClient(username, { diagnostics: true });
  client.on('diag', ({ tipo, datos }) => stamp(`diag_${tipo}`, datos));
  for (const event of ['checkAlive', 'streamEnd', 'disconnected', 'roomChanged']) {
    if (event !== 'checkAlive') client.on(event, () => stamp(event));
  }
  client.on('error', (err) => stamp('error', { mensaje: err.message, frame: err.frame }));

  await client.connect();
  stamp('conectado');
  setInterval(() => stamp('foto', client.getDiagnostics()), Number(options.cada || 30) * 1000);
  for (const [name, run] of Object.entries(ACTIONS)) {
    if (options[name]) schedule(name, Number(options[name]), run);
  }
  if (options.red) scheduleOffline(options.red);
}).catch((err) => {
  stamp('fallo_conexion', { code: err.code, mensaje: err.message });
  app.quit();
});
