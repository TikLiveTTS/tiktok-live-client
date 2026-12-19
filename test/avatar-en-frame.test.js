'use strict';

// La foto de perfil viene dentro del propio frame: no hay que abrir ventanas
// para buscarla. Se comprueba contra capturas reales de cada tipo de evento.
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { decodeWsFrame } = require('../src/decode/decode-ws-frame');

const FIXTURES = ['chat-fan', 'gift-rose', 'like-member', 'social-follow', 'social-share'];

for (const name of FIXTURES) {
    const frame = fs.readFileSync(path.join(__dirname, 'fixtures', `ws-frame-${name}.bin`));
    const users = decodeWsFrame(frame).map((m) => m.data && m.data.user).filter(Boolean);
    assert.ok(users.length, `${name}: sin usuarios`);
    for (const user of users) {
      assert.match(user.avatarThumb.urlList[0], /^https:\/\/.*avt/, `${name}: sin foto`);
    }
}
console.log('OK avatar-en-frame');
