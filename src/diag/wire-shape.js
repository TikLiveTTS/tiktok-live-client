'use strict';

// Forma de un mensaje protobuf SIN sus valores: numero de campo, tipo y largo.
// Unica lectura permitida sobre cuerpos que pueden traer chat o nicks.

const MAX_FIELDS = 12;
const PUSH_FRAME_PAYLOAD_TYPE_FIELD = 7;
const VARINT = 0;
const FIXED64 = 1;
const BYTES = 2;
const FIXED32 = 5;

function readVarint(buf, start) {
  let value = 0;
  let shift = 0;
  for (let pos = start; pos < buf.length && shift < 70; pos++, shift += 7) {
    value += (buf[pos] & 0x7f) * 2 ** shift;
    if (!(buf[pos] & 0x80)) return { value, next: pos + 1 };
  }
  return null;
}

function readField(buf, start) {
  const tag = readVarint(buf, start);
  if (!tag) return null;
  const field = Math.floor(tag.value / 8);
  const wire = tag.value % 8;
  if (wire === FIXED64) return { field, wire, next: tag.next + 8 };
  if (wire === FIXED32) return { field, wire, next: tag.next + 4 };
  const second = readVarint(buf, tag.next);
  if (!second) return null;
  if (wire === VARINT) return { field, wire, next: second.next };
  if (wire !== BYTES) return null;
  return { field, wire, length: second.value, from: second.next, next: second.next + second.value };
}

/** Ej. "1:v,7:b3,8:b93". Un campo que se sale del buffer queda como "!largo". */
function wireShape(buf) {
  const parts = [];
  let pos = 0;
  while (pos < buf.length && parts.length < MAX_FIELDS) {
    const field = readField(buf, pos);
    if (!field || field.next > buf.length) {
      parts.push(field ? `${field.field}:!${field.length ?? ''}` : '!');
      break;
    }
    const kind = field.wire === BYTES ? `b${field.length}` : (field.wire === VARINT ? 'v' : 'f');
    parts.push(`${field.field}:${kind}`);
    pos = field.next;
  }
  return parts.join(',');
}

/** payloadType de un PushFrame sin decodificar el cuerpo. Solo identificadores de protocolo. */
function readPayloadType(buf) {
  let pos = 0;
  while (pos < buf.length) {
    const field = readField(buf, pos);
    if (!field || field.next > buf.length) return 'ilegible';
    if (field.field === PUSH_FRAME_PAYLOAD_TYPE_FIELD && field.wire === BYTES) {
      const type = buf.toString('utf8', field.from, field.next);
      return /^[a-z_]{1,24}$/i.test(type) ? type : 'otro';
    }
    pos = field.next;
  }
  return 'sin_tipo';
}

module.exports = { wireShape, readPayloadType };
