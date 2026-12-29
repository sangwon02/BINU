import { ShareScreen } from '@/features/share/components/share-screen';

/**
 * 사진 앱에서 공유한 사진을 보낼 방 고르기.
 *
 * 아이폰 공유 시트가 여는 `binu://share` 도 이 라우트로 온다. 묶음이 아직 안 읽혔거나 없을 수 있어서
 * 화면이 스스로 확인한다.
 */
export default function ShareRoute() {
  return <ShareScreen />;
}
