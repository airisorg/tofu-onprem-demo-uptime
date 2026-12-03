// Remakes the built file this repo commits, from its source:
//
//   deploy/nuon/terraform/check.zip   the check function (app/check.js), as index.js
//
//   npm run build             write it
//   npm run build -- --check  change nothing; fail if it is out of date
//
// It is committed, not made by Terraform: Nuon plans and applies in separate jobs, so a zip made during the plan may be
// gone by the apply. The same source always makes the same bytes, and deploy/deploy.test.mjs fails on a stale one.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { crc32 } from 'node:zlib';

const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const DOS_DATE = (1 << 5) | 1; // 1980-01-01, 00:00: the same files always make the same bytes
const READABLE = (0o100644 << 16) >>> 0; // a regular file, rw-r--r--, so Lambda's user can read it

/** A zip of `entries` ([name, bytes] pairs), stored without compression. */
export function storedZip(entries) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const n = Buffer.from(name);
    const common = [u16(10), u16(0), u16(0), u16(0), u16(DOS_DATE), u32(crc32(data)), u32(data.length), u32(data.length), u16(n.length), u16(0)];
    const local = Buffer.concat([u32(0x04034b50), ...common, n, data]);
    central.push(Buffer.concat([u32(0x02014b50), u16((3 << 8) | 20), ...common, u16(0), u16(0), u16(0), u32(READABLE), u32(offset), n]));
    locals.push(local);
    offset += local.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.concat([u32(0x06054b50), u16(0), u16(0), u16(entries.length), u16(entries.length), u32(dir.length), u32(offset), u16(0)]);
  return Buffer.concat([...locals, dir, end]);
}

export const OUTPUTS = {
  'deploy/nuon/terraform/check.zip': () => storedZip([['index.js', readFileSync(new URL('../app/check.js', import.meta.url))]]),
};

const root = new URL('../', import.meta.url);
const sha = (b) => createHash('sha256').update(b).digest('hex');

function main(check) {
  let stale = 0;
  for (const [file, make] of Object.entries(OUTPUTS)) {
    const want = make();
    const path = fileURLToPath(new URL(file, root));
    let have = null;
    try { have = readFileSync(path); } catch { /* not built yet */ }
    if (have?.equals(want)) {
      console.log(`up to date  ${sha(want).slice(0, 12)}  ${file}`);
    } else if (check) {
      stale += 1;
      console.error(`out of date               ${file}: run npm run build`);
    } else {
      writeFileSync(path, want);
      console.log(`written     ${sha(want).slice(0, 12)}  ${file}`);
    }
  }
  return stale ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.includes('--check'));
