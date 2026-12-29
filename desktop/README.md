# PC 비누 (desktop)

휴대폰 BINU 와 QR 로 연결하는 PC 앱(Electron). PC 는 계정의 두 번째 기기로 자기 키를 갖고, 휴대폰이 꺼져 있어도
일반 1:1 을 주고받는다.

```bash
npm install
node node_modules/electron/install.js   # npm 이 설치 스크립트를 막았으면 Electron 본체를 받는다
npm run build                            # out/ 에 main · preload · renderer
npm run app -- --profile=a               # 같은 맥에서 두 개: --profile=a, --profile=b (저장 폴더가 따로)
```

## Windows 에서 실행

아직 설치 파일은 없고 개발 실행만 된다. 브랜치를 받은 뒤:

```bat
cd app-rn
npm install
cd ..\desktop
npm install
npm run build
npm run app
```

- `app-rn` 에서 먼저 `npm install` 하는 이유: PC 앱이 휴대폰 앱의 암호화 코드(`app-rn/src`)를 같이 쓴다.
- 알림을 보려면 `desktop\node_modules\electron\dist\electron.exe` 를 시작 메뉴에 고정한다
  (탐색기에서 우클릭 › 시작 화면에 고정). 개발 실행일 때만 필요하고, 설치판은 필요 없다.
- 창을 닫으면 작업 표시줄 오른쪽 트레이에 남는다. 우클릭하면 열기 · 종료.
- PC 앱과 휴대폰 앱은 같은 서버(`BINU_PC_API_URL`)를 쓰고 있어야 연결된다.
  휴대폰 없이도 실행 · QR 화면 · 트레이까지는 확인할 수 있다.
- `npm run app` · `npm run dev` 는 `scripts/run.mjs` 로 맥 · Windows 에서 똑같이 돈다.

## 참고

- 서버는 `BINU_PC_API_URL`(기본 `http://localhost:8000`). 서버에 `BINU_PC_ENABLED=1` 이 있어야 한다.
- 에뮬레이터는 PC 화면을 카메라로 못 비춘다 — PC 의 "QR 내용 복사 (개발용)" 을 누르고, 휴대폰 개발 빌드의
  설정 › PC 연결 › "QR 내용 붙여넣기 (개발용)" 을 누른다(에뮬레이터는 맥 클립보드를 같이 쓴다).
- 엔진(`src/engine`)은 Electron 없이 돈다. 시험(로컬 서버, `BINU_EXPOSE_DEV_SMS_CODE=1`):
  `npm run smoke` · `npm run engine-smoke` · `npx tsx scripts/app-e2e.ts`(진짜 앱을 띄워 화면을 스스로 찍는다).
  로컬 서버가 SQLite 면 `TZ=UTC` 를 붙인다(시간대가 빠져 와서 단톡 참여 시각이 어긋난다).
- 대화 번역은 이 PC 안에서 한다(`vendor/bergamot`, Firefox 번역 엔진). 언어팩은 번역을 처음 켤 때 받아
  `userData/translate` 에 둔다. 받는 곳은 `src/engine/translate-packs.ts` 의 `PACK_URL`(시험은 `BINU_PC_PACK_URL`).
  번역만 하는 프로세스가 따로 돌고(최대 약 0.8GB) 1분 쉬면 꺼진다. 확인은 `npm run translate-smoke`(서버 없이).
