// `npm run app` · `npm run dev` 가 맥 · Windows 에서 똑같이 돌게 — `env -u` 는 Windows 에 없다.
// VSCode 터미널은 ELECTRON_RUN_AS_NODE 를 켜 둔다. 그대로면 Electron 이 창 없이 node 로 뜬다.
import { spawn } from 'node:child_process';

const [cmd, ...args] = process.argv.slice(2);
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
spawn(cmd, args, { stdio: 'inherit', env, shell: process.platform === 'win32' }).on('exit', (code) =>
  process.exit(code ?? 0),
);
