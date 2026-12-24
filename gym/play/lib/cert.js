/**
 * A throwaway self-signed certificate, made in memory for each run so no key is
 * ever stored in the repository. Chrome is told to accept this one key only.
 */
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";

function der(tag, ...parts) {
  const body = Buffer.concat(parts);
  const length = body.length < 128
    ? Buffer.from([body.length])
    : body.length < 256
      ? Buffer.from([0x81, body.length])
      : Buffer.from([0x82, body.length >> 8, body.length & 0xff]);
  return Buffer.concat([Buffer.from([tag]), length, body]);
}

const oid = (hex) => der(0x06, Buffer.from(hex, "hex"));
const utcTime = (date) => der(0x17, Buffer.from(`${date.toISOString().replace(/[-:T]/g, "").slice(2, 14)}Z`));

export function createCertificate(hostnames, now = new Date()) {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const spki = publicKey.export({ type: "spki", format: "der" });
  const algorithm = der(0x30, oid("2a8648ce3d040302")); // ecdsa-with-SHA256
  const name = der(0x30, der(0x31, der(0x30, oid("550403"), der(0x0c, Buffer.from("Heedline gym")))));
  const serial = randomBytes(8);
  serial[0] = (serial[0] & 0x3f) | 0x40;
  const altNames = der(0x30, ...hostnames.map((host) => der(0x82, Buffer.from(host))));
  const tbs = der(
    0x30,
    der(0xa0, der(0x02, Buffer.from([2]))),
    der(0x02, serial),
    algorithm,
    name,
    der(0x30, utcTime(new Date(now.getTime() - 86_400_000)), utcTime(new Date(now.getTime() + 2 * 86_400_000))),
    name,
    spki,
    der(0xa3, der(0x30, der(0x30, oid("551d11"), der(0x04, altNames)))),
  );
  const signature = sign("sha256", tbs, privateKey);
  const certificate = der(0x30, tbs, algorithm, der(0x03, Buffer.from([0]), signature));
  return {
    cert: `-----BEGIN CERTIFICATE-----\n${certificate.toString("base64").match(/.{1,64}/g).join("\n")}\n-----END CERTIFICATE-----\n`,
    key: privateKey.export({ type: "pkcs8", format: "pem" }),
    spkiHash: createHash("sha256").update(spki).digest("base64"),
  };
}
