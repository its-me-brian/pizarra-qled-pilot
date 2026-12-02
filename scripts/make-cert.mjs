// Certificado auto firmado para el acceso HTTPS desde el Galaxy A52.
// getUserMedia y DeviceOrientationEvent solo funcionan en contexto seguro.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CERTS = path.join(ROOT, 'certs');
const CERT = path.join(CERTS, 'cert.pem');
const KEY = path.join(CERTS, 'key.pem');

fs.mkdirSync(CERTS, { recursive: true });

const addresses = Object.values(os.networkInterfaces())
  .flat()
  .filter(info => info && info.family === 'IPv4' && !info.internal)
  .map(info => info.address);
const san = ['DNS:localhost', 'IP:127.0.0.1', ...addresses.map(ip => `IP:${ip}`)];

const openssl = process.env.OPENSSL || 'openssl';
const result = spawnSync(openssl, [
  'req', '-x509', '-nodes', '-newkey', 'rsa:2048',
  '-keyout', KEY,
  '-out', CERT,
  '-days', '365',
  '-subj', '/CN=PizarraQLED',
  '-addext', `subjectAltName=${san.join(',')}`,
], { stdio: 'inherit' });

if (result.error || result.status !== 0) {
  console.error('[cert] No se pudo generar el certificado. Instala OpenSSL o define OPENSSL.');
  process.exit(1);
}

console.log(`[cert] Certificado listo para: ${san.join(', ')}`);
console.log('[cert] No compartas certs/key.pem fuera de este PC.');
