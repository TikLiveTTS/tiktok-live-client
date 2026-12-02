'use strict';

const { EventEmitter } = require('events');
const { LiveWindow, SigningError, NotLiveError, LiveStatusUnknownError, AuthRequiredError } = require('./signing/live-window');
const { DEFAULT_SESSION_PARTITION, hasTikTokSession, openTikTokLoginWindow, clearTikTokSession } = require('./session/tiktok-session');
const { isFanClubMember } = require('./decode/is-fan-club-member');
const { fetchAvatarUrl } = require('./signing/fetch-avatar');

// Eventos para los que vale la pena pagar el costo de una ventana oculta por
// usuario nuevo (ver fetch-avatar.js): follow/share/gift son puntuales y se
// muestran en alertas con foto. Deliberadamente afuera: 'like' y 'member'
// (join) — en un live grande entran decenas/segundo, abrir una ventana por
// cada visitante nuevo tumbaria la app.
const AVATAR_EVENTS = new Set(['follow', 'share', 'gift']);

// Mapea cada tipo de mensaje decodificado (ver src/decode/decode-ws-frame.js)
// al shape publico documentado en el README — nunca se emite el objeto
// protobuf crudo, solo los campos que TikLiveTTS necesita.
function toPublicPayload(method, data) {
  const user = data.user || {};
  const base = { uniqueId: user.uniqueId || null, nickname: user.nickname || null };

  switch (method) {
    case 'WebcastChatMessage':
      return ['chat', { ...base, comment: data.comment, msgId: data.common && data.common.msgId, createTime: data.common && data.common.createTime, isFanClubMember: isFanClubMember(user) }];
    case 'WebcastGiftMessage':
      return ['gift', { ...base, giftId: data.giftId, giftName: data.gift && data.gift.name, diamondCount: data.gift && data.gift.diamondCount, groupCount: data.groupCount, isFanClubMember: isFanClubMember(user) }];
    case 'WebcastLikeMessage':
      return ['like', { ...base, likeCount: data.count, isFanClubMember: isFanClubMember(user) }];
    case 'WebcastMemberMessage':
      return ['member', { ...base, isFanClubMember: isFanClubMember(user) }];
    case 'WebcastSocialMessage':
      return data.kind ? [data.kind, base] : null;
    case 'WebcastRoomUserSeqMessage':
      return ['roomUserSeq', { viewerCount: data.viewerCount }];
    default:
      return null;
  }
}

// Ver README#arquitectura: la ventana invisible (LiveWindow) hace todo el
// trabajo pesado (signing, WS, protocolo interno de TikTok) — este cliente
// solo traduce los mensajes ya decodificados al contrato publico.
//
// ponytail: se probo aislar esto en un proceso Electron dedicado
// (spawn(process.execPath, ...) + IPC) para separar la firma del proceso
// principal de la app consumidora. Funcionaba siempre en dev, pero en un
// build empaquetado real el proceso hijo (segunda instancia del mismo exe)
// moria consistentemente ~2-3s despues de navegar a la URL real de TikTok,
// sin crashear (sin render-process-gone, sin excepcion, exit code 0) y sin
// rastro en los logs de Windows — no se identifico la causa exacta pese a
// varias rondas de diagnostico (CDP, IPC, backgroundThrottling, etc.). Se
// revirtio a correr LiveWindow directo en el proceso del caller: es el
// camino ya validado en produccion real (ver historial de commits). Si en
// el futuro se reintenta el aislamiento de proceso, arrancar confirmando
// primero que un build empaquetado real (no `npm run electron` en dev)
// sobrevive una conexion contra un live real.
class TikTokLiveClient extends EventEmitter {
  // `partition`: particion de sesion de Electron para la ventana invisible
  // (default: DEFAULT_SESSION_PARTITION). Tiene que ser la misma que se le
  // pasa a openTikTokLoginWindow/clearTikTokSession para que el login aplique.
  // `diagnostics`: activa los eventos 'diag' (solo agregados, ver src/diag/).
  constructor(username, { partition, diagnostics = false } = {}) {
    super();
    this.diagnostics = diagnostics;
    this.username = username;
    this.partition = partition;
    this.liveWindow = null;
  }

  async connect() {
    this.liveWindow = new LiveWindow(this.username, { partition: this.partition, diagnostics: this.diagnostics });
    this.liveWindow.on('diag', (report) => this.emit('diag', report));

    this.liveWindow.on('message', ({ method, data }) => {
      if (!data) return;
      const mapped = toPublicPayload(method, data);
      if (!mapped) return;
      const [event, payload] = mapped;
      if (AVATAR_EVENTS.has(event) && payload.uniqueId) {
        fetchAvatarUrl(payload.uniqueId, { partition: this.partition })
          .then((avatarUrl) => this.emit(event, { ...payload, avatarUrl }));
        return;
      }
      this.emit(event, payload);
    });
    this.liveWindow.on('error', (err) => this.emit('error', err));
    this.liveWindow.on('close', () => this.emit('disconnected'));
    // El streamer corto el directo (check_alive dejo de reportar alive=true).
    // LiveWindow ya llama a su propio disconnect() despues de emitir esto —
    // el 'close'/'disconnected' que sigue es un no-op para quien ya limpio
    // su estado en 'streamEnd' (mismo contrato que tiktok-live-connector).
    this.liveWindow.on('streamEnd', () => this.emit('streamEnd'));
    // check_alive respondio alive=true — salud positiva independiente del chat.
    this.liveWindow.on('checkAlive', () => this.emit('checkAlive'));
    // La pagina salto sola a otro directo (ver signing/room-guard.js). Igual
    // que streamEnd, LiveWindow ya se desconecto: sigue un 'disconnected'.
    this.liveWindow.on('roomChanged', (info) => this.emit('roomChanged', info));

    const { roomInfo } = await this.liveWindow.connect();
    return { roomInfo };
  }

  getDiagnostics() {
    return this.liveWindow ? this.liveWindow.getDiagnostics() : null;
  }

  disconnect() {
    if (this.liveWindow) this.liveWindow.disconnect();
  }
}

module.exports = {
  TikTokLiveClient, SigningError, NotLiveError, LiveStatusUnknownError, AuthRequiredError,
  DEFAULT_SESSION_PARTITION, hasTikTokSession, openTikTokLoginWindow, clearTikTokSession,
};
