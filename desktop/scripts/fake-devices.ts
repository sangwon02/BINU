/**
 * PC 비누 서버 시험 — 진짜 서버에 가짜 기기들을 붙여 처음부터 끝까지 확인한다(화면 없음).
 *
 *   alice 휴대폰(신형) ─QR─ alice PC
 *   bobby 휴대폰(신형)
 *
 *   1. alice PC 연결 (QR · 승인 상자 · 인증서)
 *   2. alice 휴대폰을 "끈" 상태에서 PC → bobby, bobby → alice 의 휴대폰 · PC
 *   3. PC 가 보낸 것은 alice 휴대폰에도 (own) 쌓여 있다가 휴대폰이 켜지면 받는다
 *   4. 연결 해제 → PC 토큰 401, 소켓 종료
 *
 * 실행:  BINU_PC_API_URL=http://127.0.0.1:8765 npm run smoke
 * 계정 만들기는 서버가 인증번호를 응답으로 주는 모드(BINU_EXPOSE_DEV_SMS_CODE=1)에서만 된다.
 * 다른 서버에서는 SMOKE_ALICE_TOKEN · SMOKE_BOBBY_TOKEN 으로 이미 있는 계정 토큰을 넣는다.
 */

import { toBase64 } from '@/crypto/encoding';
import {
  ed25519GenerateKeyPair,
  ed25519Sign,
  randomBytes,
  x25519GenerateKeyPair,
} from '@/crypto/normal/primitives';
import {
  certificateBytes,
  openApproval,
  sealApproval,
} from '@/features/linked-devices/pairing-crypto';

import { api, BASE, check, FakeDevice, phoneOf, RUN } from './fake-world';

/** QR 연결 전 과정. PC 는 승인 상자에서 내 휴대폰 신원 키를 받아 고정한다. */
async function linkPc(phone: FakeDevice): Promise<FakeDevice> {
  const pcIdentity = ed25519GenerateKeyPair();
  const pcPairing = x25519GenerateKeyPair();
  const qrSecret = toBase64(randomBytes(32));
  const start = await api('/pc/pairings', {
    body: {
      pc_identity_pub_base64: toBase64(pcIdentity.pub),
      pc_pairing_pub_base64: toBase64(pcPairing.pub),
      label: '시험 PC',
    },
  });
  check(start.status === 201, 'PC 가 연결 시작 (QR 준비)');
  const pairingId: string = start.json.pairing_id;

  // 휴대폰: QR 을 읽었다고 치고 서버 기록과 대조 → 승인
  const seen = await api(`/pc/pairings/${pairingId}`, { token: phone.token });
  check(
    seen.json.pc_identity_pub_base64 === toBase64(pcIdentity.pub),
    '휴대폰이 QR 과 서버 기록 대조',
  );
  const phonePairing = x25519GenerateKeyPair();
  const transcript = {
    server: BASE,
    pairingId,
    pcIdentityPub: toBase64(pcIdentity.pub),
    pcPairingPub: toBase64(pcPairing.pub),
    phonePairingPub: toBase64(phonePairing.pub),
  };
  const cert = ed25519Sign(
    phone.priv,
    certificateBytes(
      phone.addr.userId,
      pairingId,
      transcript.pcIdentityPub,
      seen.json.link_expires_ms,
    ),
  );
  const capsule = sealApproval(
    {
      user_id: phone.addr.userId,
      phone_identity_pub: toBase64(phone.pub),
      link_expires_ms: seen.json.link_expires_ms,
    },
    qrSecret,
    phonePairing.priv,
    transcript,
  );
  const approve = await api(`/pc/pairings/${pairingId}/approve`, {
    token: phone.token,
    body: {
      phone_pairing_pub_base64: transcript.phonePairingPub,
      approval_capsule: capsule,
      device_certificate: toBase64(cert),
    },
  });
  check(approve.status === 200, '휴대폰 승인');

  const claim = await api(`/pc/pairings/${pairingId}/claim`, {
    body: { claim_secret: start.json.claim_secret },
  });
  check(claim.status === 200 && claim.json.pc_token.startsWith('pc1_'), 'PC 가 전용 토큰 받음');
  const contents = openApproval(claim.json.approval_capsule, qrSecret, pcPairing.priv, {
    ...transcript,
    phonePairingPub: claim.json.phone_pairing_pub_base64,
  });
  check(
    contents?.phone_identity_pub === toBase64(phone.pub),
    'PC 가 승인 상자를 열어 내 휴대폰 신원 키 확인',
  );

  const pc = await FakeDevice.create(
    { userId: phone.addr.userId, deviceId: claim.json.device_id },
    pcIdentity,
  );
  pc.token = claim.json.pc_token;
  pc.pinnedPhone.set(phone.addr.userId, contents!.phone_identity_pub);
  const keys = await api('/v2/normal/devices/self/keys', {
    method: 'PUT',
    token: pc.token,
    body: await pc.freshPrekeys(),
  });
  check(keys.status === 200, 'PC 가 자기 prekey 업로드');
  return pc;
}

async function main(): Promise<void> {
  console.log(`PC 비누 서버 시험 · ${BASE} · run ${RUN}`);
  const n = Number.parseInt(RUN, 36) % 1_000_000;
  const alice = await phoneOf(`pca${RUN}`, `0109${String(n).padStart(7, '0')}`);
  const bobby = await phoneOf(`pcb${RUN}`, `0108${String(n).padStart(7, '0')}`);
  console.log('1) QR 연결');
  const pc = await linkPc(alice);
  const me = await alice.list(alice.addr.userId, true);
  check(me.devices.length === 2 && me.normal_md_v2, 'alice 기기 목록 = 휴대폰 + PC');

  console.log('2) alice 휴대폰이 꺼진 상태에서 PC 로 대화');
  await pc.connect();
  await bobby.connect();
  const toBobby = await pc.send(
    [
      { addr: bobby.addr, route: 'direct' },
      { addr: alice.addr, route: 'own' },
    ],
    { type: 'text', text: 'PC 에서 보냄', to: bobby.addr.userId },
    'm-1',
  );
  check(
    toBobby.every((r) => r.status === 'queued'),
    'PC → bobby 휴대폰 + 내 휴대폰(own) 접수',
  );
  await bobby.waitFor((m) => m.body.text === 'PC 에서 보냄', 'bobby 수신');
  check(true, 'bobby 휴대폰이 PC 메시지를 열었다');

  const bobbyLists = await bobby.list(alice.addr.userId, true);
  const aliceDevices = bobbyLists.devices.map((d) => ({
    userId: alice.addr.userId,
    deviceId: d.device_id,
  }));
  await bobby.send(
    aliceDevices.map((addr) => ({ addr, route: 'direct' as const })),
    { type: 'text', text: '답장' },
    'r-1',
  );
  await pc.waitFor((m) => m.body.text === '답장', 'PC 수신');
  check(true, 'bobby 답장이 alice PC 에 바로 도착 (휴대폰 꺼짐)');

  console.log('3) alice 휴대폰을 켜면 밀린 것을 받는다');
  await alice.connect();
  await alice.waitFor((m) => m.body.text === '답장', 'alice 휴대폰 답장');
  await alice.waitFor((m) => m.body.text === 'PC 에서 보냄', 'alice 휴대폰 own');
  check(true, '휴대폰이 bobby 답장 + PC 가 보낸 메시지(own) 둘 다 받음');

  console.log('4) 연결 해제');
  const revoke = await api(`/pc/links/${pc.addr.deviceId}`, {
    method: 'DELETE',
    token: alice.token,
  });
  check(revoke.json.revoked === 1, '휴대폰에서 PC 연결 해제');
  const after = await api(`/v2/normal/users/${alice.addr.userId}/devices`, { token: pc.token });
  check(after.status === 401, '해제된 PC 토큰은 401');
  for (let i = 0; i < 80 && pc.closedWith === null; i++)
    await new Promise((r) => setTimeout(r, 100));
  check(pc.closedWith !== null, `PC 소켓이 서버에서 닫힘 (code ${pc.closedWith})`);

  alice.disconnect();
  bobby.disconnect();
  console.log('PASS');
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
