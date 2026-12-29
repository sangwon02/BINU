# Bergamot (대화 번역 엔진)

PC 안에서만 번역하려고 Firefox 가 쓰는 엔진을 고치지 않고 그대로 넣었다. 라이선스 MPL-2.0(`LICENSE`).

- `bergamot-translator.js` — v0.6.0+eea6e5a8, https://github.com/mozilla-firefox/firefox `toolkit/components/translations/bergamot-translator/`
- `bergamot-translator.wasm` — Firefox Remote Settings `translations-wasm` 3.0
  (sha256 `a3a89d9ad0a4ed8f27bf3e403701b23f5709816f6376438503f2fa5b0182c2dc`)
- 엔진 소스: https://github.com/mozilla/translations
- 언어팩(앱이 처음 쓸 때 받는다, `src/engine/translate-packs.ts`): https://github.com/mozilla/firefox-translations-models , MPL-2.0
