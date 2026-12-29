// PC 에는 react-native-quick-crypto 가 없다. 앱 암호 코드가 이걸 불러 보다 실패하면 순수 JS(@noble)로 간다.
throw new Error('react-native-quick-crypto is not available on desktop');
