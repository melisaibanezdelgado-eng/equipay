import {readFileSync, writeFileSync, mkdirSync} from 'node:fs';

const files = ['index.html', 'app.js', 'optimizer.js', 'style.css', 'bill.js', 'worker.js', 'qr.js'];
const assets = Object.fromEntries(files.map(name => [
  name, readFileSync(new URL('../public/' + name, import.meta.url), 'utf8')
]));
const worker = readFileSync(new URL('./worker.mjs', import.meta.url), 'utf8');

mkdirSync(new URL('./dist/', import.meta.url), {recursive: true});
writeFileSync(new URL('./dist/index.mjs', import.meta.url), 'const assets=' + JSON.stringify(assets) + ';\n' + worker);
