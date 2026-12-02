'use strict';

// Ficha tecnica de un frame que decodeWsFrame no pudo leer, para diagnosticar
// en produccion. Solo la FORMA del protobuf (campos y largos): ningun byte del
// cuerpo (puede traer chat de espectadores) ni la query de la URL (lleva firmas).

const path = require('path');
const zlib = require('zlib');
const protobuf = require('protobufjs');
const { wireShape } = require('../diag/wire-shape');

const root = protobuf.loadSync(path.join(__dirname, '..', 'proto', 'webcast.proto'));
const PushFrame = root.lookupType('tiktoklive.PushFrame');
const Response = root.lookupType('tiktoklive.Response');

function withoutQuery(url) {
  return String(url).split('?')[0];
}

// `fase` dice donde se corto: envoltorio -> gzip -> respuesta -> mensaje.
function describeEnvelope(buf) {
  let frame;
  try {
    frame = PushFrame.decode(buf);
  } catch (err) {
    return { fase: 'envoltorio', envelopeError: err.message };
  }
  const { payloadType, payloadEncoding, method, service, payload } = frame;
  const envelope = { payloadType, payloadEncoding, method: String(method), service: String(service) };
  let body = payload;
  try {
    if (payload[0] === 0x1f && payload[1] === 0x8b) body = zlib.gunzipSync(payload);
  } catch (err) {
    return { ...envelope, fase: 'gzip', envelopeError: err.message };
  }
  let fase = 'mensaje';
  try {
    Response.decode(body);
  } catch (_) {
    fase = 'respuesta';
  }
  return { ...envelope, fase, bodyBytes: body.length, bodyShape: wireShape(body) };
}

/** @param {{url?: string, isWebcast: boolean, framesOk: number}} [socket] */
function describeBadFrame(buf, socket) {
  return {
    socket: socket?.url ? withoutQuery(socket.url) : 'desconocido',
    isWebcastSocket: Boolean(socket?.isWebcast),
    framesOk: socket?.framesOk ?? 0,
    bytes: buf.length,
    shape: wireShape(buf),
    ...describeEnvelope(buf),
  };
}

module.exports = { describeBadFrame };
