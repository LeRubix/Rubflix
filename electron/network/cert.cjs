/**
 * Makes this PC's self-signed TLS certificate (ECDSA P-256). Node can sign but has
 * no way to write a certificate, so the few ASN.1 structures are built here.
 */
const crypto = require('crypto');

const der = (tag, ...parts) => {
  const body = Buffer.concat(parts);
  const len = body.length;
  const head = len < 128 ? [len] : len < 256 ? [0x81, len] : [0x82, len >> 8, len & 255];
  return Buffer.concat([Buffer.from([tag, ...head]), body]);
};
const seq = (...p) => der(0x30, ...p);
const oid = (hex) => der(0x06, Buffer.from(hex, 'hex'));
const octets = (b) => der(0x04, b);
const time = (d) => der(0x18, Buffer.from(`${d.toISOString().replace(/[-:T]/g, '').slice(0, 14)}Z`));
const ext = (id, value) => seq(oid(id), octets(value));

const ECDSA_SHA256 = seq(oid('2a8648ce3d040302'));
const HOSTNAME = 'kudflix.local';

function createCertificate(now = new Date()) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const serial = crypto.randomBytes(16);
  serial[0] = (serial[0] & 0x7f) | 0x40; // positive, no leading zero
  const name = seq(der(0x31, seq(oid('550403'), der(0x0c, Buffer.from('Kudflix')))));
  const end = new Date(now);
  end.setUTCFullYear(end.getUTCFullYear() + 10);
  const tbs = seq(
    der(0xa0, der(0x02, Buffer.from([2]))), // v3
    der(0x02, serial),
    ECDSA_SHA256,
    name,
    seq(time(new Date(now.getTime() - 864e5)), time(end)),
    name,
    publicKey.export({ type: 'spki', format: 'der' }),
    der(0xa3, seq(
      ext('551d13', seq()), // basicConstraints: not a CA
      ext('551d25', seq(oid('2b06010505070301'))), // server authentication
      ext('551d11', seq(der(0x82, Buffer.from(HOSTNAME)))), // subjectAltName
    )),
  );
  const cert = seq(tbs, ECDSA_SHA256, der(0x03, Buffer.from([0]), crypto.sign('sha256', tbs, privateKey)));
  return { key: privateKey.export({ type: 'pkcs8', format: 'pem' }), cert: toPem(cert) };
}

const toPem = (raw) =>
  `-----BEGIN CERTIFICATE-----\n${raw.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`;

module.exports = { createCertificate, toPem, HOSTNAME };
