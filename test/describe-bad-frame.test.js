'use strict';

const assert = require('assert');
const path = require('path');
const protobuf = require('protobufjs');
const { describeBadFrame } = require('../src/decode/describe-bad-frame');

const PushFrame = protobuf.loadSync(path.join(__dirname, '..', 'src', 'proto', 'webcast.proto')).lookupType('tiktoklive.PushFrame');

// Envoltorio valido con cuerpo largo: se reporta el tipo y SOLO el inicio.
const frame = Buffer.from(PushFrame.encode({ payloadType: 'hb', payload: Buffer.alloc(200, 7) }).finish());
const report = describeBadFrame(frame, { url: 'wss://host/ruta?firma=secreta', isWebcast: true, framesOk: 3 });
assert.strictEqual(report.payloadType, 'hb');
assert.strictEqual(report.bodyBytes, 200);
assert.strictEqual(report.fase, 'respuesta');
assert.ok(report.bodyShape && !('bodyHead' in report) && !('head' in report), 'nunca bytes crudos');
assert.strictEqual(report.socket, 'wss://host/ruta', 'la query nunca viaja');
assert.strictEqual(report.isWebcastSocket, true);
assert.strictEqual(report.framesOk, 3);

// Basura que ni siquiera es un PushFrame, de un socket que no se vio crear.
const garbage = describeBadFrame(Buffer.from([0x07, 0x07]), undefined);
assert.strictEqual(garbage.socket, 'desconocido');
assert.strictEqual(garbage.isWebcastSocket, false);
assert.ok(garbage.envelopeError);

console.log('OK — describeBadFrame: envoltorio, forma sin valores, URL sin query y frame ilegible');
