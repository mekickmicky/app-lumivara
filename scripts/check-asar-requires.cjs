// Checks that every relative require() in desktop/*.cjs inside a packaged app.asar points to a file that is in the asar.
// Usage: node scripts/check-asar-requires.cjs release/win-unpacked/resources/app.asar
const fs = require('node:fs');
const path = require('node:path');

const asarPath = process.argv[2] || 'release/win-unpacked/resources/app.asar';
const buf = fs.readFileSync(asarPath);
const header = JSON.parse(buf.subarray(16, 16 + buf.readUInt32LE(12)).toString());
const dataStart = 8 + buf.readUInt32LE(4);
const files = new Map();
(function walk(node, prefix) {
  for (const [name, entry] of Object.entries(node.files || {})) {
    const full = prefix ? `${prefix}/${name}` : name;
    if (entry.files) walk(entry, full); else files.set(full, entry);
  }
})(header, '');

let missing = 0;
for (const [file, entry] of files) {
  if (!/^desktop\/[^/]+\.cjs$/.test(file) || entry.unpacked) continue;
  const source = buf.subarray(dataStart + Number(entry.offset), dataStart + Number(entry.offset) + entry.size).toString();
  for (const match of source.matchAll(/require\('(\.\.?\/[^']+)'\)/g)) {
    const target = path.posix.normalize(path.posix.join('desktop', match[1]));
    if (!files.has(target)) { console.log(`MISSING ${file} -> ${target}`); missing += 1; }
  }
}
console.log(`checked ${files.size} files, missing ${missing}`);
process.exit(missing ? 1 : 0);
