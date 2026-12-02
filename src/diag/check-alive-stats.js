'use strict';

// Donde se corta check_alive: pedida -> rechazada | fallida | respondida ->
// error de cuerpo | alive si/no/desconocido. Solo observa; la decision sigue
// siendo la de classify-check-alive.js.

const { urlRoomIds } = require('../signing/room-guard');
const { classifyCheckAliveBody } = require('../signing/classify-check-alive');

const SAFE_KEY = /^[a-z_]{1,20}$/i;
const ID_KEY = /room_?id|id_str/i;
const MAX_KEYS = 10;

/** Forma de la respuesta frente a nuestra sala. Nunca devuelve ids ni valores. */
function describeCheckAliveBody(rawBody, url, roomId) {
  const queryIds = urlRoomIds(url) || [];
  const shape = {
    caIdsEnQuery: queryIds.length,
    caPosicionNuestra: queryIds.indexOf(roomId),
    caEntradas: 0,
    caClaves: '',
    caEntradaNuestra: -1,
    caDiscrepancia: false,
  };
  let data;
  try {
    data = JSON.parse(rawBody).data;
  } catch (_) {
    return shape;
  }
  const entries = Array.isArray(data) ? data : [data];
  const first = entries[0];
  if (!first) return shape;
  shape.caEntradas = entries.length;
  shape.caClaves = Object.keys(first).filter((k) => SAFE_KEY.test(k)).slice(0, MAX_KEYS).join(',');
  // Solo ids que llegan como texto: un id de 19 digitos numerico pierde precision.
  shape.caEntradaNuestra = entries.findIndex((entry) => Boolean(roomId) && Object.entries(entry || {})
    .some(([key, value]) => ID_KEY.test(key) && value === roomId));
  const ours = entries[shape.caEntradaNuestra];
  shape.caDiscrepancia = Boolean(ours && ours.alive !== first.alive);
  return shape;
}

function createCheckAliveStats(now) {
  const counts = {
    caPedidas: 0, caRechazadas: 0, caFallidas: 0, caRespondidas: 0,
    caErrorCuerpo: 0, caTrue: 0, caFalse: 0, caDesconocido: 0,
  };
  let lastTrueAt = null;
  let lastRequestAt = null;
  let lastStatus = 0;
  let shape = {};

  return {
    requested() { counts.caPedidas += 1; lastRequestAt = now(); },
    rejected() { counts.caRechazadas += 1; },
    failed() { counts.caFallidas += 1; },
    responded(status) { counts.caRespondidas += 1; lastStatus = status || 0; },
    bodyError() { counts.caErrorCuerpo += 1; },
    body(rawBody, url, roomId) {
      const alive = classifyCheckAliveBody(rawBody);
      if (alive === true) { counts.caTrue += 1; lastTrueAt = now(); }
      else if (alive === false) counts.caFalse += 1;
      else counts.caDesconocido += 1;
      const described = describeCheckAliveBody(rawBody, url, roomId);
      // Una discrepancia vista queda marcada para toda la conexion.
      shape = { ...described, caDiscrepancia: described.caDiscrepancia || Boolean(shape.caDiscrepancia) };
    },
    summary() {
      const age = (at) => (at === null ? -1 : Math.round((now() - at) / 1000));
      return {
        ...counts,
        ...shape,
        caUltimoStatus: lastStatus,
        sUltimoCaTrue: age(lastTrueAt),
        sUltimaCaPedida: age(lastRequestAt),
      };
    },
  };
}

module.exports = { createCheckAliveStats, describeCheckAliveBody };
