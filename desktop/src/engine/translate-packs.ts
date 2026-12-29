/**
 * 대화 번역 언어팩 — Firefox 번역 모델(MPL-2.0) 중 메모리를 덜 쓰는 판(base-memory). 한쪽 방향이 약 25 - 36MB 다.
 * 모두 영어를 거친다: 한국어 → 일본어 = koen + enja.
 */

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { zstdDecompressSync } from 'node:zlib';

import type { TranslateLang } from './translate-lang';

// shortcut: 지금은 Mozilla 배포 주소에서 받는다, 출시 전에 같은 파일을 우리 서버에 두고 이 주소만 바꾼다.
const PACK_URL =
  process.env.BINU_PC_PACK_URL ??
  'https://firefox-settings-attachments.cdn.mozilla.net/main-workspace/translations-models-v2/';

const PACKS = {
  aren: [
    {
      name: 'lex',
      path: '5fef8e32-9215-4eda-b63d-b4105b9820f6.zst',
      size: 1623998,
      sha256: '0dc3d51a8e41da0ee6f53784e04b2cd044e20e15f15b09aa9c1d96047de803b4',
    },
    {
      name: 'model',
      path: 'c1fc44d3-7b80-415e-9b74-57c4ee027559.zst',
      size: 22770191,
      sha256: 'beed6b0da7378dfe256a9c0604a0d07dcb2b9ad4ce5295ac1ea6f1c5815eed65',
    },
    {
      name: 'vocab',
      path: '324af319-7174-4574-a0e5-dc047a78aa33.zst',
      size: 349058,
      sha256: '4e7256a9b84ae2773a5b32a234418d1c111a018b9e1bf2580ad83972d5166687',
    },
  ],
  enar: [
    {
      name: 'lex',
      path: '6b7c1061-729a-44e3-858d-409a7061a704.zst',
      size: 1204697,
      sha256: 'f5fe1d8d145e38b4c6fd9f7a35d0d5779388fa135743561e1d25e982d7191222',
    },
    {
      name: 'model',
      path: '0d56ac93-c0ac-4854-b48e-09e38d51dace.zst',
      size: 22272394,
      sha256: '41dc919c1110508ad7f03ee53bbb28a54abd61d1b15bbc3fe51c5df5c9331016',
    },
    {
      name: 'vocab',
      path: '371728a2-8c02-4528-bd76-4cd1c4e8f05e.zst',
      size: 351089,
      sha256: '9f68a65a64d4c64ea41d94024160e1443ff51b6c7ba0a2f93e7702beaa0b1d25',
    },
  ],
  enja: [
    {
      name: 'lex',
      path: '83e22dc9-40c4-4ac1-8c25-5d3877b5f628.zst',
      size: 1751977,
      sha256: '8954d5b63432366992b22ad2aaa11895e2643014835049fe677655540a705915',
    },
    {
      name: 'model',
      path: 'a01a5318-41c7-4266-8fe1-66c105d6d711.zst',
      size: 32431590,
      sha256: 'f92259b9904812350b71f440c3328f3e2e856f31c1a3ab6002756380dd908e00',
    },
    {
      name: 'srcvocab',
      path: 'd10e4482-b9ba-4565-ab44-5ba3cebcf94b.zst',
      size: 345747,
      sha256: 'dd1e93d625d9a8d8a42f75255343f302ea37527933eda1a490652b66a7408a64',
    },
    {
      name: 'trgvocab',
      path: 'e54d177c-1131-4fbf-90ea-6741a98d6675.zst',
      size: 361180,
      sha256: '5384abf34f0e1298f795bd14909a577272059041e60f91a5eb10500e35d0ee98',
    },
  ],
  enko: [
    {
      name: 'lex',
      path: '81fc59a3-084c-4885-86d3-6636ab74ae79.zst',
      size: 2451078,
      sha256: 'd98258e56fd35c59555836286aeb4278df8275ee8b5eed314003d0895e93cc40',
    },
    {
      name: 'model',
      path: 'bcc59468-c032-43c4-9539-6e14fc2707f3.zst',
      size: 33362245,
      sha256: '27a1ff5306d9325192e19bec69ad7ca870208937701602cdd259f49d53353fe6',
    },
    {
      name: 'srcvocab',
      path: '16b94e20-f11a-49fe-81fd-762d86b5ad69.zst',
      size: 345003,
      sha256: '5d8d6196ece8c45747b78dfeea1364dc4097271ff04aea81364aa6133c080d50',
    },
    {
      name: 'trgvocab',
      path: '727c6d70-15ca-4e86-8310-d6303efbb893.zst',
      size: 348381,
      sha256: '0e9e37fe978a94ffa908180719517121d95b751012306976edf4e64f246ba78c',
    },
  ],
  enzh: [
    {
      name: 'lex',
      path: '900beaed-2dba-4a88-ad7c-852ec9e73f6a.zst',
      size: 2499275,
      sha256: 'c7e4b2ee202e6cf526d07f9c5a47b759ba32b0b42a5353d3db4ee1ff3bfb5217',
    },
    {
      name: 'model',
      path: '321191b6-2c42-4bca-84ec-b7b074b67bd6.zst',
      size: 32923790,
      sha256: 'f0c96e546b0af7c1fe84647d450b1eba0b0591c167e1ead135b334e4b54f6e08',
    },
    {
      name: 'srcvocab',
      path: '83278466-fec4-4944-a99d-c2372fa9de88.zst',
      size: 348078,
      sha256: 'ec495ad8f0c80ba4eae5ac3b9a8e2ccb4a3a7becb1992efcfea5f4653ffdece1',
    },
    {
      name: 'trgvocab',
      path: '84236654-1b66-42fc-9ba2-74c37f27e5eb.zst',
      size: 354994,
      sha256: '25c6c984a7556cb6478b9f1748ff68d8fd433c0e7d472bfdbd4d64a2dffa21f1',
    },
  ],
  jaen: [
    {
      name: 'lex',
      path: '55f9a9f0-891f-448b-85b7-d62488b45b1e.zst',
      size: 3359102,
      sha256: '571403c44adfa4d545e9e4d537e0e7e56ab6bc3858669db7545c70b0bf39f31e',
    },
    {
      name: 'model',
      path: '74c6f502-909a-4683-a5f3-e1283ad086a9.zst',
      size: 31973916,
      sha256: 'dadb385632174c77ab57c130c9e3cab1cd1a6874fe85b799a8b0af439fe78c91',
    },
    {
      name: 'vocab',
      path: '9c331ae2-c079-425a-908b-c1a3192dcfaa.zst',
      size: 617539,
      sha256: 'f41f32e36f879643a47fedbd0616fa12f416da62e23af8620ee4fc7705217acc',
    },
  ],
  koen: [
    {
      name: 'lex',
      path: 'fbd16dc3-f550-4754-9b0b-ba88120ff8cc.zst',
      size: 3119058,
      sha256: 'e09289af785ede03003a4ba0671095711211e203a0c10b966be0bb61d7c62010',
    },
    {
      name: 'model',
      path: 'f4de8251-2ac0-4a4d-b0d4-d229ef050314.zst',
      size: 31458175,
      sha256: '439031098a88a1975b0d3bfaccf99ea5a6c8448345a54e64ac9e1f032af07e7f',
    },
    {
      name: 'vocab',
      path: '38107fa5-ef4b-4eb8-b6a7-8ef468b61121.zst',
      size: 595536,
      sha256: '0ada2b1c9fde85c727ee88d702d1444f9ae427fa85a5bc269035b936ba4a6673',
    },
  ],
  zhen: [
    {
      name: 'lex',
      path: 'a2261cbe-7fe7-498d-a128-c08d918b42fc.zst',
      size: 3427789,
      sha256: '59d9e4341d8cd4403ea1d12fc54c6100c4f25a7529df1f21f3d35952808e7d45',
    },
    {
      name: 'model',
      path: '8bb74789-fad9-40e0-8f49-d3e017106138.zst',
      size: 32186434,
      sha256: '37af47d465cd0bfdf5cf3c6452e860c6682519a7109f86c33cf5f332a3f4cfa4',
    },
    {
      name: 'vocab',
      path: '369efa59-d98e-4aa9-8a91-363ba16c3ba7.zst',
      size: 611595,
      sha256: '4f9c18c3665d995845a4e3ff71476a881a2c4257a5caf88a042237f4d1f14e58',
    },
  ],
};

export type Pair = keyof typeof PACKS;

/** 이 번역에 필요한 방향들 — 영어가 한쪽이면 하나, 아니면 영어를 거쳐 둘. */
export const pairsFor = (source: TranslateLang, target: TranslateLang): Pair[] =>
  source === target
    ? []
    : ([source === 'en' ? '' : `${source}en`, target === 'en' ? '' : `en${target}`].filter(
        Boolean,
      ) as Pair[]);

/** 아직 이 PC 에 없는 언어팩의 크기(바이트). 0 이면 다 있다. */
export const missingBytes = (dir: string, pairs: Pair[]): number =>
  [...new Set(pairs)]
    .filter((p) => !existsSync(join(dir, p)))
    .reduce((sum, p) => sum + PACKS[p].reduce((n, f) => n + f.size, 0), 0);

const getting = new Map<string, Promise<void>>();

/** 언어팩을 받아 확인하고 푼다. 있으면 바로 끝난다. 같은 것을 같이 부르면 한 번만 받는다. */
export function ensurePack(dir: string, pair: Pair): Promise<void> {
  const home = join(dir, pair);
  if (existsSync(home)) return Promise.resolve();
  const running = getting.get(home);
  if (running !== undefined) return running;
  const job = (async () => {
    // 다 받은 뒤에 이름을 바꾼다 — 받다 꺼져도 반쪽 언어팩을 쓰지 않는다.
    const tmp = `${home}.part`;
    rmSync(tmp, { recursive: true, force: true });
    mkdirSync(tmp, { recursive: true });
    for (const f of PACKS[pair]) {
      const res = await fetch(PACK_URL + f.path, { signal: AbortSignal.timeout(300_000) });
      if (!res.ok) throw new Error(`language pack ${res.status}`);
      const bytes = Buffer.from(await res.arrayBuffer());
      if (createHash('sha256').update(bytes).digest('hex') !== f.sha256) {
        throw new Error('language pack hash mismatch');
      }
      writeFileSync(join(tmp, `${f.name}.bin`), zstdDecompressSync(bytes));
    }
    renameSync(tmp, home);
  })().finally(() => getting.delete(home));
  getting.set(home, job);
  return job;
}
