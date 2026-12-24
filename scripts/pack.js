// Makes what goes to a mine: one folder, and the same as a zip file, with everything in it, Node.js too.
// Usage: npm run pack [-- --node FOLDER] [--to FOLDER]
//   --node FOLDER  has node.exe and LICENSE from nodejs.org; otherwise the Node.js that runs this
//   --to FOLDER    where to put it, default dist/
'use strict';
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { PROGRAM, filesOf, put } = require('./install.js');
const guides = require('../lib/guide.js');

const ROOT = path.join(__dirname, '..');
const SUPPORTED = 22; // older versions of Node.js get no security updates any more
const value = name => { const i = process.argv.indexOf(`--${name}`); return i >= 0 ? process.argv[i + 1] : undefined; };

const FIRST = version => `# Heat Watch ${version}

Heat Watch warns when someone working in heat may be about to overheat. **It is a prototype, not a medical or safety device.**
It can miss danger. Never use it to clear anyone to keep working.

**Did you open this inside a zip file?** Close it. Right-click the zip file, choose **Extract All**, and go on in the new folder.

1. **Look at it first.** Double-click **Try the demo**. It shows a made-up crew, installs nothing and keeps nothing.
2. **Install it** on the computer in the control room. Double-click **Install Heat Watch** and let Windows ask an administrator.
   From then on it starts with Windows, and an icon on the desktop opens it.
3. In Heat Watch, choose **Set up** and follow the first steps.

**May nothing be installed?** Double-click **Start Heat Watch** and leave its window open. It runs as long as that window is open.

If Windows says that it protected your computer, choose **More info**, then **Run anyway**. These files are not signed.

## Guides
`;

function pack({ to, node, version }) {
  const name = `Heat Watch ${version}`, folder = path.join(to, name), program = path.join(folder, 'program');
  fs.rmSync(folder, { recursive: true, force: true });
  put(ROOT, folder, ['Install Heat Watch.cmd', 'Start Heat Watch.cmd', 'Try the demo.cmd']);
  put(ROOT, program, [...filesOf(ROOT, [...PROGRAM, 'scripts/strap.ps1']), 'Practice strap.cmd']);
  put(node, program, ['node.exe']);
  fs.writeFileSync(path.join(program, 'node-licence.txt'), fs.readFileSync(path.join(node, 'LICENSE')));
  guides.write(path.join(folder, 'guide'));
  fs.writeFileSync(path.join(folder, 'Read me first.html'), guides.around(name, guides.html(FIRST(version)) + guides.list('guide/'), { style: `<style>${guides.STYLE}</style>`, home: '' }));
  return folder;
}

function zip(folder) {
  const file = `${folder}.zip`;
  fs.rmSync(file, { force: true });
  execFileSync(path.join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-a', '-c', '-f', file, '-C', path.dirname(folder), path.basename(folder)]);
  return { file, sha256: crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') };
}

function main() {
  if (process.platform !== 'win32') throw new Error('Make the package on Windows: it takes node.exe along.');
  const node = path.resolve(value('node') ?? path.dirname(process.execPath)), to = path.resolve(value('to') ?? path.join(ROOT, 'dist'));
  for (const f of ['node.exe', 'LICENSE']) if (!fs.existsSync(path.join(node, f))) throw new Error(`There is no ${f} in ${node}. Unpack the Windows zip file from https://nodejs.org and give its folder: npm run pack -- --node FOLDER`);
  const running = execFileSync(path.join(node, 'node.exe'), ['--version'], { encoding: 'utf8' }).trim().slice(1);
  const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const folder = pack({ to, node, version }), { file, sha256 } = zip(folder);
  const mb = f => `${Math.round(fs.statSync(f).size / 1e6)} MB`;
  console.log(`${folder}\n${file} (${mb(file)}), with Node.js ${running}\nSHA-256 ${sha256}`);
  if (Number(running.split('.')[0]) < SUPPORTED) console.log(`Node.js ${running} gets no security updates any more. For a real site, download the LTS version and use --node.`);
}

module.exports = { pack };
if (require.main === module) {
  try { main(); } catch (e) { console.error(e.message); process.exit(1); }
}
