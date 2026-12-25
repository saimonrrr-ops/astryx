import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const run = args =>
  spawn(process.execPath, args, {cwd: root, stdio: 'inherit'});

const children = [
  run([
    '--env-file-if-exists=.env',
    '--import',
    'tsx',
    '--watch',
    'server/main.ts',
  ]),
  run(['node_modules/vite/bin/vite.js']),
];
const stop = () => children.forEach(child => child.kill());
children.forEach(child => child.on('exit', stop));
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
