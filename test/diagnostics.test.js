'use strict';

// Diagnostico pasivo con CDP simulado (sin Electron).

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const protobuf = require('protobufjs');
const { attachDiagnostics, MAX_ANOMALIES } = require('../src/diag/attach-diagnostics');
const { wireShape, readPayloadType } = require('../src/diag/wire-shape');
const { describeCheckAliveBody } = require('../src/diag/check-alive-stats');
const { decodeWsFrame } = require('../src/decode/decode-ws-frame');

const PushFrame = protobuf.loadSync(path.join(__dirname, '..', 'src', 'proto', 'webcast.proto')).lookupType('tiktoklive.PushFrame');
const FIXTURE = fs.readFileSync(path.join(__dirname, 'fixtures', 'ws-frame-chat-nonfan.bin'));
const MESSAGES = decodeWsFrame(FIXTURE);
const ROOM = MESSAGES.map((m) => m.data && m.data.common && m.data.common.roomId).find(Boolean);
const wsUrl = (room) => `wss://webcast-ws.tiktok.com/webcast/im/ws_proxy/?room_id=${room}&signature=SECRETO`;
const CHECK_URL = `https://webcast.tiktok.com/webcast/room/check_alive/?room_ids=111,${ROOM}&msToken=SECRETO`;
const HB = Buffer.from(PushFrame.encode({ payloadType: 'hb', payload: Buffer.from('secreto-del-cuerpo') }).finish());
const flush = () => new Promise((resolve) => setImmediate(resolve));

function setup({ body = '{"data":[{"alive":true}]}', bodyError = false } = {}) {
  let time = 0;
  const liveWindow = new EventEmitter();
  const dbg = new EventEmitter();
  dbg.sendCommand = async () => {
    if (bodyError) throw new Error('no body');
    return { body };
  };
  const win = { webContents: new EventEmitter() };
  const reports = [];
  liveWindow.on('diag', (report) => reports.push(report));
  const diag = attachDiagnostics({ liveWindow, win, dbg, now: () => time });
  const cdp = (method, params) => dbg.emit('message', {}, `Network.${method}`, params);
  const frame = (direction, requestId, buf) => cdp(`webSocketFrame${direction}`, {
    requestId, response: { opcode: 2, payloadData: buf.toString('base64') },
  });
  const open = (requestId, url = wsUrl(ROOM)) => cdp('webSocketCreated', { requestId, url });
  return { diag, dbg, win, liveWindow, reports, cdp, frame, open, advance: (ms) => { time += ms; } };
}

test('identifica el socket por requestId, URL y sala con varios simultaneos', () => {
  const t = setup();
  t.open('a');
  t.open('b', 'wss://otro.example/socket');
  t.open('c');
  t.frame('Received', 'a', FIXTURE);
  const s = t.diag.snapshot();
  assert.equal(s.wsCreados, 3);
  assert.equal(s.wsMaxSimultaneos, 3);
  assert.equal(s.wsWebcast, 2);
  assert.equal(s.wsSalaConfirmada, 1);
  assert.match(s.wsDetalle, /1:webcast:confirmado:abierto:rx1/);
  assert.match(s.wsDetalle, /2:ajeno:sin_sala/);
  assert.match(s.wsDetalle, /3:webcast:candidato/);
});

test('cierre y reapertura por la propia pagina', () => {
  const t = setup();
  t.open('a');
  t.diag.connected();
  t.cdp('webSocketClosed', { requestId: 'a' });
  t.open('b');
  t.frame('Received', 'b', FIXTURE);
  assert.deepEqual(t.reports.map((r) => r.datos.motivo), ['ws_cerrado', 'ws_nuevo']);
  const s = t.diag.snapshot();
  assert.equal(s.wsCerrados, 1);
  assert.equal(s.wsAbiertos, 1);
  assert.equal(s.wsSalaConfirmada, 1);
  t.diag.stop();
});

test('memoria acotada aunque se abran muchos sockets', () => {
  const t = setup();
  for (let i = 0; i < 100; i++) t.open(`s${i}`);
  const s = t.diag.snapshot();
  assert.equal(s.wsWebcast, 8);
  assert.equal(s.wsIgnorados, 92);
});

test('heartbeat: intervalo y posible respuesta por tipo dentro de la ventana', () => {
  const t = setup();
  t.open('a');
  for (let i = 0; i < 3; i++) {
    t.frame('Sent', 'a', HB);
    t.advance(100);
    t.frame('Received', 'a', HB);
    t.advance(9900);
  }
  t.advance(5000);
  t.frame('Received', 'a', FIXTURE); // fuera de la ventana
  const s = t.diag.snapshot();
  assert.equal(s.hbEnviados, 3);
  assert.match(s.hbIntervalo, /med=10/);
  assert.equal(s.hbPosiblesRespuestas, 'hb:3/3 demoraMs=100');
  assert.match(s.frxTipos, /msg\[n=1/);
});

test('trafico entrante no cuenta como chat', () => {
  const t = setup();
  t.open('a');
  t.frame('Received', 'a', HB);
  assert.equal(t.diag.snapshot().sUltimoChat, -1);
  t.liveWindow.emit('message', { method: 'WebcastChatMessage' });
  assert.equal(t.diag.snapshot().nChat, 1);
});

test('perdida de observacion: CDP y renderer; nada despues de stop()', () => {
  const t = setup();
  t.diag.connected();
  t.dbg.emit('detach', {}, 'target closed');
  t.win.webContents.emit('render-process-gone', {}, { reason: 'crashed' });
  assert.deepEqual(t.reports.map((r) => r.datos.motivo), ['cdp_desconectado', 'renderer_caido']);
  assert.equal(t.diag.snapshot().cdpDetach, 'target closed');
  t.diag.stop();
  t.dbg.emit('detach', {}, 'target closed');
  assert.equal(t.reports.length, 2);
});

test('anomalias con tope y sin reportes antes de conectar', () => {
  const t = setup();
  t.dbg.emit('detach', {}, 'x');
  assert.equal(t.reports.length, 0);
  t.diag.connected();
  for (let i = 0; i < 100; i++) t.cdp('webSocketFrameError', { errorMessage: 'e' });
  assert.equal(t.reports.length, MAX_ANOMALIES);
  t.diag.stop();
});

test('un evento CDP malformado no lanza', () => {
  const t = setup();
  assert.doesNotThrow(() => t.cdp('webSocketFrameReceived', {}));
});

test('check_alive: cada etapa se cuenta por separado y detecta discrepancia', async () => {
  const t = setup({ body: `{"data":[{"alive":false,"room_id_str":"111"},{"alive":true,"room_id_str":"${ROOM}"}]}` });
  t.open('a');
  t.cdp('requestWillBeSent', { requestId: '1', request: { url: CHECK_URL } });
  t.cdp('responseReceived', { requestId: '1', response: { status: 200 } });
  t.cdp('loadingFinished', { requestId: '1' });
  t.cdp('requestWillBeSent', { requestId: '2', request: { url: CHECK_URL } });
  t.cdp('loadingFailed', { requestId: '2', errorText: 'net::ERR_INTERNET_DISCONNECTED' });
  t.cdp('requestWillBeSent', { requestId: '3', request: { url: CHECK_URL.replace(`111,${ROOM}`, '222') } });
  await flush();
  const s = t.diag.snapshot();
  assert.deepEqual([s.caPedidas, s.caRechazadas, s.caFallidas, s.caRespondidas, s.caFalse], [3, 1, 1, 1, 1]);
  assert.equal(s.caDiscrepancia, true);
  assert.equal(s.caPosicionNuestra, 1);
  assert.equal(s.ultimoErrorRed, 'net::ERR_INTERNET_DISCONNECTED');
});

test('check_alive: fallo de getResponseBody', async () => {
  const t = setup({ bodyError: true });
  t.cdp('requestWillBeSent', { requestId: '1', request: { url: CHECK_URL } });
  t.cdp('loadingFinished', { requestId: '1' });
  await flush();
  assert.equal(t.diag.snapshot().caErrorCuerpo, 1);
});

test('privacidad: ni firmas, ni sala, ni contenido, ni URLs; campos planos', async () => {
  const t = setup();
  t.diag.connected();
  t.open('a');
  t.frame('Received', 'a', FIXTURE);
  t.frame('Sent', 'a', HB);
  t.cdp('webSocketFrameError', { errorMessage: 'fallo en wss://host/?token=SECRETO' });
  t.cdp('requestWillBeSent', { requestId: '1', request: { url: CHECK_URL } });
  t.cdp('loadingFinished', { requestId: '1' });
  await flush();
  const dump = JSON.stringify([t.reports, t.diag.snapshot()]);
  const chat = MESSAGES.find((m) => m.method === 'WebcastChatMessage').data;
  for (const secret of ['SECRETO', 'secreto-del-cuerpo', ROOM, 'wss://', chat.comment, chat.user.uniqueId, chat.user.nickname]) {
    assert.ok(!dump.includes(secret), `no debe aparecer: ${secret}`);
  }
  assert.ok(Object.values(t.diag.snapshot()).every((v) => ['string', 'number', 'boolean'].includes(typeof v)));
  t.diag.stop();
});

test('lectura del envoltorio sin valores y tolerante a basura', () => {
  assert.equal(readPayloadType(FIXTURE), 'msg');
  assert.equal(readPayloadType(Buffer.from([0x07, 0x07])), 'ilegible');
  assert.equal(wireShape(Buffer.from([0x0a, 0x63, 0x01])), '1:!99');
  assert.equal(describeCheckAliveBody('no json', CHECK_URL, ROOM).caEntradas, 0);
});
