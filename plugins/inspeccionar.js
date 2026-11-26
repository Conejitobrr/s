'use strict';

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');
const { downloadContentFromMessage } = require('@whiskeysockets/baileys');

const execFileAsync = promisify(execFile);
const TEMP_DIR = path.join(process.cwd(), 'temp');
if (!fs.existsSync(TEMP_DIR)) fs.mkdirSync(TEMP_DIR, { recursive: true });

function cleanForLog(obj) {
  return JSON.stringify(obj, (key, val) => {
    if (val && typeof val === 'object') {
      if (Buffer.isBuffer(val) || val instanceof Uint8Array) {
        return `<Buffer ${val.length}b>`;
      }
      if (val.type === 'Buffer' && Array.isArray(val.data)) {
        return `<Buffer ${val.data.length}b>`;
      }
    }
    return val;
  }, 2);
}

function parseRiffChunks(buf) {
  if (buf.length < 12 || buf.toString('ascii', 0, 4) !== 'RIFF') return null;
  const form = buf.toString('ascii', 8, 12);
  const chunks = [];
  let offset = 12;
  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    chunks.push(`${id} (${size}b)`);
    offset += 8 + size + (size % 2);
    if (chunks.length > 40) {
      chunks.push('...');
      break;
    }
  }
  return { form, chunks };
}

module.exports = {
  name: 'inspeccionar',
  aliases: ['inspect', 'debugstk'],
  category: 'owner',
  desc: 'Analiza la estructura interna de un sticker con audio para replicarlo',

  execute: async ({ sock, msg, remoteJid, reply }) => {
    let tempFile = null;
    try {
      const ctx = msg.message?.extendedTextMessage?.contextInfo;
      const quoted = ctx?.quotedMessage;
      if (!quoted) {
        return reply('❌ Responde al *sticker con audio* (como el de la vaca) usando *.inspeccionar*.');
      }

      // 1. Versión de Baileys instalada
      let baileysVer = 'desconocida';
      try {
        const pkg = require(path.join(process.cwd(), 'node_modules', '@whiskeysockets', 'baileys', 'package.json'));
        baileysVer = pkg.version;
      } catch {}

      const keys = Object.keys(quoted);
      const structureText = cleanForLog(quoted);

      // 2. Intentar descargar el archivo multimedia del sticker
      const mediaKeyName = keys.find(k => quoted[k]?.mediaKey || quoted[k]?.url || quoted[k]?.directPath);
      let fileReport = 'No se encontró archivo descargable en el mensaje citado.';

      if (mediaKeyName) {
        const mediaObj = quoted[mediaKeyName];
        const dlType = mediaKeyName.replace(/Message$/i, '').toLowerCase();
        const tryTypes = [...new Set([dlType, 'sticker', 'video', 'document'])];

        let buffer = null;
        let usedType = null;
        for (const t of tryTypes) {
          try {
            const stream = await downloadContentFromMessage(mediaObj, t);
            const chunks = [];
            for await (const c of stream) chunks.push(c);
            buffer = Buffer.concat(chunks);
            usedType = t;
            break;
          } catch {}
        }

        if (buffer && buffer.length > 0) {
          const magicAscii = buffer.subarray(0, 16).toString('ascii').replace(/[^\x20-\x7E]/g, '.');
          const magicHex = buffer.subarray(0, 16).toString('hex');
          const riff = parseRiffChunks(buffer);

          tempFile = path.join(TEMP_DIR, `inspect_${Date.now()}.bin`);
          fs.writeFileSync(tempFile, buffer);

          let probeInfo = '';
          try {
            const { stdout } = await execFileAsync('ffprobe', [
              '-v', 'error',
              '-show_entries', 'format=format_name,duration,size:stream=codec_type,codec_name,width,height,sample_rate',
              '-of', 'compact',
              tempFile
            ]);
            probeInfo = stdout.trim();
          } catch (e) {
            probeInfo = `ffprobe error: ${e.message}`;
          }

          fileReport =
            `• Descargado como: ${usedType} (${buffer.length} bytes)\n` +
            `• Cabecera ASCII: ${magicAscii}\n` +
            `• Cabecera HEX: ${magicHex}\n` +
            (riff ? `• RIFF (${riff.form}): ${riff.chunks.join(', ')}\n` : '') +
            `• FFprobe:\n${probeInfo}`;
        }
      }

      const fullReport =
        `🔍 *DIAGNÓSTICO DE STICKER*\n\n` +
        `📦 *Baileys:* v${baileysVer}\n` +
        `🔑 *Claves:* ${keys.join(', ')}\n\n` +
        `📁 *Archivo:*\n${fileReport}\n\n` +
        `📄 *Estructura Protobuf:*\n\`\`\`${structureText.slice(0, 2800)}\`\`\``;

      console.log('\n===== INSPECCIONAR STICKER =====\n', fullReport, '\n================================\n');
      return reply(fullReport);

    } catch (err) {
      console.log('❌ Error en inspeccionar:', err);
      return reply(`❌ Error al inspeccionar: ${err.message}`);
    } finally {
      try { if (tempFile && fs.existsSync(tempFile)) fs.unlinkSync(tempFile); } catch {}
    }
  }
};
