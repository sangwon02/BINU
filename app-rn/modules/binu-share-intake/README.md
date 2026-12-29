# binu-share-intake

사진 앱의 공유 시트에서 BINU 로 보낸 사진을 받아 앱 안 저장소에 묶음으로 넣는다. 일반채팅 방으로
보내는 일은 JS 쪽이 맡고, 이 모듈은 받기 · 정리 · 목록 · 삭제만 한다.

## 저장소

`<root>/<batchId>/{0.jpg,1.png,...,manifest.json}`

- 안드로이드 root: `noBackupFilesDir/share-inbox`
- iOS root: `<App Group 컨테이너>/share-inbox` (백업 제외). App Group 은 앱과 같은 `group.<앱 번들 ID>`.

`manifest.json` 은 **맨 마지막에** 원자적으로 쓴다. manifest 없는 폴더는 미공개이고 목록에 나오지 않는다.

```json
{
  "id": "<batchId>",
  "createdAt": 1793800000000,
  "skipped": 0,
  "photos": [
    { "file": "0.jpg", "mimeType": "image/jpeg", "fileSize": 1234, "width": 3024, "height": 4032 }
  ]
}
```

파일 이름은 늘 앱이 만든다. 공유한 앱이 준 이름은 경로에 쓰지 않는다. `width` · `height` 는 회전을 적용한
화면 기준 크기다.

## 정리 규칙 (양쪽 같음)

- JPEG · PNG · GIF · WebP 는 바이트 그대로 둔다. 형식은 파일 앞부분을 보고 판단한다.
- 그 밖의 형식(HEIC 등)은 JPEG 품질 0.9 로 바꾸고 방향을 유지한다. 메모리를 지키려고 큰 사진은 줄인다
  (안드로이드 약 4800만 화소, iOS 긴 변 4096px).
- 풀어 볼 수 없는 파일은 빠진다.
- 한 번에 10장(`MEDIA_ALBUM_MAX`), 장당 48 MiB(`INLINE_MEDIA_MAX_BYTES`). 넘는 것은 `skipped` 로 센다.
- 고른 순서를 지킨다. 남는 사진이 없으면 묶음을 만들지 않고 사용자에게 알린다.
- 보낸 사진은 `deleteSharedPhoto` 로 한 장씩 지운다. 없어진 파일은 목록에서 빠지고 `skipped` 로 세지 않는다.

## 앱 쪽 연결

- 안드로이드: `plugins/withAndroidShareIntake.js` 가 `MainActivity` 에서 `ShareIntakeCapture.capture` 를 부른다.
  `withAndroidBackKeepsDeepLinkTask` 가 extras 를 지우기 전이어야 한다. 받는 인텐트는 `app.json`
  `android.intentFilters`.
- iOS: `targets/share` 의 공유 extension 이 묶음을 쓴다. 이 모듈은 같은 폴더를 읽고 지운다.
  Apple Developer 에 `<앱 번들 ID>.share` App ID 와 App Group 연결이 있어야 서명된다.
