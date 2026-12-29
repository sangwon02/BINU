# 안드로이드 빌드 · 포그라운드 서비스 권한 (binu-module-watch)

저장소 코드는 그대로 둔다. **Play 에 올릴 AAB 를 빌드할 때, 권한 문제 때문에 아래처럼 잠깐 수정해서 빌드해야 할 수 있다.**

## 왜 필요할 수 있나

- 2026-12-11 커밋 c5da488e "앱이 뒤에 있어도 모듈 연결 확인 (휴대폰)" 이 `app-rn/modules/binu-module-watch` 를 넣었다.
  '모듈 없으면 가리기' 를 켠 사람이 앱을 뒤로 보내도, 포그라운드 서비스로 앱을 깨워 두고 모듈 연결을 서버에 계속 알린다.
- 이 모듈의 매니페스트가 `FOREGROUND_SERVICE` · `FOREGROUND_SERVICE_CONNECTED_DEVICE` 권한과 `ModuleWatchService` 를 앱에 넣는다.
- Play Console 은 targetSdk 34+ 앱의 포그라운드 서비스 권한에 **신고서 + 시연 영상**(실기기 + 실제 보안 모듈)을 요구한다.
  신고를 아직 못 하면 업로드할 버전에서 이 권한을 빼야 한다.

## 빌드할 때 잠깐 빼는 법

1. `app-rn/package.json` 맨 위(`"version"` 다음)에 넣는다:
   ```json
   "expo": {
     "autolinking": {
       "android": {
         "exclude": ["binu-module-watch"]
       }
     }
   },
   ```
2. 빠졌는지 확인:
   ```bash
   cd app-rn
   npx expo-modules-autolinking resolve -p android | grep -c binu-module-watch   # 0 이어야 한다
   ```
3. `docs/ANDROID_RELEASE_BUILD.md` 순서대로 빌드한다. prebuild 는 필요 없다(Gradle 이 빌드 때 autolinking 을 다시 읽는다).
4. AAB 에 권한이 없는지 확인:
   ```bash
   unzip -p dist/<aab> base/manifest/AndroidManifest.xml | LC_ALL=C grep -aoE 'FOREGROUND_SERVICE[A-Z_]*' | sort -u   # 아무것도 안 나와야 한다
   ```
5. **빌드가 끝나면 `package.json` 을 되돌린다**(`git checkout -- app-rn/package.json`). 이 수정은 커밋하지 않는다.

- 코드(`src/features/module/background-module-watch.ts` 등)는 고치지 않아도 된다. 네이티브 모듈이 없으면
  `requireOptionalNativeModule('BinuModuleWatch')` 가 null 이 되고, JS 가 원래 그 경우를 처리한다.
- iOS 는 이 모듈을 쓰지 않는다(`app.json` 의 블루투스 백그라운드 모드). 이 수정과 상관없다.

## 그렇게 빌드한 앱의 안드로이드 동작

기능 추가 전과 같다. 앱이 뒤로 가면 OS 가 곧 앱을 재워 모듈 확인 보고(30초마다)가 멈추고, 서버는 마지막 확인을 90초 믿으므로
(`MODULE_SEEN_TTL_SEC`) 그 뒤 '모듈 없으면 가리기' 를 켠 방의 내 글은 상대에게 가려진다. 앱을 다시 열면 풀린다.
상단 알림("모듈 연결을 확인하고 있어요")은 뜨지 않는다.

## 권한을 넣은 채로 올리려면 (Play 신고)

Play Console → 앱 콘텐츠 → **포그라운드 서비스 권한**:
- 작업: **외부 기기로 지속적인 데이터 전송**
- 설명(예): "BINU 는 비밀 채팅을 위해 사용자의 BINU 보안 모듈(블루투스 저전력 하드웨어)과 연결됩니다. 사용자가 채팅방에서
  '모듈 없으면 가리기' 를 켠 경우, 앱이 백그라운드에 있는 동안에도 모듈과의 블루투스 연결을 유지하며 모듈이 주기적으로 보내는
  신호를 받아 모듈이 붙어 있는지 확인합니다. 서비스는 이 설정을 켠 사용자에게만, 백그라운드에 있는 동안에만 알림과 함께 실행되며
  앱으로 돌아오거나 앱을 종료하면 즉시 멈춥니다."
- 시연 영상(실기기 + 실제 모듈, 1분 안쪽): 모듈 연결 → '모듈 없으면 가리기' 켜기 → 홈으로 나가 알림 표시줄의 서비스 알림 보여주기
  → 앱으로 돌아오면 알림이 사라지는 모습. YouTube 미등록 링크로 제출.

## 기록

| versionCode | 이 모듈 |
|---|---|
| 8 (1.0.2) | 넣은 채 빌드 — 권한 2개 포함 |
| 9 (1.0.2) | 잠깐 빼고 빌드 — 권한 목록 vc7 과 같음 |
