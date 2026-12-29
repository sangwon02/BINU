/**
 * PC 엔진 시험 — Electron 없이 PcEngine 두 개(alice PC · bobby PC)를 진짜 서버에 붙인다. 휴대폰은 가짜.
 *
 *   1. 가짜 휴대폰이 PC 엔진이 띄운 QR 을 승인 → 엔진이 연결 · 키 업로드 · 소켓
 *   2. alice PC → bobby: bobby PC · bobby 휴대폰이 받고, alice 휴대폰에 내 메시지(own)가 쌓인다
 *   3. bobby PC 답장 → alice PC, bobby 휴대폰 → alice PC, alice 휴대폰의 전달(forward) → alice PC
 *   1-2. 연결하면 PC 가 휴대폰에 이전 대화를 요청하고, 휴대폰이 보낸 묶음을 합친다
 *   2-1. 옛 앱 상대(carol)에게 PC 가 보내면 내 휴대폰에 대신 보내 달라고 맡긴다 → 사본이 오면 '보냄', 실패 알림이면 '실패'
 *   3-1. 읽음: bobby PC 가 읽으면 alice PC 의 "1" 이 지워지고, alice 휴대폰이 읽으면 alice PC 의 안 읽음이 0
 *   3-6. 사진 · 영상 저장, 수정 · 댓글, 반응 · 삭제(꺼져 있던 PC 포함), 단톡 안 읽은 사람 수, 꾸민 아바타 조합
 *   3-7. 옛 앱 단톡 멤버 전달, 단톡 만들기 · 초대 · 나가기(휴대폰에 부탁), 알림 끄기 · 대화 지우기, 이름 · 사진 · 차단
 *   3-9. 콕 찌르기 — 찌르기 · 반응 · 글 · 나가기, 내 기기끼리 열쇠 나누기
 *   3-10. 사라지는 메시지 — 1:1 · 단톡, 보낸 쪽 · 읽은 쪽 각자 세기, 껐다 켜도 지워진다
 *   3-10b. 대화 찾기 — 방 이름 · 글(수정본은 새 글로), 사진 · 이모티콘 · 댓글 · 지운 글은 빼고
 *   4. alice PC 를 껐다 켜도(같은 저장소) 세션이 이어진다 · 꺼져 있던 동안의 읽음도 맞춘다
 *   5. 휴대폰에서 연결 해제 → alice PC 가 스스로 정리 · 그 전에 보낸 글은 꺼져 있던 bobby PC 도 받는다
 *
 * 실행:  BINU_PC_API_URL=http://127.0.0.1:8765 npm run engine-smoke
 */

import { randomBytes } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { decryptChunk, encryptChunk } from '@/crypto/chunked-file-crypto';
import { fromBase64 } from '@/crypto/encoding';
import { deriveGroupId } from '@/crypto/group/group-identity';
import { mediaOpen, mediaSeal } from '@/crypto/normal/media';
import { buildContactCardBody, buildFriendCardBody } from '@/features/chats/chat-card';
import {
  decodeMediaRefPayloadOrNull,
  encodeMediaRefPayload,
} from '@/features/media/media-envelope';
import {
  decodeMediaBodyText,
  encodeMediaBodyText,
  messageIdHexToBytes,
} from '@/features/chats/normal-media-body-codec';
import { encodeReplyBodyText } from '@/features/chats/normal-reply-body-codec';
import { encodeTtlBodyText } from '@/features/chats/normal-ttl-body-codec';
import { devicePrincipal } from '@/features/linked-devices/device-crypto';
import { MASTICON_IDS } from '@/features/chats/veil-masticon';
import { buildStickerBody } from '@/features/stickers/sticker-body';
import { generatePokeKeyPair } from '@/features/poke/poke-crypto';

import { PcEngine, type PcAlert } from '../src/engine/engine';
import { mediaOf } from '../src/engine/media';
import { EncryptedFileStore } from '../src/engine/store';

import {
  api,
  approveFromPhone,
  BASE,
  check,
  phoneOf,
  RUN,
  signup,
  type FakeDevice,
} from './fake-world';

const hexId = () => randomBytes(16).toString('hex');

async function until(what: string, ok: () => boolean, seconds = 10): Promise<void> {
  for (let i = 0; i < seconds * 10; i++) {
    if (ok()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`FAIL · timeout: ${what}`);
}

function engineAt(dir: string, key: Buffer, label: string): PcEngine {
  return new PcEngine({
    server: BASE,
    store: new EncryptedFileStore(dir, key),
    label,
    log: () => undefined,
  });
}

async function linkEngine(phone: FakeDevice, dir: string, key: Buffer): Promise<PcEngine> {
  const engine = engineAt(dir, key, `${phone.addr.userId} PC`);
  await engine.start();
  await engine.startPairing();
  const qr = engine.snapshot().qr;
  check(qr !== null, 'PC 엔진이 QR 을 띄움');
  await approveFromPhone(phone, qr!.text);
  await until(
    'PC 연결 + 소켓',
    () => engine.snapshot().phase === 'linked' && engine.snapshot().online,
  );
  check(engine.snapshot().me === phone.addr.userId, `PC 가 ${phone.addr.userId} 계정으로 연결됨`);
  return engine;
}

const texts = (e: PcEngine, room: string) => e.messages(room).map((m) => m.text);

async function main(): Promise<void> {
  console.log(`PC 엔진 시험 · ${BASE} · run ${RUN}`);
  const n = Number.parseInt(RUN, 36) % 1_000_000;
  const alice = await phoneOf(`pea${RUN}`, `0107${String(n).padStart(7, '0')}`);
  const bobby = await phoneOf(`peb${RUN}`, `0106${String(n).padStart(7, '0')}`);
  const A = alice.addr.userId;
  const B = bobby.addr.userId;
  // 옛 앱 친구 — 가입만 하고 PC 기능(신형 휴대폰 등록)은 없다.
  const C = `pec${RUN}`;
  const cToken = await signup(C, `0103${String(n).padStart(7, '0')}`);
  await api('/me/nickname', {
    method: 'PATCH',
    token: cToken,
    body: { nickname: '옛앱친구' },
  });
  await alice.connect();
  await bobby.connect();

  console.log('1) QR 연결');
  const aliceDir = mkdtempSync(join(tmpdir(), 'pc-a-'));
  const aliceKey = randomBytes(32);
  let pcA = await linkEngine(alice, aliceDir, aliceKey);
  const bobbyDir = mkdtempSync(join(tmpdir(), 'pc-b-'));
  const bobbyKey = randomBytes(32);
  let pcB = await linkEngine(bobby, bobbyDir, bobbyKey);

  const alicePcId = (await alice.list(A, true)).devices.find((d) => d.kind === 'pc')!.device_id;
  const toAlicePc = [{ addr: { userId: A, deviceId: alicePcId }, route: 'own' as const }];

  console.log('1-2) 이전 대화 가져오기');
  check(pcA.snapshot().history !== null, 'PC 에 이전 대화 안내가 뜬다');
  const req = await alice
    .waitFor((m) => m.body.type === 'history_request', 'alice 휴대폰 ← 이전 대화 요청')
    .then(() => alice.inbox.find((m) => m.body.type === 'history_request')!);
  check(req.sender.deviceId === alicePcId, '요청은 alice PC 가 보냄');
  await until('안내 = 휴대폰 기다림', () => pcA.snapshot().history?.phase === 'waiting');
  const old1 = hexId();
  const old2 = hexId();
  await alice.send(
    toAlicePc,
    {
      v: 1,
      type: 'history',
      id: hexId(),
      ts: Date.now(),
      peer: 'oldpal',
      rows: [
        { id: old1, from: 'oldpal', ts: 1_000, text: '예전 대화' },
        { id: old2, from: A, ts: 2_000, text: null },
        { id: hexId(), from: 'oldpal', ts: 1_500, text: null, card: buildContactCardBody('예전엄마') },
      ],
      done: false,
    },
    hexId(),
  );
  await until('묶음 1', () => texts(pcA, 'oldpal').includes('예전 대화'));
  check(pcA.snapshot().history?.phase === 'importing', '가져오는 중 안내');
  await alice.send(
    toAlicePc,
    {
      v: 1,
      type: 'history',
      id: hexId(),
      ts: Date.now(),
      peer: 'oldpal',
      rows: [{ id: old1, from: 'oldpal', ts: 1_000, text: '예전 대화' }],
      done: true,
      peer_read_ts: 2_000,
    },
    hexId(),
  );
  await until('가져오기 끝', () => pcA.snapshot().history === null);
  check(
    pcA.snapshot().peerReads.oldpal === 2_000,
    '이전 대화의 상대가 읽은 곳 → 내 예전 글에 1 없음',
  );
  const oldRows = pcA.messages('oldpal');
  check(oldRows.length === 3, '같은 줄이 두 번 와도 하나(id 로 합침)');
  check(oldRows[1]!.text === buildContactCardBody('예전엄마'), '이전 대화의 카드(card 칸)');
  check(oldRows[2]!.mine && oldRows[2]!.text === null, '내 예전 글 · 원문 없는 자리');
  check(
    pcA.snapshot().rooms.find((r) => r.peer === 'oldpal')?.unread === 0,
    '이전 대화는 안 읽음 수를 안 늘린다',
  );

  console.log('1-1) PC 에서 친구 찾기 · 추가');
  const found = await pcA.searchPeople(B);
  check(
    found.some((p) => p.username === B && p.relation === 'none'),
    'alice PC 가 bobby 를 검색',
  );
  check(await pcA.addFriend(B), 'alice PC 에서 친구 추가(요청)');
  const incoming = await pcB.friendRequests();
  check(
    incoming.some((r) => r.username === A),
    'bobby PC 에 받은 요청',
  );
  check(
    await pcB.acceptFriend(incoming.find((r) => r.username === A)!.requestId),
    'bobby PC 가 수락',
  );
  const friendsOfA = await pcA.friends();
  check(
    friendsOfA.some((f) => f.username === B),
    'alice PC 친구 목록에 bobby',
  );
  check(
    pcA.nameOf(B) === friendsOfA.find((f) => f.username === B)!.nickname,
    '대화 목록 이름 = 닉네임',
  );

  console.log('2) alice PC → bobby');
  await pcA.sendText(B, '안녕 PC에서');
  await until('bobby PC 수신', () => texts(pcB, A).includes('안녕 PC에서'));
  check(true, 'bobby PC 가 받음');
  await bobby.waitFor((m) => m.body.text === '안녕 PC에서', 'bobby 휴대폰');
  check(true, 'bobby 휴대폰도 받음');
  await alice.waitFor((m) => m.body.text === '안녕 PC에서' && m.body.to === B, 'alice 휴대폰 own');
  check(true, 'alice 휴대폰에 내 메시지(own)');
  check(pcA.messages(B)[0]?.status === 'sent', "alice PC 말풍선 '보냄'");

  console.log('2-1) 옛 앱 친구에게 PC 에서 보내기 = 내 휴대폰이 대신');
  await pcA.sendText(C, '옛 앱에게 PC에서');
  pcA.snapshot(); // 대화 목록을 그리면 모르는 이름을 찾는다
  await until('친구 아닌 상대 이름', () => pcA.nameOf(C) === '옛앱친구');
  check(true, '친구가 아닌 상대도 대화 목록에 닉네임(아이디 아님)');
  await alice.waitFor(
    (m) => m.body.type === 'send_command' && m.body.to === C,
    'alice 휴대폰 ← 대신 보내기 부탁',
  );
  const cmd = alice.inbox.find((m) => m.body.type === 'send_command')!.body;
  check(cmd.text === '옛 앱에게 PC에서', '부탁에 글이 그대로');
  await until('PC 상태 = 휴대폰에 맡김', () => pcA.messages(C)[0]?.status === 'relay');
  // 휴대폰이 보냈다 → 평소처럼 내 PC 에 사본(own text)
  await alice.send(
    toAlicePc,
    { v: 1, type: 'text', id: cmd.id, to: C, ts: cmd.ts, text: cmd.text },
    hexId(),
  );
  await until("PC 상태 = '보냄'", () => pcA.messages(C)[0]?.status === 'sent');
  check(pcA.messages(C).length === 1, '사본이 와도 말풍선은 하나');
  await pcA.sendText(C, '이건 실패');
  await alice.waitFor((m) => m.body.text === '이건 실패', 'alice 휴대폰 ← 두 번째 부탁');
  const cmd2 = alice.inbox.find((m) => m.body.text === '이건 실패')!.body;
  await alice.send(toAlicePc, { v: 1, type: 'send_failed', id: cmd2.id, to: C, ts: 1 }, hexId());
  await until("PC 상태 = '실패'", () => pcA.messages(C)[1]?.status === 'failed');
  check(true, '휴대폰이 못 보냈다고 하면 PC 에 실패 표시');

  console.log('3) 답장 · 휴대폰 발 · 전달');
  await pcB.sendText(A, '답장 from bobby PC');
  await until('alice PC 답장', () => texts(pcA, B).includes('답장 from bobby PC'));
  check(true, 'bobby PC 답장이 alice PC 에');
  await bobby.send(
    [{ addr: { userId: A, deviceId: alicePcId }, route: 'direct' }],
    {
      v: 1,
      type: 'text',
      id: hexId(),
      to: A,
      ts: Date.now(),
      text: '휴대폰에서 보냄',
    },
    hexId(),
  );
  await until('alice PC ← bobby 휴대폰', () => texts(pcA, B).includes('휴대폰에서 보냄'));
  check(true, 'bobby 휴대폰이 보낸 것도 alice PC 에');
  await alice.send(
    [{ addr: { userId: A, deviceId: alicePcId }, route: 'own' }],
    {
      v: 1,
      type: 'forward',
      id: hexId(),
      from: 'oldfriend',
      ts: Date.now(),
      text: '옛 앱 친구',
    },
    hexId(),
  );
  await until('alice PC ← 전달', () => texts(pcA, 'oldfriend').includes('옛 앱 친구'));
  check(true, '휴대폰이 넘겨준 옛 앱 친구 메시지가 alice PC 에');

  console.log('3-1) 읽음 동기화 · "1"');
  const unreadOf = (e: PcEngine, peer: string) =>
    e.snapshot().rooms.find((r) => r.peer === peer)?.unread ?? -1;
  const myTs = pcA.messages(B).find((m) => m.text === '안녕 PC에서')!.ts;
  check((pcA.snapshot().peerReads[B] ?? 0) < myTs, 'bobby 가 읽기 전 = 1');
  pcB.markRead(A);
  await until('alice PC ← bobby 가 읽음', () => (pcA.snapshot().peerReads[B] ?? 0) >= myTs);
  check(true, 'bobby PC 에서 읽으면 alice PC 의 1 이 사라진다(휴대폰 없이)');
  check(unreadOf(pcA, B) === 2, 'alice PC 안 읽음 2');
  const lastFromB = Math.max(
    ...pcA
      .messages(B)
      .filter((m) => !m.mine)
      .map((m) => m.ts),
  );
  const phoneRead = await api('/signals', {
    token: alice.token,
    body: {
      type: 'read_cursor',
      local_message_id: B,
      peer_user_id: B,
      payload: { up_to_ts: lastFromB },
    },
  });
  check(phoneRead.status === 200, 'alice 휴대폰이 읽음을 보냄(예전 모양)');
  await until('alice PC 안 읽음 0', () => unreadOf(pcA, B) === 0);
  check(true, 'alice 휴대폰에서 읽으면 alice PC 의 안 읽음도 0');
  let pings = 0;
  pcA.on('incoming', () => (pings += 1));
  await bobby.send(
    [{ addr: { userId: A, deviceId: alicePcId }, route: 'direct' }],
    {
      v: 1,
      type: 'text',
      id: hexId(),
      to: A,
      ts: lastFromB - 1,
      text: '늦게 온 옛 글',
    },
    hexId(),
  );
  await until('늦은 글 도착', () => texts(pcA, B).includes('늦게 온 옛 글'));
  check(unreadOf(pcA, B) === 0 && pings === 0, '이미 읽은 곳보다 앞선 글은 안 읽음 · 알림 아님');
  await bobby.send(
    [{ addr: { userId: A, deviceId: alicePcId }, route: 'direct' }],
    { v: 1, type: 'text', id: hexId(), to: A, ts: Date.now(), text: '새 글' },
    hexId(),
  );
  await until('새 글 알림', () => pings === 1);
  check(unreadOf(pcA, B) === 1, '새 글은 안 읽음 1 + 알림');

  console.log('3-2) 사진 받기');
  const photo = randomBytes(5_000); // 서버는 열어 보지 않는다 — 아무 바이트
  const photoId = hexId();
  const ticket = await api('/media/upload_ticket', {
    token: bobby.token,
    body: { size: photo.length },
  });
  const sealed = mediaSeal(
    {
      fileBytes: photo,
      contentType: 'image/jpeg',
      messageId: messageIdHexToBytes(photoId)!,
    },
    ticket.json.attachment_id,
  );
  const put = await fetch(`${BASE}/media/upload/${ticket.json.attachment_id}`, {
    method: 'PUT',
    headers: { authorization: `Bearer ${bobby.token}` },
    body: sealed.ciphertext.slice(),
  });
  check(put.ok, 'bobby 휴대폰이 사진 암호문을 올림');
  await bobby.send(
    [{ addr: { userId: A, deviceId: alicePcId }, route: 'direct' }],
    {
      v: 1,
      type: 'text',
      id: photoId,
      to: A,
      ts: Date.now(),
      text: encodeMediaBodyText(sealed.body),
    },
    hexId(),
  );
  await until('사진 도착', () => pcA.messages(B).some((m) => m.id === photoId));
  check(
    pcA.snapshot().rooms.find((r) => r.peer === B)?.last === '사진',
    '대화 목록엔 열쇠 든 글 대신 "사진"',
  );
  const opened = await pcA.openMedia(B, photoId);
  check(
    opened?.mime === 'image/jpeg' && Buffer.from(opened.bytes).equals(photo),
    'PC 가 PC 토큰으로 원본을 받아 연다 — 보낸 사진과 같은 바이트',
  );

  console.log('3-3) PC 에서 사진 보내기');
  const outPhoto = randomBytes(7_000);
  await pcA.sendMedia(B, {
    bytes: outPhoto,
    mime: 'image/png',
    name: 'pc.png',
  });
  await bobby.waitFor(
    (m) =>
      typeof m.body.text === 'string' && m.body.text.startsWith('\x1eMEDIA\x1e') && m.body.to === B,
    'bobby 휴대폰 ← PC 사진',
  );
  const got = bobby.inbox.find(
    (m) => typeof m.body.text === 'string' && m.body.text.startsWith('\x1eMEDIA\x1e'),
  )!;
  const { body: outBody } = decodeMediaBodyText(got.body.text as string);
  const blob = await fetch(`${BASE}/media/blob/${outBody.attachmentId}`, {
    headers: { authorization: `Bearer ${bobby.token}` },
  });
  const plain = mediaOpen(
    outBody,
    new Uint8Array(await blob.arrayBuffer()),
    messageIdHexToBytes(got.body.id as string)!,
  );
  check(
    Buffer.from(plain).equals(outPhoto),
    'bobby 휴대폰이 PC 가 보낸 사진을 휴대폰 방식 그대로 연다',
  );
  await until('bobby PC 도 받음', () => pcB.messages(A).some((m) => m.id === got.body.id));
  check(
    (await pcB.openMedia(A, got.body.id as string))?.bytes.length === outPhoto.length,
    'bobby PC 도 연다',
  );
  check(
    pcA.messages(B).find((m) => m.id === got.body.id)?.status === 'sent',
    "alice PC 말풍선 '보냄'",
  );

  console.log(
    '3-4) 큰 영상 — 휴대폰 코드로 봉인한 것을 PC 가 풀고, PC 가 봉인한 것을 휴대폰 코드가 푼다',
  );
  const video = randomBytes(5_000);
  const chunk = 1_024; // 실제는 16 MiB — 글에 적힌 청크 크기를 따르는지 보려고 작게
  const fileKey = randomBytes(32);
  const sealedVideo = Buffer.concat(
    Array.from({ length: Math.ceil(video.length / chunk) }, (_, i) =>
      encryptChunk(fileKey, i, video.subarray(i * chunk, (i + 1) * chunk)),
    ),
  );
  const created = await api('/media/uploads', {
    token: bobby.token,
    body: { conversation_id: A, file_size: sealedVideo.length },
  });
  check(created.status === 201, `bobby 가 큰 영상 자리 예약 (${created.status})`);
  await fetch(`${BASE}${created.json.upload.url}`, {
    method: 'PUT',
    headers: { authorization: `Bearer ${bobby.token}`, 'content-type': 'application/octet-stream' },
    body: sealedVideo,
  });
  await api(`/media/uploads/${created.json.media_id}/complete`, { token: bobby.token, body: {} });
  const videoId = hexId();
  await bobby.send(
    [{ addr: { userId: A, deviceId: alicePcId }, route: 'direct' }],
    {
      v: 1,
      type: 'text',
      id: videoId,
      to: A,
      ts: Date.now(),
      text: encodeMediaRefPayload({
        type: 'video',
        mime: 'video/mp4',
        name: 'big.mp4',
        size: video.length,
        mediaId: created.json.media_id,
        fileKey,
        chunkSize: chunk,
        chunkCount: Math.ceil(video.length / chunk),
      }),
    },
    hexId(),
  );
  await until('큰 영상 도착', () => pcA.messages(B).some((m) => m.id === videoId));
  check(pcA.snapshot().rooms.find((r) => r.peer === B)?.last === '동영상', '목록엔 "동영상"');
  const big = await pcA.openLargeMedia(B, videoId, mkdtempSync(join(tmpdir(), 'pc-cache-')));
  check(
    big !== null && (await big.read(1_000, 3_100)).equals(video.subarray(1_000, 3_101)),
    'PC 가 청크 경계를 넘는 구간을 휴대폰과 같은 값으로 푼다',
  );
  const bigFile = join(mkdtempSync(join(tmpdir(), 'pc-big-')), 'out.mp4');
  const outVideo = randomBytes(40_000);
  writeFileSync(bigFile, outVideo);
  await pcA.sendLargeVideo(B, {
    path: bigFile,
    size: outVideo.length,
    mime: 'video/mp4',
    name: 'out.mp4',
  });
  const isRef = (m: FakeDevice['inbox'][number]) =>
    typeof m.body.text === 'string' && decodeMediaRefPayloadOrNull(m.body.text) !== null;
  await bobby.waitFor(isRef, 'bobby 휴대폰 ← PC 큰 영상');
  const ref = decodeMediaRefPayloadOrNull(bobby.inbox.find(isRef)!.body.text as string)!;
  const url = await api(`/media/uploads/${ref.media_id}/download-url`, { token: bobby.token });
  const blobRes = await fetch(`${BASE}${url.json.download_url}`, {
    headers: { authorization: `Bearer ${bobby.token}` },
  });
  const opened0 = decryptChunk(
    Buffer.from(ref.file_key, 'base64'),
    0,
    new Uint8Array(await blobRes.arrayBuffer()),
  );
  check(
    opened0 !== null && Buffer.from(opened0).equals(outVideo),
    'bobby 휴대폰 코드가 PC 가 보낸 큰 영상을 푼다',
  );

  console.log('3-5) 일반 단톡 — 목록 · 받기 · 보내기 · 이전 대화');
  const G = `g_${randomBytes(32).toString('hex')}`;
  // 단톡은 서로 친구끼리만 만든다 — 옛 앱 친구 C 가 추가하고, alice 휴대폰이 맞추가한다
  const alerts: string[] = [];
  const hear = (e: PcEngine, who: string) =>
    e.on('alert', (a: PcAlert) => alerts.push(`${who}|${a.title}|${a.body}`));
  hear(pcA, 'alice');
  hear(pcB, 'bobby');
  await api('/friends/requests', { token: cToken, body: { target_username: A } });
  await until('친구 추가 알림', () => alerts.includes('alice|친구|옛앱친구님이 회원님을 추가했어요'));
  await until('받은 요청 1', () => pcA.snapshot().requests === 1);
  await api('/friends/requests', { token: alice.token, body: { target_username: C } });
  await until('받은 요청 0', () => pcA.snapshot().requests === 0);
  check(alerts.length === 1, '누가 나를 추가하면 PC 에 알림 한 번, 휴대폰에서 받으면 PC 의 요청 수도 0');
  const made = await api('/conversations/group', {
    token: alice.token,
    body: { id: G, title: `PC 단톡 ${RUN}`, member_usernames: [B, C] },
  });
  check(made.status === 200, `alice 휴대폰이 단톡을 만듦 (${made.status})`);
  await pcA.groups();
  await pcB.groups();
  const listed = pcA.snapshot().rooms.find((r) => r.peer === G);
  check(
    listed?.name === `PC 단톡 ${RUN}` && listed.group?.members.length === 3,
    'PC 목록에 단톡 이름 · 멤버 3명',
  );
  check(
    pcB.snapshot().rooms.some((r) => r.peer === G),
    'bobby PC 목록에도 단톡',
  );
  // bobby 신형 휴대폰이 단톡에 쓴다 → 멤버(alice)의 기기 전부(group) + 자기 PC(own)
  const aliceAll = (await bobby.list(A, true)).devices.map((d) => ({
    addr: { userId: A, deviceId: d.device_id },
    route: 'group' as const,
    group: G,
  }));
  const bobbyPcId = (await bobby.list(B, true)).devices.find((d) => d.kind === 'pc')!.device_id;
  const g1 = hexId();
  await bobby.send(
    [...aliceAll, { addr: { userId: B, deviceId: bobbyPcId }, route: 'own' as const }],
    {
      v: 1,
      type: 'group_text',
      id: g1,
      group: G,
      from: B,
      ts: Date.now(),
      text: '단톡 from bobby 휴대폰',
    },
    g1,
  );
  await until('alice PC 단톡 수신', () => texts(pcA, G).includes('단톡 from bobby 휴대폰'));
  await until('bobby PC 내 글', () => pcB.messages(G).some((m) => m.id === g1 && m.mine));
  check(pcA.messages(G).find((m) => m.id === g1)?.from === B, '단톡 글의 작성자 = bobby');
  check(pcA.snapshot().rooms.find((r) => r.peer === G)!.unread === 1, '단톡 안 읽음 1');
  // 남의 이름으로 쓴 단톡 글은 받지 않는다
  const forged = hexId();
  await bobby.send(
    aliceAll.filter((t) => t.addr.deviceId !== 'phone'),
    {
      v: 1,
      type: 'group_text',
      id: forged,
      group: G,
      from: C,
      ts: Date.now(),
      text: '가짜',
    },
    forged,
  );
  // alice PC → 단톡: bobby 휴대폰 · PC 는 바로 받고, 옛 앱 C 에게는 alice 휴대폰이 전달한다
  await pcA.sendText(G, '단톡 from alice PC');
  await bobby.waitFor(
    (m) => m.body.type === 'group_text' && m.body.text === '단톡 from alice PC',
    'bobby 휴대폰 ← alice PC 단톡',
  );
  await until('bobby PC ← alice PC 단톡', () => texts(pcB, G).includes('단톡 from alice PC'));
  await alice.waitFor(
    (m) => m.body.type === 'group_text' && m.body.text === '단톡 from alice PC',
    'alice 휴대폰 ← 내 PC 단톡 사본',
  );
  const mineRow = pcA.messages(G).find((m) => m.text === '단톡 from alice PC')!;
  check(
    mineRow.status === 'sent' && mineRow.note === '옛 앱을 쓰는 1명에게는 휴대폰 앱을 열면 전달돼요',
    `내 단톡 글: ${mineRow.status} · ${mineRow.note}`,
  );
  const forPhone = alice.inbox.find((m) => m.body.id === mineRow.id)!.body;
  check(String(forPhone.relay) === C, '휴대폰에 온 사본에 옛 앱 멤버 C 가 적혀 있다');
  await alice.send(toAlicePc, { ...forPhone, relay: undefined }, hexId());
  await until('전달 뒤 안내 지움', () => pcA.messages(G).find((m) => m.id === mineRow.id)!.note === undefined);
  check(texts(pcA, G).filter((t) => t === '단톡 from alice PC').length === 1, '휴대폰 사본이 와도 한 줄');
  check(!texts(pcA, G).includes('가짜'), '남의 이름으로 쓴 단톡 글은 버린다');
  // 휴대폰이 넘겨준 이전 단톡 대화(peer=null + group)
  const gOld = hexId();
  await alice.send(
    toAlicePc,
    {
      v: 1,
      type: 'history',
      id: hexId(),
      ts: Date.now(),
      peer: null,
      group: G,
      rows: [{ id: gOld, from: C, ts: 500, text: '예전 단톡' }],
      done: true,
    },
    hexId(),
  );
  await until('이전 단톡 대화', () => texts(pcA, G).includes('예전 단톡'));
  check(
    pcA.snapshot().rooms.find((r) => r.peer === G)!.unread === 1,
    '이전 대화는 안 읽음을 늘리지 않음',
  );

  console.log('3-6) 저장 · 수정 · 댓글 · 반응 · 삭제 · 단톡 읽음 · 아바타');
  const saveDir = mkdtempSync(join(tmpdir(), 'pc-save-'));
  await pcA.saveMedia(B, photoId, saveDir, join(saveDir, 'a.jpg'));
  check(readFileSync(join(saveDir, 'a.jpg')).equals(photo), '사진 저장 = 원본과 같은 바이트');
  await pcA.saveMedia(B, videoId, saveDir, join(saveDir, 'b.mp4'));
  check(readFileSync(join(saveDir, 'b.mp4')).equals(video), '큰 영상 저장 = 원본과 같은 바이트');
  const refused = await pcA.saveMedia(B, hexId(), saveDir, join(saveDir, 'c.jpg')).then(
    () => false,
    () => true,
  );
  check(
    refused && !readdirSync(saveDir).some((f) => f.startsWith('c.jpg') || f.endsWith('.part')),
    '없는 글은 저장 실패 · 반쪽 파일 없음',
  );

  const lastOf = (e: PcEngine, room: string) => e.snapshot().rooms.find((r) => r.peer === room)!;
  const marked = (target: string, author: string, text: string, flag: 'edit' | 'comment') =>
    `${encodeReplyBodyText({ messageId: target, senderId: author, snippet: '' }, text).slice(0, -1)},"${flag}":true}`;
  const signal = (token: string, type: string, id: string, where: object, payload?: object) =>
    api('/signals', { token, body: { type, local_message_id: id, ...where, ...(payload && { payload }) } });

  await pcB.sendText(A, '고칠 글');
  await until('고칠 글 도착', () => texts(pcA, B).includes('고칠 글'));
  const target = pcA.messages(B).find((m) => m.text === '고칠 글')!;
  const beforeEdit = { unread: unreadOf(pcA, B), ts: lastOf(pcA, B).ts, pings };
  await pcB.sendText(A, marked(target.id, B, '고친 글', 'edit'));
  await until('목록 미리보기 = 고친 글', () => lastOf(pcA, B).last === '고친 글');
  check(
    unreadOf(pcA, B) === beforeEdit.unread &&
      lastOf(pcA, B).ts === beforeEdit.ts &&
      pings === beforeEdit.pings,
    '수정본은 안 읽음 · 순서 · 알림을 안 바꾼다',
  );
  check(
    bobby.inbox.some((m) => typeof m.body.text === 'string' && m.body.text.endsWith('"edit":true}')),
    'bobby 휴대폰도 PC 가 고친 것을 받음',
  );
  await pcB.sendText(A, marked(target.id, B, '댓글이에요', 'comment'));
  await until('댓글 미리보기', () => lastOf(pcA, B).last === '댓글: 댓글이에요');
  check(unreadOf(pcA, B) === beforeEdit.unread + 1, '댓글은 새 글(안 읽음 +1)');

  const reactionsOn = (e: PcEngine, room: string, id: string) =>
    e.messages(room).find((m) => m.id === id)?.reactions ?? {};
  pcA.react(B, target.id, 'heart');
  await until('bobby PC ← 반응', () => reactionsOn(pcB, A, target.id)[A] === 'heart');
  await alice.waitFor((m) => m.body.signal === true && m.body.id === target.id, 'alice 휴대폰 ← PC 에서 단 반응');
  check(true, 'PC 에서 단 반응이 상대 PC · 내 휴대폰에');
  await signal(bobby.token, 'reaction', target.id, { peer_user_id: A }, { emoji: 'eyes' });
  await until('alice PC ← bobby 휴대폰 반응', () => reactionsOn(pcA, B, target.id)[B] === 'eyes');
  pcA.react(B, target.id, 'heart');
  await until('다시 누르면 취소', () => reactionsOn(pcB, A, target.id)[A] === undefined);
  check(reactionsOn(pcA, B, target.id)[B] === 'eyes', '내 것만 취소되고 상대 반응은 그대로');

  // 남의 글은 '모두에게 삭제' 가 안 먹는다(작성자만)
  await signal(alice.token, 'delete', target.id, { peer_user_id: B });
  await pcA.sendText(B, '지울 글');
  await until('지울 글 도착', () => texts(pcB, A).includes('지울 글'));
  check(texts(pcB, A).includes('고칠 글'), '남의 글 삭제 신호는 무시');
  const doomed = pcA.messages(B).find((m) => m.text === '지울 글')!;
  await pcA.sendText(B, marked(doomed.id, A, '지울 글 고침', 'edit'));
  await until('고친 줄 도착', () => lastOf(pcB, A).last === '지울 글 고침');
  pcA.deleteMessage(B, doomed.id, A, true);
  const left = (e: PcEngine, room: string) =>
    e.messages(room).filter((m) => m.text?.includes('지울 글')).length;
  check(left(pcA, B) === 0, '모두에게 삭제 — 내 PC 에서 글 · 수정본이 사라짐');
  await until('bobby PC 에서도', () => left(pcB, A) === 0);
  check(lastOf(pcB, A).last !== '지울 글 고침', '상대 PC 목록 미리보기도 되돌아감');
  await alice.waitFor((m) => m.body.type === 'delete' && m.body.id === doomed.id, 'alice 휴대폰 ← 삭제');

  // 보낼 목록에 있는 글(새 세션으로 봉인까지 끝남)을 지워도 다음 글을 상대가 연다
  const inner = pcA as unknown as {
    crypto: { sessionStore: { deleteSession(key: string): Promise<void> } };
    postEnvelopes: (sealed: unknown) => Promise<unknown>;
    state: { outbox: { sealed?: { fresh: string[] } }[] };
  };
  for (const deviceId of ['phone', bobbyPcId])
    await inner.crypto.sessionStore.deleteSession(devicePrincipal({ userId: B, deviceId }));
  inner.postEnvelopes = () => Promise.reject(new Error('offline'));
  await pcA.sendText(B, '안 나간 글');
  await until('봉인', () => (inner.state.outbox[0]?.sealed?.fresh.length ?? 0) > 0);
  const queued = pcA.messages(B).find((m) => m.text === '안 나간 글')!;
  pcA.deleteMessage(B, queued.id, A, false);
  delete (inner as Partial<typeof inner>).postEnvelopes;
  await pcA.sendText(B, '지운 다음 글');
  await until('지운 다음 글', () => texts(pcB, A).includes('지운 다음 글'));
  check(!texts(pcB, A).includes('안 나간 글'), '보내기 전에 지운 글은 안 나가고 다음 글은 열린다');

  // 글보다 먼저 온 반응 · 자리만 먼저 온 글
  const early = hexId();
  await signal(bobby.token, 'reaction', early, { peer_user_id: A }, { emoji: 'heart' });
  const toPcA = [{ addr: { userId: A, deviceId: alicePcId }, route: 'direct' as const }];
  const earlyBody = { v: 1, id: early, to: A, ts: Date.now() };
  await new Promise((r) => setTimeout(r, 500));
  await bobby.send(toPcA, { ...earlyBody, type: 'unsupported' }, hexId());
  await until('자리만', () => pcA.messages(B).some((m) => m.id === early));
  check(reactionsOn(pcA, B, early)[B] === 'heart', '글보다 먼저 온 반응도 붙는다');
  await bobby.send(toPcA, { ...earlyBody, type: 'text', text: '늦게 온 원문' }, hexId());
  await until('원문으로 채움', () => texts(pcA, B).includes('늦게 온 원문'));
  check(true, '자리만 온 글은 원문이 오면 채운다');

  // 단톡 — 안 읽은 사람 수(멤버 alice · bobby · 옛 앱 C)
  const numberOf = (e: PcEngine, id: string) =>
    e.groupUnread(G).get(e.messages(G).map((m) => `${m.from}/${m.id}`).find((k) => k.endsWith(id))!) ?? 0;
  check(numberOf(pcA, gOld) === 0, '읽음을 모르던 때의 옛 글에는 숫자 없음');
  check(numberOf(pcA, mineRow.id) === 2, '내 단톡 글 — 아직 2명');
  await signal(bobby.token, 'read_cursor', G, { room_id: G }, { up_to_ts: mineRow.ts });
  await until('bobby 가 읽음 → 1', () => numberOf(pcA, mineRow.id) === 1);
  await signal(cToken, 'read_cursor', G, { room_id: G }, { up_to_ts: mineRow.ts });
  await until('모두 읽음 → 0', () => numberOf(pcA, mineRow.id) === 0);
  check(true, '휴대폰이 단톡을 읽으면 PC 숫자가 2 → 1 → 0');
  check(numberOf(pcB, g1) === 0, 'bobby PC — 내가 쓴 글도 alice 가 답해서 읽은 것으로');
  await bobby.send(aliceAll, { v: 1, type: 'group_text', id: forged, group: G, from: B, ts: Date.now(), text: '또 단톡' }, hexId());
  await until('또 단톡', () => texts(pcA, G).includes('또 단톡'));
  check(lastOf(pcA, G).unread > 0, '단톡 안 읽음 있음');
  await signal(alice.token, 'read_cursor', G, { room_id: G }, { up_to_ts: Date.now() });
  await until('내 휴대폰에서 읽음 → PC 안 읽음 0', () => lastOf(pcA, G).unread === 0);
  check(true, '내 휴대폰에서 단톡을 읽으면 PC 안 읽음도 0');
  pcB.react(G, mineRow.id, 'check');
  await until('단톡 반응', () => reactionsOn(pcA, G, mineRow.id)[B] === 'check');
  check(true, '단톡 반응도 멤버 PC 에');

  const recipe = { skin: 2, hair: 'afro', hairC: 1, eye: 'soft', iris: 0, outfit: 'track-suit', cloth: 3, tile: 0, blush: 1 };
  const putRecipe = await api('/me/pixel-recipe', { method: 'PUT', token: bobby.token, body: { recipe } });
  check(putRecipe.status === 200, `bobby 가 아바타를 꾸밈 (${putRecipe.status})`);
  const looks = await pcA.recipes([A, B]);
  check(
    (looks[B] as typeof recipe | undefined)?.hair === 'afro' && !(A in looks),
    'PC 가 꾸민 조합을 받음(안 꾸민 사람은 빠짐)',
  );

  console.log('3-7) 방 메뉴 · 단톡 만들기 · 내 프로필 · 차단');
  const command = async (op: string, room: string) => {
    const is = (m: (typeof alice.inbox)[number]) =>
      m.body.type === 'room_command' && m.body.op === op && m.body.room === room;
    await alice.waitFor(is, `alice 휴대폰 ← ${op} 부탁`);
    return alice.inbox.find(is)!.body as { id: string; title: string; key: string; members: { id: string }[] };
  };
  const answer = (room: string, cmd: { id: string }, result: object) =>
    alice.send(
      toAlicePc,
      { v: 1, type: 'room_result', id: cmd.id, ts: Date.now(), room, ...result },
      hexId(),
    );
  const roomOf = (room: string) => pcA.snapshot().rooms.find((r) => r.peer === room);

  const NG = pcA.createGroup(' 새 단톡 ', [B])!;
  check(
    roomOf(NG)?.pending === 'create' && roomOf(NG)?.group?.canPost === false,
    '만드는 중인 방이 목록에',
  );
  await pcA.groups();
  check(roomOf(NG)?.pending === 'create', '서버에 아직 없어도 목록에서 안 사라짐');
  const create = await command('create', NG);
  check(
    create.title === '새 단톡' && deriveGroupId(fromBase64(create.key), 'g') === NG,
    '휴대폰이 받은 방 열쇠에서 같은 방 id 가 나온다',
  );
  await api('/conversations/group', {
    token: alice.token,
    body: { id: NG, title: create.title, member_usernames: create.members.map((m) => m.id) },
  });
  await answer(NG, create, { ok: true });
  await until(
    '단톡 생김',
    () => roomOf(NG)?.pending === null && roomOf(NG)?.group?.canPost === true,
  );
  check(roomOf(NG)?.group?.members.length === 2, '만든 단톡 = 2명, 글 쓸 수 있음');
  pcA.inviteToGroup(NG, [C]);
  await answer(NG, await command('invite', NG), { ok: false, failed: [C] });
  await until('초대 실패 안내', () => pcA.snapshot().notice?.includes('초대하지 못했어요') === true);
  check(roomOf(NG)?.pending === null, '초대를 못 하면 안내하고 기다림을 푼다');
  pcA.dismissNotice();
  // 초대 답이 오기 전에 나가기 — 초대 답을 나가기 답으로 보지 않는다
  pcA.inviteToGroup(NG, [C]);
  pcA.leaveRoom(NG);
  check(roomOf(NG)?.pending === 'leave', '나가는 중 표시');
  const leave = await command('leave', NG);
  const invites = alice.inbox.filter((m) => m.body.op === 'invite' && m.body.room === NG);
  await answer(NG, invites.at(-1)!.body as { id: string }, { ok: true });
  await pcB.sendText(A, '초대 답 다음 글');
  await until('초대 답 다음 글', () => texts(pcA, B).includes('초대 답 다음 글'));
  check(roomOf(NG)?.pending === 'leave', '초대 답이 와도 나가기는 계속 기다린다');
  await api(`/conversations/${NG}/members/${A}`, { method: 'DELETE', token: alice.token });
  await answer(NG, leave, { ok: true });
  await until('나간 단톡', () => roomOf(NG) === undefined);
  check(pcA.messages(NG).length === 0, '나가면 목록 · 대화가 사라짐');

  // 알림 끄기 — 안 읽음은 세고 알림만 안 띄운다
  pcA.setMuted(B, true);
  const before = { pings, unread: unreadOf(pcA, B) };
  await pcB.sendText(A, '조용히');
  await until('알림 끈 방의 글', () => unreadOf(pcA, B) === before.unread + 1);
  check(pings === before.pings && roomOf(B)?.muted === true, '알림 끈 방 — 안 읽음만 늘고 알림 없음');
  pcA.setMuted(B, false);
  const oldest = pcA.snapshot().rooms.at(-1)!.peer;
  pcA.setPinned(oldest, true);
  check(pcA.snapshot().rooms[0]?.peer === oldest, '고정한 방이 맨 위');
  pcA.setPinned(oldest, false);
  check(pcA.snapshot().rooms.at(-1)?.peer === oldest, '고정을 풀면 제자리로');

  // '모듈 없으면 가리기' 를 켠 방 — PC 에서는 글 · 사진을 못 보낸다. 끄면 다시 된다
  const hide = (ts: number, rooms: Record<string, boolean>, all = false) =>
    alice.send(
      toAlicePc,
      { v: 1, type: 'settings', id: hexId(), ts, hide: { all, rooms }, module: '0a1b2c3d' },
      hexId(),
    );
  const now = Date.now();
  await hide(now, { [B]: true });
  await until('가리기 설정', () => pcA.snapshot().hide.rooms[B] === true);
  const count = pcA.messages(B).length;
  await pcA.sendText(B, '가려져야 하는 글');
  await pcA.sendMedia(B, { bytes: new Uint8Array([1]), mime: 'image/png', name: 'x.png' });
  check(pcA.messages(B).length === count, '가리기를 켠 방에는 PC 에서 글 · 사진이 안 나간다');
  await hide(now - 1, {});
  await hide(now + 1, { [B]: false }, true);
  await until('전체 켜기', () => pcA.snapshot().hide.all);
  await pcA.sendText(G, '전체 켜짐');
  check(!texts(pcA, G).includes('전체 켜짐'), '전체를 켜면 따로 정하지 않은 방도 막힌다');
  await pcA.sendText(B, '이 방은 꺼 둠');
  check(texts(pcA, B).includes('이 방은 꺼 둠'), '방에서 끈 곳은 쓸 수 있다');
  await hide(now + 2, {});
  await until('전체 끄기', () => !pcA.snapshot().hide.all);

  // 이 PC 에서 대화 지우기 — 늦게 온 사본이 되살리지 않고, 새 글은 온다
  const kept = pcA.messages(G).find((m) => m.id === mineRow.id)!;
  const copy = { v: 1, type: 'group_text', id: kept.id, group: G, from: A, ts: kept.ts, text: kept.text };
  pcA.clearRoom(G);
  check(pcA.messages(G).length === 0 && roomOf(G)?.last === '' && unreadOf(pcA, G) === 0, '단톡 대화를 지움');
  await alice.send(toAlicePc, copy, hexId());
  await bobby.send(aliceAll, { ...copy, id: hexId(), from: B, ts: Date.now(), text: '지운 뒤 새 글' }, hexId());
  await until('지운 뒤 새 글', () => texts(pcA, G).includes('지운 뒤 새 글'));
  check(pcA.messages(G).length === 1, '늦게 온 사본은 되살아나지 않는다');
  // 보내는 중에 지우기 — 그 글은 남아서 나간다
  const sending = pcA.sendText(G, '지우기 직전 글');
  pcA.clearRoom(G);
  await sending;
  await until(
    '지우기 직전 글',
    () => pcA.messages(G).map((m) => `${m.text}/${m.status}`).join() === '지우기 직전 글/sent',
  );
  check(true, '지울 때 보내는 중이던 글은 남아서 나간다');
  // 내 휴대폰에 안 갔으면 옛 앱 멤버에게 전달된다고 하지 않는다
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const res = await realFetch(url, init);
    if (!String(url).endsWith('/v2/normal/envelopes')) return res;
    const sent = JSON.parse(String(init?.body)).envelopes as {
      recipient_user_id: string;
      recipient_device_id: string;
    }[];
    const body = (await res.json()) as { results: { status: string }[] };
    sent.forEach((e, i) => {
      if (e.recipient_user_id === A && e.recipient_device_id === 'phone')
        body.results[i]!.status = 'skipped';
    });
    return new Response(JSON.stringify(body), { status: res.status });
  };
  await pcA.sendText(G, '휴대폰이 못 받은 글');
  await until('안내', () => pcA.messages(G).at(-1)?.note !== undefined);
  globalThis.fetch = realFetch;
  check(
    pcA.messages(G).at(-1)!.note === '옛 앱을 쓰는 1명에게는 보내지 못했어요',
    '휴대폰이 못 받으면 전달된다고 하지 않는다',
  );

  // 초대 · 내보내기 — PC 를 다시 연결하지 않아도 멤버 · 안 읽은 사람 수 · 알림이 맞는다
  const membersOf = (e: PcEngine) =>
    e.snapshot().rooms.find((r) => r.peer === G)?.group?.members.length;
  const memberApi = (who: string, method: 'POST' | 'DELETE') =>
    api(`/conversations/${G}/members${method === 'DELETE' ? `/${who}` : ''}`, {
      method,
      token: alice.token,
      ...(method === 'POST' && { body: { usernames: [who] } }),
    });
  const lastMine = pcA.messages(G).at(-1)!;
  check(numberOf(pcA, lastMine.id) === 2, '내보내기 전 — 2명이 안 읽음');
  await memberApi(C, 'DELETE');
  await until('멤버 2명', () => membersOf(pcA) === 2 && membersOf(pcB) === 2);
  check(numberOf(pcA, lastMine.id) === 1, 'C 를 내보내면 안 읽은 사람도 1명');
  await memberApi(C, 'POST');
  await until('멤버 3명', () => membersOf(pcA) === 3);
  check(numberOf(pcA, lastMine.id) === 1, '다시 들어온 사람은 들어오기 전 글에 세지 않는다');
  alerts.length = 0;
  await memberApi(B, 'DELETE');
  await until('bobby 목록에서 사라짐', () => membersOf(pcB) === undefined);
  await memberApi(B, 'POST');
  await until('bobby 목록에 다시', () => membersOf(pcB) === 3);
  const roomTitle = `PC 단톡 ${RUN}`;
  check(
    alerts.join() ===
      [`bobby|${roomTitle}|단톡방에서 내보내졌어요`, `bobby|${roomTitle}|${pcB.nameOf(A)}님이 초대했어요`].join(),
    '내보내지거나 초대받은 사람의 PC 에만 알림',
  );

  check((await pcA.setNickname('새 이름')) === true, 'PC 에서 이름 바꾸기');
  const png = await pcA.setPhoto(
    Buffer.from(
      '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==',
      'base64',
    ),
  );
  const mine = await pcA.profile();
  check(png && mine?.nickname === '새 이름' && mine.photo?.startsWith('data:image/jpeg'), 'PC 에서 사진 바꾸기');
  const shot = `/static/profiles/${A}.jpg`;
  check((await pcB.cardPhoto(shot)) === mine?.photo, '친구 카드의 사진을 연다');
  const elsewhere = ['https://example.com/static/profiles/a.jpg', '/static/profiles/../../health', '//['];
  const opened1 = await Promise.all(elsewhere.map((u) => pcB.cardPhoto(u)));
  check(opened1.every((x) => x === null), '카드에 적힌 다른 곳의 주소는 열지 않는다');
  check((await pcA.setPhoto(null)) && (await pcA.profile())?.photo === null, '사진 지우기');

  check(pcA.snapshot().blocked?.length === 0, '차단 목록을 받음');
  check((await pcA.setBlocked(C, true)) && pcA.snapshot().blocked?.[0]?.username === C, 'C 차단');
  const phoneBlocks = await api('/blocks', { token: alice.token });
  check(phoneBlocks.json.length === 1, '휴대폰에서도 같은 차단');
  check((await pcA.setBlocked(C, false)) && pcA.snapshot().blocked?.length === 0, '차단 해제');

  console.log('3-8) 파일 · 방 이름 · 설명 · 작성 중');
  const doc = randomBytes(3_000);
  await pcA.sendMedia(B, { bytes: doc, mime: 'application/octet-stream', name: '계약서.hwp' });
  const docAt = () => pcB.messages(A).find((m) => mediaOf(m.text)?.name === '계약서.hwp');
  await until('bobby PC 가 파일을 받음', () => docAt() !== undefined);
  const docView = mediaOf(docAt()!.text)!;
  check(docView.kind === 'file' && docView.size === doc.length && !docView.locked, '파일 이름 · 크기가 보인다');
  await pcB.saveMedia(A, docAt()!.id, saveDir, join(saveDir, '계약서.hwp'));
  check(readFileSync(join(saveDir, '계약서.hwp')).equals(doc), '파일 저장 = 보낸 것과 같은 바이트');
  check(
    mediaOf(encodeMediaBodyText({ ...outBody, contentType: 'application/vnd.binu.drm' }, { filename: 'a.pdf.binu' }))
      ?.locked === true,
    '보호 파일은 PC 에서 열지 않는다',
  );

  const infoOf = (e: PcEngine) => e.snapshot().rooms.find((r) => r.peer === G)!;
  check(infoOf(pcA).group!.canManage && !infoOf(pcB).group!.canManage, '방장만 방 정보를 바꿀 수 있다');
  check(!(await pcB.updateGroupInfo(G, '몰래', '')), '멤버가 바꾸려 하면 서버가 막는다');
  check(await pcA.updateGroupInfo(G, '새 방 이름', '새 설명'), '방장이 PC 에서 바꿈');
  await until(
    'bobby PC 에도 새 이름 · 설명',
    () => infoOf(pcB).name === '새 방 이름' && infoOf(pcB).group!.description === '새 설명',
  );
  check(await pcA.updateGroupInfo(G, roomTitle, ''), '설명은 비울 수 있다');
  await until('설명 비움', () => infoOf(pcB).group!.description === '');
  // 이름은 null 이면 보내지 않는다 — 이름 없는 방에서 설명만 바꿀 때 멤버 이름으로 지은 표시 이름이 굳지 않게.
  check(infoOf(pcA).group!.title === roomTitle, '방 정보 창은 붙인 이름을 받는다(표시 이름 아님)');
  check(await pcA.updateGroupInfo(G, null, '설명만'), '이름 없이 설명만 바꿈');
  await until(
    '이름은 그대로 · 설명만 바뀜',
    () => infoOf(pcB).name === roomTitle && infoOf(pcB).group!.description === '설명만',
  );
  check(await pcA.updateGroupInfo(G, roomTitle, ''), '설명 다시 비움');
  await until('설명 다시 비움', () => infoOf(pcB).group!.description === '');

  // 방금 글을 보낸 사람의 start 는 잠깐 버린다(늦게 닿은 것일 수 있다) — 그만큼 기다린다.
  await new Promise((r) => setTimeout(r, 1_600));
  await api('/typing', { token: bobby.token, body: { peer_user_ids: [A], masticon: 'red' } });
  await until('bobby 휴대폰이 쓰는 중', () => pcA.typers(B)[0]?.masticon === 'red');
  await pcB.sendText(A, '다 썼다');
  await until('글이 오면 내린다', () => pcA.typers(B).length === 0);
  await pcA.sendTyping(G, true);
  await until('PC 가 쓰는 중 → 단톡 멤버 PC', () => pcB.typers(G)[0]?.name === pcB.nameOf(A));
  await pcA.sendTyping(G, false);
  await until('멈춤', () => pcB.typers(G).length === 0);
  check(true, '작성 중이 뜨고 글 · 멈춤에 내린다');

  console.log('3-9) 콕 찌르기');
  await until('콕을 쓸 수 있는 서버', () => pcA.snapshot().pokes !== null && pcB.snapshot().pokes !== null);
  const pokeAlerts: PcAlert[] = [];
  pcB.on('alert', (a: PcAlert) => pokeAlerts.push(a));
  check((await pcA.pokes.poke(B)) === 'sent', 'alice PC 가 bobby 를 찌름');
  check(pcA.snapshot().pokes!.sent.includes(B), '찔렀어요 표시');
  await alice.waitFor(
    (m) => m.body.type === 'poke_key' && m.body.of === B && m.body.publicKey !== undefined,
    'alice 휴대폰 ← 찌를 때 만든 키쌍',
  );
  await until('bobby PC 에 받은 콕', () => pcB.snapshot().pokes!.incoming.some((p) => p.from === A));
  check(pokeAlerts.at(-1)?.body === `${pcB.nameOf(A)}님이 콕 찔렀어요`, '콕 알림');
  const pokeRoom = (await pcB.pokes.react(pcB.snapshot().pokes!.incoming[0]!.id, '무슨 일이야?'))!;
  check(pokeRoom.startsWith('pk_'), '반응하면 콕 채팅이 열린다');
  const pokeTexts = (e: PcEngine) => e.snapshot().pokes!.rooms[0]?.messages.map((m) => m.text ?? m.kind);
  await until('alice PC 에서 열리고 글이 읽힌다', () => pokeTexts(pcA)?.join() === '무슨 일이야?');
  check(pcA.snapshot().pokes!.sent.length === 0, '방이 열리면 찔렀어요 표시를 내린다');
  await bobby.waitFor((m) => m.body.type === 'poke_key' && m.body.of === pokeRoom, 'bobby 휴대폰 ← 방 열쇠');
  check(await pcA.pokes.send(pokeRoom, '그냥 ㅋㅋ'), 'alice PC 가 글을 보냄');
  check(await pcB.pokes.send(pokeRoom, null), 'bobby PC 가 다시 콕');
  const both = '무슨 일이야?,그냥 ㅋㅋ,poke';
  await until('두 PC 가 같은 글', () => pokeTexts(pcA)?.join() === both && pokeTexts(pcB)?.join() === both);
  check((await pcA.pokes.poke(B)) === pokeRoom, '방이 열려 있으면 그 방으로');
  check(await pcB.pokes.leave(pokeRoom), '나가기');
  await until('두 사람 모두에게서 사라짐', () => pcA.snapshot().pokes!.rooms.length === 0);
  check(pcB.snapshot().pokes!.rooms.length === 0, '나간 쪽에도 없다');
  // 휴대폰에서 찌른 콕 — 열쇠가 방보다 늦게 와도 열린다
  const phonePair = generatePokeKeyPair();
  await api('/pokes', { token: alice.token, body: { to_user_id: B, public_key: phonePair.publicKey } });
  await until('bobby PC 에 휴대폰의 콕', () => pcB.snapshot().pokes!.incoming.length === 1);
  await pcB.pokes.react(pcB.snapshot().pokes!.incoming[0]!.id, '왜 불러');
  await until('열쇠 전에는 열 수 없는 메시지', () => pokeTexts(pcA)?.join() === 'text');
  await alice.send(
    toAlicePc,
    { v: 1, type: 'poke_key', id: hexId(), ts: Date.now(), of: B, key: phonePair.privateKey, publicKey: phonePair.publicKey },
    hexId(),
  );
  await until('열쇠가 오면 열린다', () => pokeTexts(pcA)?.join() === '왜 불러');
  check(true, '휴대폰에서 찌른 방도 PC 에서 읽힌다');

  console.log('3-10) 사라지는 메시지');
  // 새 휴대폰은 앱을 켤 때마다 설정과 일정을 같이 보낸다(일정이 없어도 빈 목록)
  const plansFromPhone = (events: object[]) =>
    alice.send(
      toAlicePc,
      { v: 1, type: 'settings', id: hexId(), ts: Date.now(), hide: { all: false, rooms: {} }, module: null, events } as never,
      hexId(),
    );
  const isBoom = (ttl: unknown, text: string) =>
    JSON.stringify(ttl) === JSON.stringify({ sec: 1, text });
  const boomIn = (e: PcEngine, room: string, text: string) =>
    e.messages(room).find((m) => m.text === text && m.ttl === 1);
  await pcA.sendText(B, '펑', 1);
  await until('bobby PC 에 초와 함께', () => boomIn(pcB, A, '펑') !== undefined);
  // 상대 휴대폰은 휴대폰끼리 쓰는 껍질로, 내 휴대폰은 ttl 칸으로(옛 휴대폰이 안 사라지는 글로 남기지 않게)
  await bobby.waitFor(
    (m) => m.body.type === 'text' && m.body.text === encodeTtlBodyText(1, '펑'),
    'bobby 휴대폰 ← 타이머 껍질',
  );
  await alice.waitFor(
    (m) => m.body.type === 'unsupported' && isBoom(m.body.ttl, '펑'),
    'alice 휴대폰 ← ttl 칸',
  );
  await until('보낸 쪽은 1초 뒤 사라짐', () => !texts(pcA, B).includes('펑'), 4);
  check(boomIn(pcB, A, '펑') !== undefined, '받은 쪽은 읽기 전에는 남아 있다');
  pcB.markRead(A);
  check(boomIn(pcB, A, '펑') !== undefined, '읽자마자 지우지는 않는다');
  await until('읽고 1초 뒤 사라짐', () => !texts(pcB, A).includes('펑'), 4);
  check(pcB.snapshot().rooms.find((r) => r.peer === A)!.last !== '펑', '대화 목록에도 남지 않는다');

  await pcA.sendText(G, '단톡 펑', 1);
  await until('단톡 PC 멤버', () => boomIn(pcB, G, '단톡 펑') !== undefined);
  await bobby.waitFor(
    (m) => m.body.type === 'group_text' && m.body.text === encodeTtlBodyText(1, '단톡 펑'),
    'bobby 휴대폰 ← 단톡 타이머 껍질',
  );
  await alice.waitFor(
    (m) => m.body.type === 'group_text' && m.body.text === null && isBoom(m.body.ttl, '단톡 펑'),
    'alice 휴대폰 ← 단톡 ttl 칸',
  );
  pcB.markRead(G);
  await until('단톡도 사라짐', () => !texts(pcB, G).includes('단톡 펑') && !texts(pcA, G).includes('단톡 펑'), 4);

  // 옛 앱 상대 — 내 휴대폰이 대신 보낸다. 휴대폰도 옛 버전이면 부탁하지 않는다(안 사라지는 글로 남는다)
  const rowOf = (text: string) => pcA.messages(C).find((m) => m.text === text);
  await pcA.sendText(C, '옛 휴대폰 펑', 1);
  await until('보내지 못함', () => rowOf('옛 휴대폰 펑')?.status === 'failed');
  check(rowOf('옛 휴대폰 펑')!.note === '휴대폰 앱을 최신 버전으로 열면 보낼 수 있어요', '옛 휴대폰에는 맡기지 않는다');
  check(!alice.inbox.some((m) => JSON.stringify(m.body).includes('옛 휴대폰 펑')), '휴대폰에 아무것도 안 갔다');
  await pcA.sendText(G, '단톡 오래 펑', 60);
  await until('단톡 안내', () => pcA.messages(G).at(-1)!.note === '옛 앱을 쓰는 1명에게는 보내지 못했어요');
  await plansFromPhone([]);
  await new Promise((r) => setTimeout(r, 500)); // 새 휴대폰인 줄 안다
  await pcA.sendText(C, '맡긴 펑', 1);
  await alice.waitFor(
    (m) => m.body.type === 'send_command' && m.body.text === encodeTtlBodyText(1, '맡긴 펑'),
    'alice 휴대폰 ← 사라지는 글 부탁',
  );
  await until('휴대폰 기다림', () => rowOf('맡긴 펑')?.status === 'relay');
  await new Promise((r) => setTimeout(r, 1_500));
  check(rowOf('맡긴 펑') !== undefined, '보내기 전에는 세지 않는다');
  // 휴대폰이 보낸 뒤 제 것을 이미 지웠다 → 글 없는 사본
  const gone = (id: string) =>
    alice.send(
      toAlicePc,
      { v: 1, type: 'unsupported', id, to: C, ts: Date.now(), ttl: { sec: 1, text: '' } },
      hexId(),
    );
  await gone(rowOf('맡긴 펑')!.id);
  await until('글 없는 사본 = 보냄', () => rowOf('맡긴 펑')?.status === 'sent');
  await until('그리고 사라짐', () => rowOf('맡긴 펑') === undefined, 4);
  const size = pcA.messages(C).length;
  await gone(hexId());
  await pcB.sendText(A, '빈 사본 다음 글');
  await until('빈 사본 다음 글', () => texts(pcA, B).includes('빈 사본 다음 글'));
  check(pcA.messages(C).length === size, 'PC 에 없던 글의 빈 사본은 말풍선을 만들지 않는다');

  console.log('3-10b) 대화 찾기');
  const hitsOf = (q: string) => pcA.find(q).map((f) => [f.room, f.text]);
  const only = (q: string, room: string, text: string | null) =>
    JSON.stringify(hitsOf(q)) === JSON.stringify([[room, text]]);
  await pcA.sendText(B, '찾기 Apple 하나');
  await pcA.sendText(B, '찾기 Apple 둘');
  const second = pcA.messages(B).at(-1)!;
  check(only('  찾기 aPPle ', B, '찾기 Apple 둘'), '대소문자 없이, 방마다 가장 최근 글 하나');
  await pcA.sendText(B, marked(second.id, A, '찾기 바나나', 'edit'));
  check(only('찾기 바나나', B, '찾기 바나나'), '고친 글은 새 글로 찾는다');
  check(only('찾기 apple', B, '찾기 Apple 하나'), '고치기 전 글로는 찾지 않는다');
  await pcA.sendText(B, marked(second.id, A, '찾기댓글', 'comment'));
  await pcA.sendText(B, encodeReplyBodyText({ messageId: second.id, senderId: A, snippet: '찾기인용' }, '찾기답장'));
  await pcA.sendText(B, buildStickerBody({ pack: 'masticon', id: 'blue', tint: MASTICON_IDS[0] }, '찾기스티커'));
  check(only('찾기답장', B, '찾기답장'), '답장은 쓴 글로 찾는다');
  const wrong = ['찾기댓글', '찾기인용', '찾기스티커', '"quote"', '"iv"', '"kind"', '없는 말', ' '].filter(
    (q) => hitsOf(q).length > 0,
  );
  check(wrong.length === 0, `댓글 · 인용 · 이모티콘 · 사진 열쇠 글자 · 빈 검색어로는 찾지 않는다 ${wrong.join()}`);
  pcA.deleteMessage(B, second.id, A, false);
  check(hitsOf('찾기 바나나').length === 0, '지운 글은 찾지 않는다');
  const lastOfB = () => pcA.snapshot().rooms.find((r) => r.peer === B)?.last;
  await pcA.sendText(B, buildContactCardBody('찾기엄마', '010-0000-0000'));
  check(lastOfB() === '연락처', '연락처 카드 — 목록에는 "연락처"');
  check(only('찾기엄마', B, '찾기엄마 010-0000-0000'), '연락처 카드는 보이는 이름 · 번호로 찾는다');
  await pcA.sendText(B, buildFriendCardBody({ username: C, nickname: '찾기친구', imageUrl: '/x.jpg' }));
  check(lastOfB() === '프로필', '친구 카드 — 목록에는 "프로필"');
  check(only('찾기친구', B, `찾기친구 @${C}`), '친구 카드도 보이는 이름으로 찾는다');
  check(hitsOf('BINU_').length + hitsOf('imageUrl').length === 0, '카드의 태그 글자로는 찾지 않는다');
  // 휴대폰이 보내는 카드 — text 는 비우고 card 칸에 싣는다(1:1 · 넘긴 1:1 · 단톡)
  const cardIds = [hexId(), hexId(), hexId()];
  const fromPhone = (name: string) => ({ ts: Date.now(), card: buildContactCardBody(name, '02-000') });
  await bobby.send(toPcA, { v: 1, type: 'unsupported', id: cardIds[0]!, to: A, ...fromPhone('카드하나') }, hexId());
  await alice.send(toAlicePc, { v: 1, type: 'forward', id: cardIds[1]!, from: B, text: null, ...fromPhone('카드둘') }, hexId());
  await bobby.send(aliceAll, { v: 1, type: 'group_text', id: cardIds[2]!, group: G, from: B, text: null, ...fromPhone('카드셋') }, hexId());
  await until('휴대폰이 보낸 카드', () => cardIds.every((id) => [B, G].some((r) => pcA.messages(r).some((m) => m.id === id))));
  check(only('카드하나', B, '카드하나 02-000'), '휴대폰 1:1 카드를 연다');
  check(only('카드둘', B, '카드둘 02-000') && lastOfB() === '연락처', '내 휴대폰이 넘긴 카드를 연다');
  check(only('카드셋', G, '카드셋 02-000'), '휴대폰 단톡 카드를 연다');
  await pcA.sendText(G, `${pcA.nameOf(B)} 이야기`);
  const byName = pcA.find(pcA.nameOf(B));
  check(
    byName[0]?.room === B && byName[0].text === null && byName.some((f) => f.room === G && f.text !== null),
    '방 이름이 맞은 방이 글이 맞은 방보다 먼저',
  );

  console.log('3-11) 라임이 — 일정 잡아주기');
  const card = () => pcA.snapshot().lime.cards[B];
  const myPlans = () => pcA.snapshot().lime.events;
  const hearPlan = async (text: string) => {
    await pcB.sendText(A, text);
    await until(`alice PC ← ${text}`, () => texts(pcA, B).includes(text));
    pcA.markRead(B); // 화면에서 봤다
  };
  const tomorrowAt = (hour: number) => {
    const d = new Date(Date.now() + 86_400_000);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate(), hour).getTime();
  };
  await hearPlan('내일 오전 11시에 볼까?');
  await pcA.sendText(B, '좋아 그때 봐');
  pcA.markRead(B);
  await new Promise((r) => setTimeout(r, 600));
  check(card() === undefined, '켜지 않은 방은 읽지 않는다');
  pcA.lime.turn(B, true);
  await until('켜면 방금 잡은 약속을 묻는다', () => card()?.s.startAt === tomorrowAt(11));
  pcA.lime.answer(B, card()!.s.id, null);
  check(card() === undefined && myPlans().length === 0, '취소하면 넣지 않는다');
  await hearPlan('내일 저녁 7시에 강남역에서 볼까?');
  await pcA.sendText(B, '좋아');
  pcA.markRead(B);
  await until('새 약속', () => card()?.s.startAt === tomorrowAt(19));
  check(card()!.place === '강남역' && card()!.title.includes(pcA.nameOf(B)), '장소 · 제목');
  pcA.lime.answer(B, card()!.s.id, { title: card()!.title, startAt: tomorrowAt(19), place: card()!.place });
  const planned = { startAt: tomorrowAt(19), endAt: tomorrowAt(20), room: B, place: '강남역' };
  await alice.waitFor((m) => {
    const e = (m.body.type === 'schedule' && m.body.was === undefined ? m.body.event : undefined) as
      | typeof planned
      | undefined;
    return e?.startAt === planned.startAt && e.room === B && e.place === '강남역';
  }, 'alice 휴대폰 ← 일정 넣기(시각 · 방 · 장소)');
  check(myPlans().length === 1, '내 일정에 한 건');
  const dentist = { title: '치과', startAt: tomorrowAt(15), endAt: tomorrowAt(16) };
  await plansFromPhone([{ ...planned, title: '약속' }, dentist]);
  await until('휴대폰 일정이 같이 보인다', () => myPlans().map((e) => e.title)[0] === '치과' && myPlans().length === 2);
  await hearPlan('내일 3시로 바꾸자');
  await pcA.sendText(B, '좋아');
  pcA.markRead(B);
  await until('바뀐 약속', () => card()?.s.kind === 'reschedule' && card()!.s.startAt === tomorrowAt(15));
  check(card()!.s.conflicts?.[0]?.title === '치과', '겹치는 휴대폰 일정을 안다');
  pcA.lime.answer(B, card()!.s.id, { title: '저녁', startAt: tomorrowAt(17), place: '강남역' });
  await alice.waitFor(
    (m) => m.body.type === 'schedule' && m.body.was === tomorrowAt(19) && (m.body.event as typeof planned)?.startAt === tomorrowAt(17),
    'alice 휴대폰 ← 일정 옮기기',
  );
  check(myPlans().length === 2 && myPlans()[1]!.title === '저녁', '새로 생기지 않고 옮겨진다');
  pcA.lime.remove(myPlans()[0]!.id);
  await alice.waitFor(
    (m) => m.body.type === 'schedule' && m.body.was === dentist.startAt && m.body.event === undefined,
    'alice 휴대폰 ← 일정 지우기',
  );
  await plansFromPhone([{ ...planned, title: '저녁', startAt: tomorrowAt(17), endAt: tomorrowAt(18) }]);
  await until('휴대폰 목록과 같다', () => myPlans().map((e) => e.title).join() === '저녁');
  // 휴대폰에서 시각을 옮기고 같은 시각에 다른 일정을 넣었다 — PC 는 같은 약속인 줄 알고, 지울 때 둘을 가린다
  const dinner = { ...planned, title: '저녁', startAt: tomorrowAt(18), endAt: tomorrowAt(19) };
  await plansFromPhone([dinner, { title: '회의', room: B, startAt: tomorrowAt(18), endAt: tomorrowAt(19) }]);
  await until('같은 시각 일정 둘', () => myPlans().length === 2);
  check(new Set(myPlans().map((e) => e.id)).size === 2, '같은 시각이어도 따로따로');
  // 서버가 잠깐 기기 목록을 못 준다 — 일정 지우기는 남아 있고, 내 글은 먼저 간다
  const inside = pcA as unknown as {
    directory: { devicesOf: (u: string) => Promise<unknown> };
    state: { outbox: { kind?: string; nextAt: number }[] };
    flush: () => Promise<void>;
    retryTimer: NodeJS.Timeout | null;
  };
  const realDevices = inside.directory.devicesOf;
  inside.directory.devicesOf = async function (u) {
    return u === A ? null : realDevices.call(this, u);
  };
  pcA.lime.remove(myPlans().find((e) => e.title === '회의')!.id);
  await pcA.sendText(B, '막혀도 가는 글');
  await until('내 글은 간다', () => texts(pcB, A).includes('막혀도 가는 글'));
  check(inside.state.outbox.map((x) => x.kind).join() === 'schedule', '일정 지우기는 버리지 않는다');
  clearTimeout(inside.retryTimer!);
  inside.retryTimer = null;
  inside.directory.devicesOf = () => Promise.reject(new TypeError('fetch failed'));
  await pcA.sendText(B, '끊긴 사이 글');
  check(inside.retryTimer !== null, '뒤의 글이 인터넷 오류로 막혀도 다시 할 타이머가 남는다');
  inside.directory.devicesOf = realDevices;
  inside.state.outbox[0]!.nextAt = 0;
  await inside.flush();
  await alice.waitFor(
    (m) => m.body.type === 'schedule' && m.body.was === tomorrowAt(18) && m.body.title === '회의',
    'alice 휴대폰 ← 제목까지 알려 준 일정 지우기',
  );
  await hearPlan('내일 저녁 8시로 바꾸자');
  await pcA.sendText(B, '좋아');
  pcA.markRead(B);
  await until('휴대폰에서 옮긴 약속도 이어진다', () => card()?.s.startAt === tomorrowAt(20));
  check(card()!.s.kind === 'reschedule', '새로 넣지 않고 옮긴다');
  pcA.lime.answer(B, card()!.s.id, null);
  await hearPlan('모레 오후 2시에 볼까?');
  await pcA.sendText(B, '좋아');
  pcA.markRead(B);
  await until('한 번 더', () => card() !== undefined);
  pcA.deleteMessage(B, card()!.s.messageId, A, false);
  pcA.markRead(B);
  await until('근거 글을 지우면 물음도 거둔다', () => card() === undefined);

  // 휴대폰이 넘긴 사라지는 글 — 세는 도중 PC 를 껐다 켜도 지워진다
  const boomId = hexId();
  await alice.send(
    toAlicePc,
    { v: 1, type: 'forward', id: boomId, from: B, ts: Date.now(), text: null, ttl: { sec: 1, text: '휴대폰 펑' } },
    hexId(),
  );
  await until('넘겨받은 사라지는 글', () => boomIn(pcA, B, '휴대폰 펑') !== undefined);
  pcA.markRead(B);
  pcA.markRead(B);
  const seenOf = () =>
    alice.inbox.filter((m) => m.body.type === 'ttl_read' && String(m.body.ids).includes(boomId));
  await until('alice 휴대폰 ← PC 에서 봤다', () => seenOf().length > 0, 0.9);
  check(seenOf().length === 1 && seenOf()[0]!.body.room === B, '본 것은 한 번만 알린다');

  console.log('4) alice PC 를 껐다 켠다');
  pcA.stop();
  check(texts(pcA, B).includes('휴대폰 펑'), '끌 때는 아직 남아 있었다');
  // 꺼져 있는 동안 bobby 휴대폰이 모두에게 삭제 — 아직 안 온 글(늦게 올 사본)도
  const lateId = hexId();
  await signal(bobby.token, 'delete', target.id, { peer_user_id: A });
  await signal(bobby.token, 'delete', lateId, { peer_user_id: A });
  await bobby.send(
    [{ addr: { userId: A, deviceId: alicePcId }, route: 'direct' }],
    { v: 1, type: 'text', id: lateId, to: A, ts: Date.now(), text: '이미 지운 글' },
    hexId(),
  );
  // 꺼져 있는 동안 bobby 휴대폰이 alice 와의 대화를 더 읽는다
  const laterRead = Date.now();
  const bRead = await api('/signals', {
    token: bobby.token,
    body: {
      type: 'read_cursor',
      local_message_id: A,
      peer_user_id: A,
      payload: { up_to_ts: laterRead },
    },
  });
  check(bRead.status === 200, 'bobby 휴대폰 읽음');
  pcA = engineAt(aliceDir, aliceKey, 'alice PC');
  await pcA.start();
  check(texts(pcA, B).includes('답장 from bobby PC'), '껐다 켜도 대화가 남아 있다');
  await until('껐다 켜도 사라짐', () => !texts(pcA, B).includes('휴대폰 펑'), 4);
  check(pcA.snapshot().lime.rooms.join() === B && myPlans()[0]?.title === '저녁', '라임이 · 일정이 남아 있다');
  await until('다시 연결', () => pcA.snapshot().online);
  await until('꺼져 있던 동안의 읽음', () => pcA.snapshot().peerReads[B] === laterRead);
  check(true, '다시 붙으면 꺼져 있던 동안 상대가 읽은 곳을 맞춘다');
  await until('꺼져 있던 동안의 삭제', () => !texts(pcA, B).includes('고칠 글'));
  check(!texts(pcA, B).some((t) => t?.includes('고친 글')), '꺼져 있던 동안 지운 글 · 수정본이 사라짐');
  await pcA.sendText(B, '다시 켰어');
  await until('bobby PC 수신', () => texts(pcB, A).includes('다시 켰어'));
  check(true, '껐다 켠 뒤에도 같은 세션으로 주고받음');
  check(!texts(pcA, B).includes('이미 지운 글'), '삭제가 먼저 오면 늦게 온 글은 안 보인다');

  console.log('4-2) 1:1 나가기');
  pcA.leaveRoom(B);
  check(roomOf(B) === undefined && texts(pcA, B).length === 0, '1:1 은 바로 목록에서 사라짐');
  await command('leave', B);
  await pcB.sendText(A, '나간 뒤 온 글');
  await until('나간 뒤 온 글', () => texts(pcA, B).join() === '나간 뒤 온 글');
  check(roomOf(B)?.unread === 1, '새 글이 오면 그 글만 있는 방이 다시 생긴다');

  console.log('5) 휴대폰에서 연결 해제');
  pcB.stop(); // bobby PC 는 꺼져 있다
  await pcA.sendText(B, '해제 전에 쓴 글');
  await until('해제 전에 쓴 글 보냄', () =>
    pcA.messages(B).some((m) => m.text === '해제 전에 쓴 글' && m.status === 'sent'),
  );
  const revoke = await api(`/pc/links/${alicePcId}`, {
    method: 'DELETE',
    token: alice.token,
  });
  check(revoke.json.revoked === 1, 'alice 휴대폰이 PC 연결 해제');
  await until('alice PC 정리', () => pcA.snapshot().phase === 'unpaired', 15);
  check(pcA.snapshot().notice?.includes('해제') === true, `PC 안내: ${pcA.snapshot().notice}`);
  check(pcA.messages(B).length === 0, 'PC 에 남은 대화를 지움');
  pcB = engineAt(bobbyDir, bobbyKey, 'bobby PC');
  await pcB.start();
  await until('해제 전에 쓴 글 수신', () => texts(pcB, A).includes('해제 전에 쓴 글'));
  check(true, '해제한 PC 가 그 전에 보낸 글을 나중에 켠 상대 PC 가 받는다');
  await pcB.sendText(A, '해제 뒤 답장');
  await until('해제 뒤 답장 보냄', () =>
    pcB.messages(A).some((m) => m.text === '해제 뒤 답장' && m.status === 'sent'),
  );
  check(true, '해제된 PC 를 빼고 답장이 나간다');

  pcA.stop();
  pcB.stop();
  alice.disconnect();
  bobby.disconnect();
  console.log('PASS');
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
