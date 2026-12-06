// Makes the Apple Music developer token (an ES256 JWT, valid up to 180 days) for VITE_APPLE_DEVELOPER_TOKEN.
// Usage: npm run apple:token -- <AuthKey_XXXX.p8> <TEAM_ID> <KEY_ID>
import { readFileSync } from 'node:fs';
import { sign } from 'node:crypto';

const [file, team, kid] = process.argv.slice(2);
if (!file || !team || !kid) {
  console.error('使い方: npm run apple:token -- AuthKey_XXXXXXXXXX.p8 <Team ID> <Key ID>');
  process.exit(1);
}
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
const now = Math.floor(Date.now() / 1000);
const body = `${b64({ alg: 'ES256', kid })}.${b64({ iss: team, iat: now, exp: now + 180 * 86400 })}`;
const sig = sign('sha256', Buffer.from(body), { key: readFileSync(file), dsaEncoding: 'ieee-p1363' }).toString('base64url');
console.log(`VITE_APPLE_DEVELOPER_TOKEN=${body}.${sig}`);
console.error(`有効期限: ${new Date((now + 180 * 86400) * 1000).toLocaleDateString('ja-JP')}（切れたら作り直してください）`);
