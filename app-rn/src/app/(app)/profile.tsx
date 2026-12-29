import { useRouter } from 'expo-router';

import { MyProfileScreen } from '@/features/profile/components/my-profile-screen';

/**
 * Route: /profile — 내 프로필 (GET /me + PATCH /me/*). `My QR Code` 는 /my-qr 로,
 * `내 아바타` 는 /character-maker 로 간다.
 */
export default function ProfileRoute() {
  const router = useRouter();
  return (
    <MyProfileScreen
      onBack={() => router.back()}
      onOpenMyQr={() => router.push('/my-qr')}
      onOpenCharacterMaker={() => router.push('/character-maker')}
    />
  );
}
