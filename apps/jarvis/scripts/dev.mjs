import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const run = args =>
  spawn(process.execPath, args, {cwd: root, stdio: 'inherit'});

// Watch mode stops with an error when it is told to use a missing file.
const envFile = existsSync(join(root, '.env')) ? ['--env-file=.env'] : [];
const children = [
  run([...envFile, '--import', 'tsx', '--watch', 'server/main.ts']),
  run(['node_modules/vite/bin/vite.js']),
];
const stop = () => children.forEach(child => child.kill());
children.forEach(child => child.on('exit', stop));
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
