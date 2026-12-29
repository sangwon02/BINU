import { useNavigation } from 'expo-router';
import { useRef } from 'react';

import { useMe } from '@/api/hooks/useProfile';
import { TOAST_VARIANT, useToastStore } from '@/components/toast';
import { useVeilPatternStore } from '@/features/chats/veil-pattern-store';
import { backToFriends } from '@/features/friend-qr/back-to-friends';
import { MyQrCard } from '@/features/friend-qr/components/my-qr-card';
import { MyQrView } from '@/features/friend-qr/components/my-qr-view';
import { shareMyQrImage } from '@/features/friend-qr/share-my-qr';
import { translate } from '@/features/i18n/language-store';
import { useAuthStore } from '@/store/auth-store';

/**
 * 내 QR — 내 프로필의 `My QR Code` 버튼으로 연다(2026-10-23 요청).
 *
 * 카드는 Find 의 내 QR 카드 그대로다 — 같은 `binu://find?u=<username>`, 가림 무늬 설정의 내
 * 마스티콘, @핸들. `QR 공유` 는 그 QR 을 PNG 로 만들어 OS 공유 시트(카카오톡 등)에 넘긴다
 * (`shareMyQrImage`). 받은 사람이 BINU 로 스캔하면 Find 와 같은 확인 모달 → 친구 요청이다.
 *
 * 공유를 못 하면(기기에서 공유 불가 · 쓰기/공유 실패) 토스트로 알리고 화면은 그대로 둔다.
 * 문구는 #167 언어 설정을 따른다. 토스트는 띄우는 순간의 언어로 고른다(`translate`).
 */
export default function MyQrRoute() {
  const username = useAuthStore((s) => s.username);
  const authHandle = useAuthStore((s) => s.handle);
  const me = useMe();
  const masticon = useVeilPatternStore((s) => s.pattern);
  const toast = useToastStore((s) => s.show);
  const navigation = useNavigation();
  // 공유 중 다시 누른 것은 무시한다. 시트가 뜨기 전 짧은 틈에 두 번 누르면 두 번째 공유가
  // 진행 중 오류(안드로이드)로 실패해 열리는 시트 위에 실패 토스트가 뜬다. 버튼 모양은 그대로
  // 둔다 — 곧 시트가 덮고, 시트가 닫힐 때 회색이 잠깐 비치지 않게.
  const sharing = useRef(false);

  const share = async () => {
    if (!username || sharing.current) return;
    sharing.current = true;
    try {
      const shared = await shareMyQrImage({
        username,
        dialogTitle: translate('Share My QR Code', '내 QR 공유'),
      });
      if (!shared) {
        toast(
          translate(
            "Sharing isn't available on this device.",
            '이 기기에서는 QR 이미지를 공유할 수 없어요.',
          ),
          { variant: TOAST_VARIANT.error },
        );
      }
    } catch (error) {
      console.warn('[my-qr] share failed', error);
      toast(
        translate(
          "Couldn't share the QR image. Please try again in a moment.",
          'QR 이미지를 공유하지 못했어요. 잠시 후 다시 시도해 주세요.',
        ),
        { variant: TOAST_VARIANT.error },
      );
    } finally {
      sharing.current = false;
    }
  };

  const handle = me.data?.handle || authHandle || null;

  return (
    <MyQrView
      card={username ? <MyQrCard username={username} handle={handle} masticon={masticon} /> : null}
      onShare={() => void share()}
      // 보통은 내 프로필로 돌아간다. 딥링크로 바로 열려 돌아갈 곳이 없으면 친구 탭으로 —
      // Find 와 같은 규칙(`backToFriends`). 프로필로 replace 하면 프로필의 뒤로(router.back)가 갈
      // 곳이 없어 화면에 갇힌다.
      onBack={() => backToFriends(navigation.getState())}
    />
  );
}
