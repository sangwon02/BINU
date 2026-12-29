// 휴대폰 공용 코드(React Native)가 쓰는 전역. 값은 `engine/lime.ts` 가 넣는다.
// eslint-disable-next-line no-var
declare var __DEV__: boolean;
declare module '*?raw' {
  const text: string;
  export default text;
}
