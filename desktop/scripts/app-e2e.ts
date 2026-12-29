/**
 * 진짜 Electron 앱 확인 — 앱을 띄워 QR 을 가짜 휴대폰이 승인하고, 가짜 bobby 휴대폰이 보낸 1:1 이 화면에
 * 뜨는지 앱이 스스로 찍은 그림으로 본다. 먼저 `npm run build`.
 *
 * 실행:  BINU_PC_API_URL=http://127.0.0.1:8765 npx tsx scripts/app-e2e.ts
 */

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

import { api, approveFromPhone, BASE, check, phoneOf, RUN } from './fake-world';

async function until(what: string, ok: () => boolean | Promise<boolean>, seconds = 20) {
  for (let i = 0; i < seconds * 5; i++) {
    if (await ok()) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`FAIL · timeout: ${what}`);
}

async function main(): Promise<void> {
  const n = Number.parseInt(RUN, 36) % 1_000_000;
  const alice = await phoneOf(`paa${RUN}`, `0105${String(n).padStart(7, '0')}`);
  const bobby = await phoneOf(`pab${RUN}`, `0104${String(n).padStart(7, '0')}`);
  const A = alice.addr.userId;
  // 서로 친구로 — 앱 친구 탭에 bobby 가 보이게.
  await api('/friends/requests', {
    token: alice.token,
    body: { target_username: bobby.addr.userId },
  });
  await api('/friends/requests', { token: bobby.token, body: { target_username: A } });
  const shots = mkdtempSync(join(tmpdir(), 'pc-app-'));
  const profile = `e2e-${RUN}`;
  const env: Record<string, string | undefined> = {
    ...process.env,
    BINU_PC_API_URL: BASE,
    BINU_PC_AUTOPAIR: '1',
    BINU_PC_DEBUG_DIR: shots,
    // 연결되고 메시지가 온 뒤 친구 탭을 누른다.
    BINU_PC_DEBUG_JS:
      "setInterval(() => { if (document.querySelector('.rooms li button')) document.querySelectorAll('.tab')[0]?.click(); }, 1000)",
  };
  delete env['ELECTRON_RUN_AS_NODE']; // VSCode 터미널은 이걸 켜 둔다 — 그대로면 Electron 이 node 로 뜬다.
  const app = spawn('node_modules/.bin/electron', ['.', `--profile=${profile}`], {
    env: env as NodeJS.ProcessEnv,
    stdio: 'ignore',
  });
  try {
    await until('QR 파일', () => existsSync(join(shots, 'qr.txt')));
    check(true, '앱이 QR 을 띄움');
    await approveFromPhone(alice, readFileSync(join(shots, 'qr.txt'), 'utf8'));
    let pcId = '';
    await until('연결', async () => {
      const list = await alice.list(A, true);
      pcId = list.devices.find((d) => d.kind === 'pc')?.device_id ?? '';
      return pcId !== '';
    });
    check(true, '앱이 alice 계정 PC 로 연결됨');
    await new Promise((r) => setTimeout(r, 3_000)); // 키 업로드 · 소켓
    await bobby.send(
      [{ addr: { userId: A, deviceId: pcId }, route: 'direct' }],
      {
        v: 1,
        type: 'text',
        id: randomBytes(16).toString('hex'),
        to: A,
        ts: Date.now(),
        text: '앱 화면 확인용 메시지',
      },
      randomBytes(16).toString('hex'),
    );
    check(true, 'bobby 휴대폰이 alice PC 로 보냄');
    await new Promise((r) => setTimeout(r, 12_000)); // 메시지 · 친구 탭 화면까지 찍히게
  } finally {
    app.kill();
    rmSync(join(homedir(), 'Library/Application Support/BINU PC', profile), {
      recursive: true,
      force: true,
    });
  }
  const pngs = readdirSync(shots)
    .filter((f) => f.endsWith('.png'))
    .sort();
  console.log(`그림 ${pngs.length}장: ${shots}`);
  console.log(pngs.map((p) => join(shots, p)).join('\n'));
  console.log('PASS');
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
