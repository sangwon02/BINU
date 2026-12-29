/**
 * Local build preparation script.
 *
 * Handles two things for local dev builds:
 *   1. googleServicesFile 임시 처리 · Firebase 없이 빌드 · CLAUDE.md § 3
 *      · app.json 원본 → app.local.json 백업 · google 관련 필드 · null 로 설정
 *   2. 로컬 IP 자동 감지 · 물리 폰용 EXPO_PUBLIC_SERVER_BASE_URL 안내
 *
 * Usage:
 *   node scripts/prepare-local-build.mjs           # prepare (backup + patch)
 *   node scripts/prepare-local-build.mjs restore   # 복원 (백업 → 원본)
 *   node scripts/prepare-local-build.mjs ip         # 로컬 IP 만 출력
 *
 * ⚠️  준비 후 반드시 restore · 그렇지 않으면 app.json 이 손상된 채 커밋될 위험.
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const APP_JSON = path.join(ROOT, 'app.json');
const BACKUP = path.join(ROOT, 'app.json.original');

function getLocalIp() {
  const nets = os.networkInterfaces();
  const candidates = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] ?? []) {
      // Skip internal, non-IPv4, and virtual interfaces
      if (net.internal) continue;
      if (net.family !== 'IPv4' && net.family !== 4) continue;
      // Skip common virtual adapters (VMware, VirtualBox, WSL, Docker)
      if (/vEthernet|VirtualBox|VMware|WSL|docker/i.test(name)) continue;
      candidates.push({ name, address: net.address });
    }
  }
  // Prefer 192.168.x.x, then 10.x.x.x, then 172.16-31.x.x
  const priority = [
    (c) => /^192\.168\./.test(c.address),
    (c) => /^10\./.test(c.address),
    (c) => /^172\.(1[6-9]|2\d|3[01])\./.test(c.address),
  ];
  for (const pred of priority) {
    const match = candidates.find(pred);
    if (match) return match;
  }
  return candidates[0];
}

function prepare() {
  if (fs.existsSync(BACKUP)) {
    console.log('⚠️  app.json.original 이미 존재 · 이전 준비 · restore 안 함 · 그대로 진행');
  } else {
    fs.copyFileSync(APP_JSON, BACKUP);
    console.log('✅ app.json → app.json.original 백업');
  }

  const raw = fs.readFileSync(APP_JSON, 'utf8');
  const cfg = JSON.parse(raw);

  // Remove googleServicesFile references for local build
  if (cfg.expo?.android?.googleServicesFile) {
    delete cfg.expo.android.googleServicesFile;
    console.log('✅ android.googleServicesFile 제거');
  }
  if (cfg.expo?.ios?.googleServicesFile) {
    delete cfg.expo.ios.googleServicesFile;
    console.log('✅ ios.googleServicesFile 제거');
  }

  // Remove Firebase plugins (they need googleServicesFile to work)
  if (Array.isArray(cfg.expo?.plugins)) {
    const before = cfg.expo.plugins.length;
    cfg.expo.plugins = cfg.expo.plugins.filter((p) => {
      if (typeof p === 'string') {
        return !p.startsWith('@react-native-firebase');
      }
      if (Array.isArray(p) && typeof p[0] === 'string') {
        return !p[0].startsWith('@react-native-firebase');
      }
      return true;
    });
    // NOTE: withFcmNotificationColorFix 는 · Firebase 매니페스트 병합 충돌
    // (com.google.firebase.messaging.default_notification_color · @color/white vs
    // @color/notification_icon_color) 을 tools:replace 로 해결 · Firebase AAR 이 여전히
    // node_modules 에 있어 매니페스트에 자동 삽입되므로 · 이 fix 는 로컬 빌드에서도 필요.
    // 따라서 유지.
    const after = cfg.expo.plugins.length;
    if (after < before) {
      console.log(`✅ Firebase plugins ${before - after} 개 제거`);
    }
  }

  fs.writeFileSync(APP_JSON, JSON.stringify(cfg, null, 2), 'utf8');
  console.log('✅ app.json · 로컬 빌드용으로 패치됨');

  const ip = getLocalIp();
  console.log('\n────────────────────────────────────────');
  console.log('📡 로컬 IP 감지');
  console.log('────────────────────────────────────────');
  if (ip) {
    console.log(`   인터페이스: ${ip.name}`);
    console.log(`   IP:         ${ip.address}`);
    console.log('');
    console.log('👉 물리 폰용 (같은 Wi-Fi):');
    console.log(`   $env:EXPO_PUBLIC_SERVER_BASE_URL="http://${ip.address}:8000"`);
    console.log(`   $env:EXPO_PUBLIC_SERVER_WS_URL="ws://${ip.address}:8000"`);
    console.log('');
    console.log('👉 Android 에뮬레이터용:');
    console.log('   $env:EXPO_PUBLIC_SERVER_BASE_URL="http://10.0.2.2:8000"');
    console.log('   $env:EXPO_PUBLIC_SERVER_WS_URL="ws://10.0.2.2:8000"');
  } else {
    console.log('   ⚠️  IP 감지 실패 · ipconfig 로 직접 확인');
  }
  console.log('────────────────────────────────────────\n');
  console.log('빌드 후 · restore 잊지 마세요:');
  console.log('   node scripts/prepare-local-build.mjs restore\n');
}

function restore() {
  if (!fs.existsSync(BACKUP)) {
    console.log('⚠️  app.json.original 없음 · 이미 복원 · 또는 준비 안 함');
    process.exit(0);
  }
  fs.copyFileSync(BACKUP, APP_JSON);
  fs.unlinkSync(BACKUP);
  console.log('✅ app.json 복원 · app.json.original 삭제');
}

function ipOnly() {
  const ip = getLocalIp();
  if (ip) {
    console.log(`인터페이스: ${ip.name}`);
    console.log(`IP:         ${ip.address}`);
    console.log(`URL:        http://${ip.address}:8000`);
  } else {
    console.log('IP 감지 실패');
    process.exit(1);
  }
}

const cmd = process.argv[2] ?? 'prepare';
if (cmd === 'restore') restore();
else if (cmd === 'ip') ipOnly();
else prepare();
