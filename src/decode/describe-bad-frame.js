'use strict';

// Ficha tecnica de un frame que decodeWsFrame no pudo leer, para diagnosticar
// en produccion. Solo envoltorio y primeros bytes: nunca el cuerpo completo
// (puede traer chat de espectadores) ni la query de la URL (lleva firmas).

const path = require('path');
const zlib = require('zlib');
const protobuf = require('protobufjs');

const PushFrame = protobuf.loadSync(path.join(__dirname, '..', 'proto', 'webcast.proto')).lookupType('tiktoklive.PushFrame');

const SAMPLE_BYTES = 24;

function sampleHex(buf) {
  return buf.subarray(0, SAMPLE_BYTES).toString('hex');
}

function withoutQuery(url) {
  return String(url).split('?')[0];
}

function describeEnvelope(buf) {
  try {
    const { payloadType, payloadEncoding, method, service, payload } = PushFrame.decode(buf);
    const isGzip = payload[0] === 0x1f && payload[1] === 0x8b;
    const body = isGzip ? zlib.gunzipSync(payload) : payload;
    return {
      payloadType,
      payloadEncoding,
      method: String(method),
      service: String(service),
      bodyBytes: body.length,
      bodyHead: sampleHex(body),
    };
  } catch (err) {
    return { envelopeError: err.message };
  }
}

/** @param {{url?: string, isWebcast: boolean, framesOk: number}} [socket] */
function describeBadFrame(buf, socket) {
  return {
    socket: socket?.url ? withoutQuery(socket.url) : 'desconocido',
    isWebcastSocket: Boolean(socket?.isWebcast),
    framesOk: socket?.framesOk ?? 0,
    bytes: buf.length,
    head: sampleHex(buf),
    ...describeEnvelope(buf),
  };
}

module.exports = { describeBadFrame };
