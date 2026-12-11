import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { createHash, X509Certificate } from 'node:crypto';
import { isIP } from 'node:net';

export let standalone = null;

// Вызывается до отказа от root: приватный ключ остаётся в закрытом каталоге /data.
export async function initializeStandalone(options) {
  if (!options.standalone_enabled) return;
  const configuredHostname = options.standalone_hostname || 'homeassistant.local';
  if (typeof configuredHostname !== 'string' || configuredHostname.length > 253 || isIP(configuredHostname) ||
      !configuredHostname.split('.').every((part) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(part))) {
    throw new Error('standalone_hostname: укажите DNS-имя без протокола и порта, например homeassistant.local.');
  }
  const hostname = configuredHostname.toLowerCase();
  if (typeof options.standalone_password !== 'string' || options.standalone_password.length < 12) {
    throw new Error('standalone_password: для отдельного окна задайте пароль длиной не менее 12 символов.');
  }
  const directory = '/data/standalone';
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const keyPath = `${directory}/server.key`;
  const certPath = `${directory}/server.crt`;
  let cert, key;
  try {
    [cert, key] = await Promise.all([readFile(certPath), readFile(keyPath)]);
    const storedCertificate = new X509Certificate(cert);
    if (!storedCertificate.checkHost(hostname) || Date.parse(storedCertificate.validTo) <= Date.now()) {
      throw Object.assign(new Error('Нужен новый сертификат.'), { code: 'RENEW_CERTIFICATE' });
    }
  } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'RENEW_CERTIFICATE') throw error;
    // Уникальный сертификат устройства, без общего ключа в Docker-образе.
    execFileSync('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-days', '365',
      '-subj', `/CN=${hostname}`, '-addext', `subjectAltName=DNS:${hostname}`,
      '-addext', 'basicConstraints=critical,CA:FALSE',
      '-addext', 'keyUsage=critical,digitalSignature,keyEncipherment',
      '-addext', 'extendedKeyUsage=serverAuth',
      '-keyout', keyPath, '-out', certPath,
    ], { stdio: 'ignore' });
    [cert, key] = await Promise.all([readFile(certPath), readFile(keyPath)]);
    await writeFile(keyPath, key, { mode: 0o600 });
  }
  const certificate = new X509Certificate(cert);
  standalone = {
    hostname, cert, key,
    passwordDigest: createHash('sha256').update(options.standalone_password).digest(),
    fingerprint: certificate.fingerprint256,
    validTo: certificate.validTo,
  };
}
