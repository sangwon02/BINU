import { Alert } from 'react-native';

import { translate } from '@/features/i18n/language-store';

/**
 * 다른 계정으로 로그인하기 전 확인창 (2026-10-23). 이 기기의 이전 계정 대화는 계정을 바꾸는
 * 순간 지워지고 되돌릴 수 없다 — 카카오톡처럼 한 기기에는 한 계정의 대화만 남긴다.
 * 계속하면 true, 취소하거나 창을 닫으면 false.
 */
export function confirmAccountSwitch(): Promise<boolean> {
  return new Promise((resolve) => {
    Alert.alert(
      translate('Sign in with a different account?', '다른 계정으로 로그인할까요?'),
      translate(
        "Chats from the previous account on this device will be deleted. This can't be undone.",
        '이 기기에 있는 이전 계정의 대화가 지워져요. 지운 대화는 되돌릴 수 없어요.',
      ),
      [
        { text: translate('Cancel', '취소'), style: 'cancel', onPress: () => resolve(false) },
        {
          text: translate('Delete and sign in', '지우고 로그인'),
          style: 'destructive',
          onPress: () => resolve(true),
        },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    );
  });
}
