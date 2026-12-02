'use strict';

// Diagnostico PASIVO de una LiveWindow. Usa su propio listener de CDP: el
// manejador que toma decisiones (live-window.js) no se toca. No hace peticiones
// a TikTok, no emite 'error' y ningun fallo propio sale de aca.

const { decodeWsFrame } = require('../decode/decode-ws-frame');
const { createRoomGuard } = require('../signing/room-guard');
const { createSocketRegistry } = require('./socket-registry');
const { createFrameStats } = require('./frame-stats');
const { createCheckAliveStats } = require('./check-alive-stats');
const { createIntervalStats } = require('./interval-stats');
const { readPayloadType } = require('./wire-shape');

const DIAG_VERSION = 1;
const SUMMARY_EVERY_MS = 5 * 60 * 1000;
const MAX_ANOMALIES = 20;
const MAX_PENDING_REQUESTS = 20;
const BINARY_OPCODE = 2;
const CHECK_ALIVE_PATTERN = /webcast\/room\/check_alive\//;
const METHOD_COUNTERS = {
  WebcastChatMessage: 'nChat',
  WebcastLikeMessage: 'nLike',
  WebcastMemberMessage: 'nMember',
  WebcastSocialMessage: 'nSocial',
  WebcastGiftMessage: 'nGift',
  WebcastRoomUserSeqMessage: 'nViewerSeq',
};

/** Codigos y motivos de Chromium; cualquier otra cosa (URLs, texto libre) se descarta. */
function safeCode(value) {
  const text = String(value || '');
  return /^[A-Za-z0-9_:. -]{1,60}$/.test(text) ? text : 'otro';
}

function attachDiagnostics({ liveWindow, win, dbg, now = Date.now }) {
  const startedAt = now();
  const registry = createSocketRegistry();
  const frames = createFrameStats();
  const checkAlive = createCheckAliveStats(now);
  const roomGuard = createRoomGuard();
  const chat = createIntervalStats();
  const methods = { nChat: 0, nLike: 0, nMember: 0, nSocial: 0, nGift: 0, nViewerSeq: 0, nDesconocido: 0 };
  const host = { rendererMotivo: '', cdpDetach: '', cargaFallida: '', ultimoErrorRed: '', erroresRed: 0, sinRespuesta: 0, frxIlegibles: 0 };
  const checkRequests = new Map(); // requestId -> url
  let connected = false;
  let stopped = false;
  let anomalies = 0;
  let timer = null;

  const safely = (fn) => (...args) => {
    if (stopped) return;
    try { fn(...args); } catch (_) { /* el diagnostico nunca afecta a la conexion */ }
  };

  function snapshot() {
    const at = now();
    return {
      versionDiag: DIAG_VERSION,
      conectado: connected,
      segundos: Math.round((at - startedAt) / 1000),
      ...registry.summary(),
      ...frames.summary(at),
      ...checkAlive.summary(),
      ...methods,
      ...host,
      chatIntervalo: chat.summary(),
      sUltimoChat: chat.last === null ? -1 : Math.round((at - chat.last) / 1000),
    };
  }

  const report = (tipo, datos) => liveWindow.emit('diag', { tipo, datos });

  function anomaly(motivo, extra = {}) {
    if (!connected || anomalies >= MAX_ANOMALIES) return;
    anomalies += 1;
    report('anomalia', { motivo, ...extra, ...snapshot() });
  }

  function onFrame(direction, { requestId, response }) {
    const socket = registry.get(requestId);
    const binary = response.opcode === BINARY_OPCODE;
    const buf = Buffer.from(response.payloadData, binary ? 'base64' : 'utf8');
    const kind = binary ? readPayloadType(buf) : 'texto';
    if (socket) socket[direction === 'sent' ? 'framesOut' : 'framesIn'] += 1;
    frames[direction](socket && socket.isWebcast ? kind : 'ajeno', buf, now());
    if (direction === 'received' && kind === 'msg' && registry.needsRoomProbe(socket)) {
      registry.confirmByMessages(socket, decodeWsFrame(buf));
    }
  }

  function onCheckAliveRequest({ requestId, request }) {
    const url = (request && request.url) || '';
    if (!CHECK_ALIVE_PATTERN.test(url)) return;
    checkAlive.requested();
    if (!roomGuard.acceptsCheckAlive(url)) {
      checkAlive.rejected();
      return;
    }
    if (checkRequests.size >= MAX_PENDING_REQUESTS) checkRequests.delete(checkRequests.keys().next().value);
    checkRequests.set(requestId, url);
  }

  function onCheckAliveFinished({ requestId }) {
    const url = checkRequests.get(requestId);
    if (!url) return;
    checkRequests.delete(requestId);
    dbg.sendCommand('Network.getResponseBody', { requestId })
      .then(safely((res) => checkAlive.body(res.body, url, registry.roomId)))
      .catch(safely(() => checkAlive.bodyError()));
  }

  const cdp = {
    'Network.webSocketCreated': ({ requestId, url }) => {
      const socket = registry.created(requestId, url);
      if (!socket || !socket.isWebcast) return;
      roomGuard.onWebSocket(url);
      anomaly('ws_nuevo', { wsNumero: socket.number });
    },
    'Network.webSocketFrameReceived': (params) => onFrame('received', params),
    'Network.webSocketFrameSent': (params) => onFrame('sent', params),
    'Network.webSocketFrameError': ({ errorMessage }) => {
      registry.totals.errors += 1;
      anomaly('ws_error', { codigo: safeCode(errorMessage) });
    },
    'Network.webSocketClosed': ({ requestId }) => {
      const socket = registry.closed(requestId);
      if (socket && socket.isWebcast) anomaly('ws_cerrado', { wsNumero: socket.number, wsConfirmado: socket.confirmed });
    },
    'Network.requestWillBeSent': onCheckAliveRequest,
    'Network.responseReceived': ({ requestId, response }) => {
      if (checkRequests.has(requestId)) checkAlive.responded(response.status);
    },
    'Network.loadingFailed': ({ requestId, errorText, canceled }) => {
      if (!canceled && /^net::ERR_/.test(errorText || '')) {
        host.erroresRed += 1;
        host.ultimoErrorRed = safeCode(errorText);
      }
      if (checkRequests.delete(requestId)) checkAlive.failed();
    },
    'Network.loadingFinished': onCheckAliveFinished,
  };

  const subscriptions = [
    [dbg, 'message', (_event, method, params) => { if (cdp[method]) cdp[method](params); }],
    [dbg, 'detach', (_event, reason) => {
      host.cdpDetach = safeCode(reason);
      anomaly('cdp_desconectado');
    }],
    [win.webContents, 'render-process-gone', (_event, details) => {
      host.rendererMotivo = safeCode(details && details.reason);
      anomaly('renderer_caido');
    }],
    [win.webContents, 'unresponsive', () => {
      host.sinRespuesta += 1;
      anomaly('renderer_sin_respuesta');
    }],
    [win.webContents, 'did-fail-load', (_event, code, description, _url, isMainFrame) => {
      if (!isMainFrame) return;
      host.cargaFallida = safeCode(`${code} ${description}`);
      anomaly('carga_fallida');
    }],
    [liveWindow, 'message', ({ method }) => {
      const counter = METHOD_COUNTERS[method] || 'nDesconocido';
      methods[counter] += 1;
      if (counter === 'nChat') chat.mark(now());
    }],
    [liveWindow, 'error', (error) => { if (error && error.frame) host.frxIlegibles += 1; }],
  ].map(([emitter, event, handler]) => {
    const wrapped = safely(handler);
    emitter.on(event, wrapped);
    return [emitter, event, wrapped];
  });

  return {
    snapshot,
    connected() {
      if (stopped || connected) return;
      connected = true;
      timer = setInterval(safely(() => report('resumen', snapshot())), SUMMARY_EVERY_MS);
      if (timer.unref) timer.unref();
    },
    /** Antes de destruir la ventana: asi el detach que provocamos nosotros no cuenta. */
    stop() {
      if (stopped) return;
      stopped = true;
      if (timer) clearInterval(timer);
      // Los emisores de la ventana mueren con ella; LiveWindow no. El listener
      // de 'error' se deja: sin ningun listener, un 'error' tardio lanzaria.
      for (const [emitter, event, handler] of subscriptions) {
        if (emitter === liveWindow && event === 'message') emitter.removeListener(event, handler);
      }
    },
  };
}

module.exports = { attachDiagnostics, SUMMARY_EVERY_MS, MAX_ANOMALIES };
