'use strict';

// Contadores por direccion y payloadType, y busqueda de una posible respuesta
// al heartbeat saliente: por cada `hb` enviado se anota que TIPOS de frame
// entran dentro de la ventana y con que demora. Coincidir NO prueba que sea
// respuesta: hay que comparar contra un directo en silencio.

const { createIntervalStats } = require('./interval-stats');
const { wireShape } = require('./wire-shape');

const REPLY_WINDOW_MS = 2000;
const MAX_TYPES = 8;
const MAX_SUMMARY_CHARS = 300;
const HEARTBEAT = 'hb';

function createFrameStats() {
  const inbound = new Map();
  const outbound = new Map();
  const replies = new Map(); // tipo entrante -> { count, delaySum }
  const heartbeats = createIntervalStats();
  const anyInbound = createIntervalStats();
  let answeredBy = new Set(); // tipos ya contados para el ultimo hb

  function add(map, type, body, now) {
    const key = map.has(type) || map.size < MAX_TYPES ? type : 'otro';
    if (!map.has(key)) map.set(key, { stats: createIntervalStats(), bytes: 0, shape: null });
    const entry = map.get(key);
    entry.stats.mark(now);
    entry.bytes = body.length;
    // Solo el primer ejemplo de cada tipo que no sea de mensajes.
    if (!entry.shape && type !== 'msg') entry.shape = wireShape(body);
  }

  function noteReply(type, now) {
    if (heartbeats.last === null || now - heartbeats.last > REPLY_WINDOW_MS) return;
    if (answeredBy.has(type)) return;
    answeredBy.add(type);
    const reply = replies.get(type) || { count: 0, delaySum: 0 };
    reply.count += 1;
    reply.delaySum += now - heartbeats.last;
    if (replies.has(type) || replies.size < MAX_TYPES) replies.set(type, reply);
  }

  const describeTypes = (map) => [...map]
    .map(([type, e]) => `${type}[${e.stats.summary()} bytes=${e.bytes}${e.shape ? ` forma=${e.shape}` : ''}]`)
    .join(' ')
    .slice(0, MAX_SUMMARY_CHARS);

  const describeReplies = () => [...replies]
    .map(([type, r]) => `${type}:${r.count}/${heartbeats.count} demoraMs=${Math.round(r.delaySum / r.count)}`)
    .join(' ')
    .slice(0, MAX_SUMMARY_CHARS);

  return {
    received(type, body, now) {
      anyInbound.mark(now);
      add(inbound, type, body, now);
      noteReply(type, now);
    },
    sent(type, body, now) {
      add(outbound, type, body, now);
      if (type !== HEARTBEAT) return;
      heartbeats.mark(now);
      answeredBy = new Set();
    },
    summary(now) {
      const age = (last) => (last === null ? -1 : Math.round((now - last) / 1000));
      return {
        frxTipos: describeTypes(inbound),
        ftxTipos: describeTypes(outbound),
        frxIntervalo: anyInbound.summary(),
        hbIntervalo: heartbeats.summary(),
        hbEnviados: heartbeats.count,
        hbPosiblesRespuestas: describeReplies(),
        sUltimoFrx: age(anyInbound.last),
        sUltimoHbEnviado: age(heartbeats.last),
      };
    },
  };
}

module.exports = { createFrameStats, REPLY_WINDOW_MS };
