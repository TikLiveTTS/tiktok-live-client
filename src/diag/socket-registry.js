'use strict';

// Que WebSocket es el de eventos de NUESTRA sala: requestId (une los eventos
// CDP), URL (ruta del webcast) y sala (room_id de la URL + common.roomId).
// Nunca expone la URL, la query ni el id de sala.

const { urlRoomIds, messageRoomId } = require('../signing/room-guard');

const WEBCAST_PATH = /webcast-ws[^/]*\.tiktok\.com(:\d+)?\/webcast\/im\/ws_proxy/;
const MAX_SOCKETS = 8;
const MAX_ROOM_PROBES = 20;
const MAX_DETAIL_CHARS = 300;

function describeSocket(socket) {
  let room = socket.urlRoomMatches ? 'candidato' : 'sin_sala';
  if (socket.confirmed) room = 'confirmado';
  return [
    socket.number,
    socket.isWebcast ? 'webcast' : 'ajeno',
    room,
    socket.closed ? 'cerrado' : 'abierto',
    `rx${socket.framesIn}`,
    `tx${socket.framesOut}`,
  ].join(':');
}

function createSocketRegistry() {
  const sockets = new Map();
  const totals = { created: 0, closed: 0, errors: 0, ignored: 0, maxOpen: 0 };
  let ourRoomId = null;

  const openCount = () => [...sockets.values()].filter((s) => !s.closed).length;

  function evictOneClosed() {
    for (const [id, socket] of sockets) {
      if (socket.closed) return sockets.delete(id);
    }
    return false;
  }

  return {
    totals,
    get roomId() { return ourRoomId; },
    get(requestId) { return sockets.get(requestId); },
    created(requestId, url) {
      totals.created += 1;
      if (sockets.size >= MAX_SOCKETS && !evictOneClosed()) {
        totals.ignored += 1;
        return null;
      }
      const ids = urlRoomIds(url);
      const isWebcast = WEBCAST_PATH.test(url || '');
      if (isWebcast && !ourRoomId && ids) ourRoomId = ids[0];
      const socket = {
        number: totals.created,
        isWebcast,
        urlRoomMatches: Boolean(ids && ids.includes(ourRoomId)),
        confirmed: false,
        probes: 0,
        framesIn: 0,
        framesOut: 0,
        closed: false,
      };
      sockets.set(requestId, socket);
      totals.maxOpen = Math.max(totals.maxOpen, openCount());
      return socket;
    },
    closed(requestId) {
      const socket = sockets.get(requestId);
      if (!socket || socket.closed) return null;
      socket.closed = true;
      totals.closed += 1;
      return socket;
    },
    /** true mientras valga la pena decodificar un frame para confirmar la sala. */
    needsRoomProbe(socket) {
      return Boolean(socket && socket.isWebcast && !socket.confirmed && socket.probes < MAX_ROOM_PROBES);
    },
    confirmByMessages(socket, messages) {
      socket.probes += 1;
      const rooms = messages.map(messageRoomId).filter(Boolean);
      if (!rooms.length) return;
      if (!ourRoomId) ourRoomId = rooms[0];
      socket.confirmed = rooms.includes(ourRoomId);
    },
    summary() {
      const all = [...sockets.values()];
      return {
        wsCreados: totals.created,
        wsCerrados: totals.closed,
        wsErrores: totals.errors,
        wsIgnorados: totals.ignored,
        wsAbiertos: openCount(),
        wsMaxSimultaneos: totals.maxOpen,
        wsWebcast: all.filter((s) => s.isWebcast).length,
        wsSalaConfirmada: all.filter((s) => s.confirmed).length,
        wsDetalle: all.map(describeSocket).join(' ').slice(0, MAX_DETAIL_CHARS),
      };
    },
  };
}

module.exports = { createSocketRegistry };
