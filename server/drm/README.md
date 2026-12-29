# BINU DRM API와 네이티브 뷰어

DRM 서버는 PDF, Word(DOC/DOCX/ODT/RTF), PowerPoint(PPT/PPTX/PPS/PPSX/ODP), Excel(XLS/XLSX/ODS), PNG/JPG/JPEG/WEBP/BMP 원본을 처리해 `.binu` 암호화 파일을 반환합니다. 서버는 파일 목록이나 문서 DB를 보관하지 않습니다. 요청 처리 중 원본·패키지·페이지 이미지는 작업 디렉터리에 존재하며 요청 종료 시 삭제됩니다. Docker 구성은 작업 디렉터리에 tmpfs를 사용합니다. BINU 서버의 `/drm/*`는 인증된 중계이며 원본 업로드 시 원본을 메모리에서 볼 수 있습니다. 서버 관리형 DRM이므로 원본 업로드는 종단간 암호화가 아닙니다.

앱의 파일 선택에는 확장자 화이트리스트를 적용하지 않습니다. 위 DRM 형식만 DRM 서버로 보내고, 동영상·음성·HWP·GIF·ZIP 등 그 밖의 형식은 기존 앱 측 미디어 암호화 경로로 보냅니다. DRM 형식에서 서버 오류가 나면 일반 첨부로 자동 강등하지 않습니다. 비DRM 파일은 원본을 수신 앱에서 복호화할 수 있으므로 DRM 열람 보호가 없고, 앱이 직접 렌더할 수 없는 형식은 파일 카드와 저장/공유 경로로 표시됩니다. 비밀채팅의 DRM 파일은 `.binu` 바깥을 `K_author`로 한 번 더 봉인합니다. 비DRM 파일은 기존 메시지 키 보호·비밀방 모듈 게이트를 사용하지만 별도 파일 수준 `K_author` 봉인은 하지 않습니다.

## 뷰어 흐름

1. 앱의 Android/iOS 네이티브 모듈이 P-256 일회용 키 쌍을 생성합니다. Android API 31+에서는 AndroidKeyStore, 그 이전과 iOS Secure Enclave 불가 기기에서는 프로세스 메모리의 일회용 키를 사용합니다. 비밀키는 JS 브리지로 전달하지 않습니다.
2. 앱이 공개키를 `X-DRM-Viewer-Key`에 넣고 `.binu` 전체를 BINU `POST /drm/viewers`로 보냅니다. DRM 서버는 파일의 GCM 태그와 수신자 권한을 검증하고 RAM 뷰어 세션을 만듭니다. 응답에는 `viewer_id`, `page_transport: native-encrypted-v1`, `name`, `pages`, `expires`가 있습니다.
3. 페이지마다 앱이 `.binu` 전체를 `POST /drm/viewers/{id}/pages/{page}`에 재업로드합니다. DRM 서버는 다시 전체 파일과 권한을 검증하고 해당 페이지를 렌더링합니다. 평문 이미지 대신 `application/vnd.binu.drm-page` 암호문을 반환합니다.
4. BINU 중계는 암호문 형식이 아니면 페이지 응답을 거부합니다. 앱 JS는 암호문만 네이티브 모듈에 전달하며, 네이티브 모듈이 인증·복호화한 페이지를 네이티브 이미지 뷰에 표시합니다. JPEG나 파일 키는 JS/WebView 메시지에 넣지 않습니다.
5. 뷰어가 열리면 `expo-screen-capture`로 Android `FLAG_SECURE`를 활성화하고, 닫을 때 해제합니다. 화면 보호 활성화에 실패하면 뷰어를 열지 않습니다. 앱 백그라운드/로그인 세션 변경 시 뷰어를 닫습니다.

페이지 응답 바이트는 `BINUPG01 | 서버 일회용 P-256 공개키(65B) | nonce(12B) | AES-256-GCM 암호문+태그`입니다. 키는 ECDH 공유 비밀에서 HKDF-SHA256으로 도출하고, `viewer_id`와 페이지 번호를 키 도출 및 AAD에 묶습니다. 이 구현은 버전이 있는 ECDH/HKDF/AES-GCM 계약이지 RFC 9180 HPKE 구현은 아닙니다. 앱·BINU 서버·DRM 서버를 함께 배포해야 합니다. 기존 `.binu` v2 파일 포맷은 유지합니다.

## API

DRM 서버에 직접 보내는 쓰기 요청은 `Authorization: Bearer <BINU 토큰>`과 `X-DRM-Request: 1`이 필요합니다. 앱은 BINU `/drm/*`에 BINU 토큰을 보내고, BINU 서버가 보호 헤더를 추가해 DRM `/v1/*`에 중계합니다. 파일은 multipart가 아닌 `Content-Type: application/octet-stream` raw body입니다.

| DRM 서버 경로 | 요청 / 결과 |
|---|---|
| `GET /healthz` | 프로세스 상태 |
| `GET /v1/me` | 인증과 지원 형식 확인 |
| `POST /v1/files?filename=...` | 원본 + `X-DRM-Readers` JSON 배열 → `.binu` v2 |
| `POST /v1/viewers` | `.binu` + `X-DRM-Viewer-Key`(base64url P-256 공개키) → RAM 세션 메타데이터 |
| `POST /v1/viewers/{id}/pages/{page}` | 동일 `.binu` 재업로드 → 암호화된 단일 페이지 |
| `DELETE /v1/viewers/{id}` | RAM 세션 종료 |

기존 `POST /viewer`, `/v1/viewer/pages/*`, `/v1/viewer/status`, `/v1/viewer DELETE`와 정적 웹 뷰어는 제공하지 않습니다. HTML/Canvas에 평문을 넣으면 개발자 도구나 JS에서 추출할 수 있으므로 네이티브 표시 경로만 허용합니다.

## 저장·제한·운영

- 영구 보관: `server/drm/.env`의 `DRM_MASTER_KEY`(32바이트 키의 64자리 hex)와 `DRM_MASTER_FINGERPRINT`(키의 SHA-256 지문). 둘의 일치를 시작 시 검사하며, 키를 잃으면 기존 `.binu`를 열 수 없습니다. 마스터 키·문서 ID 기반 HKDF-SHA256, AES-256-GCM으로 원본과 Office 미리보기를 암호화합니다. Docker `/data`는 tmpfs로 재시작 시 비워집니다.
- RAM 뷰어 세션: 패키지 해시·수신자/세션 정보·일회용 공개키 등, 기본 5분. 뷰어를 계속 열어 두어도 서버에 파일을 유지하지 않습니다. 페이지마다 패키지를 재전송·복호화·렌더링하므로 트래픽과 CPU 사용량이 큽니다.
- DRM 원본 최대 25MiB, 이미지는 최대 3,200만 픽셀, 문서는 최대 300페이지, 렌더링 출력의 긴 변은 1600px입니다. Office는 LibreOffice 정적 PDF 미리보기를 사용합니다. 비DRM 인라인 첨부는 앱 메모리 보호를 위해 최대 48MiB이며, 더 큰 동영상은 기존 청크 전송 경로를 사용합니다. DRM 뷰어에 애니메이션·동영상·편집 UI는 없습니다.
- 수신자 목록은 발급 시 `.binu`의 인증된 헤더에 고정됩니다. 문서 만료·사후 권한 회수·서버 목록 기능은 없습니다. 기존 수신자가 받은 파일/화면을 원격 삭제할 수 없습니다.
- BINU와 DRM은 `server/docker-compose.yml`의 같은 프로젝트에서 기동됩니다. 앱은 기존 BINU 주소의 `/drm/*`만 사용하고 DRM에는 직접 연결하지 않습니다. BINU 컨테이너는 비공개 네트워크의 `http://drm-gateway:8080`으로 중계합니다. 게이트웨이는 호스트 포트를 게시하지 않습니다. `server/.env`에 예전 `BINU_DRM_BASE_URL=http://127.0.0.1:18080`이 남아 있어도 Compose가 내부 주소로 덮어씁니다.
- 신규 구성: `cd server && python3 drm/scripts/init_env.py --new-master-key`로 `drm/.env`와 `drm/renderer.env`를 준비합니다. **기존 `.binu`가 없을 때만** 새 키를 만드세요. `python3 drm/scripts/init_env.py --check`로 키·지문·토큰을 검사한 뒤 `docker compose up -d --build server`를 실행합니다. `drm/.env`는 0600 권한으로 안전하게 백업해야 합니다.
- 업로드 한도(`DRM_MAX_UPLOAD_MB`), 변환 시간(`DRM_CONVERT_TIMEOUT`), 아래 동시 사용 한도를 바꾸려면 `server/.env`에 설정하세요. Compose가 API와 렌더러에 같은 값을 전달하며, Compose `environment`가 `drm/.env`보다 우선하므로 `drm/.env`에 남은 예전 `DRM_MAX_VIEWERS` 값은 무시되고, 예전 `DRM_MAX_JOBS`는 더 이상 쓰지 않습니다. 다른 DRM 설정은 `server/drm/.env`에 둡니다.
- 기존 독립 스택에서 이전하는 경우: 실행 중인 컨테이너의 원래 키를 안전하게 백업하세요. 예를 들어 같은 호스트에서 `docker exec binu-drm-api-1 cat /data/master.key | python3 drm/scripts/init_env.py --master-key-stdin`을 실행하면 키를 터미널에 출력하지 않고 `drm/.env`의 키·지문으로 이전할 수 있습니다. 파이프 실패를 감지할 수 있도록 Bash에서는 `set -o pipefail`을 먼저 사용하세요. 기존 `drm/.env`에 `DRM_MASTER_KEY`가 있었다면 그 값을 보존하고 초기화 스크립트가 지문을 채우게 할 수도 있습니다. 새 `.env`를 안전하게 백업하고 `--check`로 검증한 다음에만 이전 독립 스택을 **`-v` 없이** 중지하세요. 구 볼륨은 확인 전까지 삭제하지 마세요. CI는 이전 스택이 실행 중이면 배포를 중단합니다.

## 동시 사용 한도

기본값은 BINU 서버와 같은 **4 vCPU · 8GB** 한 대 기준입니다. 한도가 차면 요청은 바로 실패하지 않고 순서를 기다립니다(페이지 `DRM_QUEUE_TIMEOUT`초, Office 변환 `DRM_CONVERT_QUEUE_TIMEOUT`초). 그 시간이 지나도 자리가 없을 때만 429(`Retry-After`)를 돌려줍니다. 앱은 429를 "파일 서버가 붐빕니다"로 표시합니다.

| 설정 (`server/.env`) | 기본값 | 의미 |
|---|---|---|
| `DRM_RENDER_SLOTS` | 8 | 렌더러에서 동시에 그리는 페이지 수(서비스 전체) |
| `DRM_CONVERT_SLOTS` | 4 | 동시에 도는 Office→PDF 변환 수(보낼 때 한 번만 변환한다). 페이지 그리기와 따로 세므로 변환이 최대 1분 걸려도 열람을 막지 않음 |
| `DRM_MAX_VIEWERS` | 1000 | 서비스 전체에서 동시에 열려 있는 뷰어 수. 뷰어는 1KB도 안 되는 메모리 기록이고 렌더러를 쓰지 않으므로 인스턴스 크기와 무관하게 사실상 무제한으로 둔다 |
| `DRM_MAX_VIEWERS_PER_USER` | 3 | 한 계정의 뷰어 수. 넘으면 그 계정의 가장 오래된 뷰어를 닫고 새 뷰어를 연다(앱 강제 종료로 남은 뷰어 정리, 한 계정의 독점 방지) |
| `DRM_QUEUE_TIMEOUT` | 30 | 페이지 그리기 자리를 기다리는 최대 초(0이면 예전처럼 즉시 429) |
| `DRM_CONVERT_QUEUE_TIMEOUT` | 90 | Office 변환 자리를 기다리는 최대 초. 변환 1건이 `DRM_CONVERT_TIMEOUT`(60초)까지 걸리므로 그보다 길게 둬서, 여러 사람이 동시에 보내도 오류 대신 기다리게 한다 |
| `BINU_DRM_MAX_RELAYS` | 16 | BINU 서버가 동시에 메모리에 올려 중계하는 업로드 수(1건 최대 약 50MB). 채팅과 같은 프로세스라 상한을 둔다. DRM 서버는 이 중계로만 요청을 받으므로 DRM 서버에 동시에 들어오는 작업 수도 이 값을 넘지 않는다(DRM 서버 자체의 작업 수 한도는 두지 않는다) |
| `DRM_API_MEMORY` · `DRM_API_DATA_TMPFS` | 2g · 1536m | API 컨테이너 메모리와 작업 tmpfs. 작업 1건 최대 약 125MB × 중계 수가 들어가야 한다. tmpfs 사용량도 메모리 한도에 포함되므로 메모리가 tmpfs보다 300MB 이상 커야 한다 |
| `DRM_RENDERER_MEMORY` · `DRM_RENDERER_WORK_TMPFS` · `DRM_RENDERER_CPUS` | 4g · 768m · 3.0 | 렌더러 컨테이너. 페이지 작업 1건 약 150MB, LibreOffice 1건 약 500MB |

다른 인스턴스에서 쓸 때의 출발점입니다. 측정값이 아니라 위 메모리 추정으로 잡은 값입니다.

| 인스턴스 | RENDER / CONVERT | RELAYS | API 메모리 / tmpfs | 렌더러 메모리 / tmpfs / CPU |
|---|---|---|---|---|
| 2GB | 2 / 1 | 4 | 832m / 512m | 1g / 256m / 1.0 |
| 4GB | 3 / 1 | 8 | 1400m / 1g | 1536m / 384m / 1.5 |
| 2 vCPU · 8GB | 4 / 2 | 16 | 2560m / 2g | 2560m / 512m / 1.5 |
| **4 vCPU · 8GB ** | **8 / 4** | **16** | **2g / 1536m** | **4g / 768m / 3.0** |

페이지 그리기와 변환은 CPU를 다 쓰는 작업이라 **자리 수는 CPU에 맞춰야 합니다.** t3 small~large는 모두 2 vCPU라 RAM을 늘려도 동시에 그리는 속도는 같습니다. 2 vCPU에서 4/2와 8/4를 비교 측정했을 때 8/4는 전체 처리 시간이 같고 1건당 시간만 길어졌으며, Office 변환은 모두가 느려졌습니다. 렌더러 CPU 1코어당 그리기 약 2.7개, 변환 약 1.3개를 기준으로 잡습니다. 대기 시간(`DRM_QUEUE_TIMEOUT` 30초, `DRM_CONVERT_QUEUE_TIMEOUT` 90초)은 인스턴스와 무관하게 같은 값을 씁니다.

## 보안 경계

저장된 HTTP 페이지 응답만으로는 JPEG 원문을 열 수 없고, 앱의 JS/WebView에도 평문 페이지가 전달되지 않습니다. 다만 **사용자 기기에서 화면에 그려지는 픽셀을 완전히 보호할 수는 없습니다.** 루팅·후킹·카메라 촬영, 또는 TLS를 능동적으로 가로채 공개키 요청을 바꾸는 공격까지 막는 DRM은 아닙니다. 테스트용 Burp 프록시 신뢰 빌드에서는 특히 능동적 중간자 공격을 가정해서는 안 됩니다. `FLAG_SECURE`도 Android OS 화면 캡처에 대한 방어이며 외부 카메라·변조된 기기에는 적용되지 않습니다.

## 검증

```sh
cd server/drm
.venv/bin/python -m pytest -q
node --test tests/*.test.mjs

cd ..
.venv/bin/python -m pytest tests/test_drm_relay.py -q

cd ../app-rn
npm run typecheck
npx jest --runInBand __tests__/features/media/drm-client.test.ts __tests__/features/media/drm-viewer-modal.test.tsx
```

`server/drm/tests/docker_smoke.py`는 실제 격리 렌더러 통합 검사입니다. 과거 `server/drm/examples/`의 WebView 예제는 이전 계약이므로 새 앱 통합에 사용하지 마세요.
