import * as Clipboard from 'expo-clipboard';
import { Image } from 'expo-image';
import * as ImagePicker from 'expo-image-picker';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { apiClient } from '@/api/client';
import type { MeResponse } from '@/api/schemas/profile';
import { translate, useT } from '@/features/i18n/language-store';
import { checkHandleAction, handleCheckMessage } from '@/features/profile/profile-actions';
import { useSecretMediaCache } from '@/features/media/secret-media-cache';
import { MODULE_STATUS } from '@/features/module/types';
import { unregisterPushToken } from '@/features/notifications/push-registration';
import { OnboardingPixelMark } from '@/features/onboarding/components/onboarding-pixel-mark';
import { logoutErrorMessage, performLogout } from '@/features/settings/settings-model';
import { TOAST_PLACEMENT, TOAST_VARIANT, useToastStore } from '@/components/toast';
import { useAuthStore } from '@/store/auth-store';
import { useModuleStore } from '@/store/module-store';
import { fontFamily } from '@/theme';
import { redesignColors, redesignLayout, redesignType } from '@/theme/redesign';

import {
  useChangeBio,
  useChangeHandle,
  useChangeNickname,
  useDeleteProfileImage,
  useMe,
  useUploadProfileImage,
} from '@/api/hooks/useProfile';
import {
  BIO_MAX_LEN,
  NICKNAME_MAX_LEN,
  validateBio,
  validateHandle,
  validateNickname,
} from '@/features/profile/validation';

import { ChangeValueDialog } from './change-value-dialog';
import { ProfileEditSheet, type ProfileEditAction } from './profile-edit-sheet';
import { SignOutDialog } from './sign-out-dialog';
import { resolveProfileImageUri } from '../profile-utils';
import { dsColor } from '@/theme/design-system';

/**
 * 내 프로필 화면 — Kotlin `MyProfileScreen` 의 RN 포팅. 아바타/닉네임/@handle/bio 편집
 * + 프로필 사진 업로드/삭제 + 로그아웃. 사진 편집은 스펙 §8 out of scope 이지만 Kotlin
 * PR-2 가 확장 구현했고 사용자가 명시적으로 요청해 여기서도 함께 제공.
 *
 * ── 2026-08 리디자인 목업 적용 ──────────────────────────────────────────────
 * 검정 배경 + 라임 Michroma 타이틀("My Profile") + 둥근 사각 아바타 + 라임 CTA 라는
 * 친구 탭/온보딩과 같은 톤으로 옮겼다. 색은 전부 `redesignColors` 다 —
 * 예전 이 화면이 쓰던 `palette.binuLime`(#D6FE51)은 리디자인 라임(#D8F859)과
 * **다른 색**이라 섞으면 화면끼리 라임이 갈린다.
 *
 * 목업 대비 의도적으로 다른 점 —
 * 1. 상단 `‹ 내 프로필` 헤더 줄이 없다. 목업이 뒤로가기를 화면 **맨 아래**
 *    "Back" 한 줄로 옮겼고, 그래서 `my-profile-back` 은 그 줄에 붙는다
 *    (testID 는 유지 — 기존 계약을 깨지 않는다).
 * 2. 목업의 편집 버튼은 `Edit Profile` 하나인데 이 화면의 편집 동작은 다섯 가지다.
 *    그래서 그 버튼이 {@link ProfileEditSheet} 를 열고, 다섯 동작은 시트 안에 있다.
 * 3. 사진 없는 아바타는 이니셜 대신 픽셀 B 마크다 — 친구 목록 행(`friend-row`)이
 *    이미 그렇게 그리고 있어서, 같은 사람이 두 화면에서 다르게 보이면 안 된다.
 * 4. `My QR Code` 버튼(2026-10-23 요청). 내 친구 QR 을 보여주고 이미지로 공유하는
 *    `/my-qr` 로 간다. 편집과 로그아웃 사이, 로그아웃과 같은 서피스 면에 흰 글씨다 —
 *    라임 면은 주행동(편집) 하나만 둔다.
 */

export interface MyProfileScreenProps {
  onBack: () => void;
  /** `My QR Code` — 내 QR 화면(`/my-qr`)으로. */
  onOpenMyQr: () => void;
  /** 내 아바타 화면으로 이동한다. */
  onOpenCharacterMaker?: () => void;
}

/**
 * 변경이 **실제로 서버까지 갔을 때만** 뜨는 확인 토스트. 목업이 화면 위쪽에 라임
 * 체크로 그려 놓은 그것이다.
 *
 * ⚠️ 다이얼로그가 닫히는 것만으로는 성공을 알 수 없다 — 취소해도 닫히고, 값이
 * 그대로여서 서버를 부르지 않고 닫히는 길도 있다(핸들 동일값). 그래서 각
 * mutation 의 `kind === 'success'` 분기 안에서만 부른다.
 */
function showEditedToast(what: string, ko: string) {
  useToastStore.getState().show(translate(`${what} edited.`, ko), {
    variant: TOAST_VARIANT.success,
    placement: TOAST_PLACEMENT.top,
  });
}

export function MyProfileScreen({
  onBack,
  onOpenMyQr,
  onOpenCharacterMaker,
}: MyProfileScreenProps) {
  const queryClient = useQueryClient();
  const t = useT();

  const authUsername = useAuthStore((s) => s.username);
  const authNickname = useAuthStore((s) => s.nickname);
  const authHandle = useAuthStore((s) => s.handle);
  const wipeAllRoomKeys = useModuleStore((s) => s.wipeAllRoomKeys);
  const setEnabled = useModuleStore((s) => s.setEnabled);
  const setStatus = useModuleStore((s) => s.setStatus);
  const clearMediaCache = useSecretMediaCache((s) => s.clearAll);

  const meQuery = useMe();
  const changeHandle = useChangeHandle();
  const changeNickname = useChangeNickname();
  const changeBio = useChangeBio();
  const uploadImage = useUploadProfileImage();
  const deleteImage = useDeleteProfileImage();

  const [showEditSheet, setShowEditSheet] = useState(false);
  const [showSignOutDialog, setShowSignOutDialog] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [showHandleDialog, setShowHandleDialog] = useState(false);
  const [showNicknameDialog, setShowNicknameDialog] = useState(false);
  const [showBioDialog, setShowBioDialog] = useState(false);
  const [handleClientError, setHandleClientError] = useState<string | null>(null);
  // 입력 중 사전 중복확인. 조회는 **이 화면이 소유**한다 — 다이얼로그 안에 넣으면
  // 그 컴포넌트를 쓰는 다른 화면까지 QueryClientProvider 를 요구하게 된다.
  const [handleStatus, setHandleStatus] = useState<string | null>(null);
  const [nicknameClientError, setNicknameClientError] = useState<string | null>(null);
  const [bioClientError, setBioClientError] = useState<string | null>(null);
  const [imageErrorMessage, setImageErrorMessage] = useState<string | null>(null);

  const me: MeResponse | undefined = meQuery.data;
  const displayName = me?.nickname || authNickname || authUsername || '—';
  const displayHandle = me?.handle || authHandle || authUsername || 'unknown';

  const copyHandle = useCallback(() => {
    void Clipboard.setStringAsync(displayHandle).then(() =>
      useToastStore.getState().show(translate('ID copied.', '아이디를 복사했어요.'), {
        variant: TOAST_VARIANT.success,
        placement: TOAST_PLACEMENT.top,
      }),
    );
  }, [displayHandle]);
  const displayBio = me?.bio ?? '';
  const avatarUri = resolveProfileImageUri(me?.profile_image_url ?? null);

  const handleCheckTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onHandleValueChange = useCallback((next: string) => {
    setHandleClientError(null);
    setHandleStatus(null);
    if (handleCheckTimer.current !== null) clearTimeout(handleCheckTimer.current);
    const trimmed = next.trim();
    if (trimmed.length === 0) return;
    // 한 글자마다 때리면 서버를 두들긴다. 타이핑이 멈춘 뒤에만 한 번 묻는다.
    handleCheckTimer.current = setTimeout(() => {
      void checkHandleAction({ client: apiClient }, trimmed).then((res) => {
        if (res === null) return; // 판정 못 함 — 조용히 넘어간다(제출 시 409 가 진짜 방어선).
        if (res.available) setHandleStatus(translate('This ID is available.', '사용할 수 있어요.'));
        else setHandleStatus(handleCheckMessage(res));
      });
    }, 400);
  }, []);

  useEffect(() => {
    return () => {
      if (handleCheckTimer.current !== null) clearTimeout(handleCheckTimer.current);
    };
  }, []);

  const handleSubmitHandle = useCallback(
    async (raw: string) => {
      const validation = validateHandle(raw);
      if (!validation.ok) {
        setHandleClientError(validation.message);
        return;
      }
      setHandleClientError(null);
      // 동일값이면 서버도 no-op 이지만 UX 상 즉시 닫는다.
      if (validation.normalized === (me?.handle ?? '')) {
        setShowHandleDialog(false);
        return;
      }
      const outcome = await changeHandle.mutateAsync(validation.normalized);
      if (outcome.kind === 'success') {
        await useAuthStore.getState().updateProfile({ handle: outcome.response.handle });
        setShowHandleDialog(false);
        showEditedToast('ID', '아이디를 수정했어요.');
      } else if (outcome.kind === 'conflict') {
        setHandleClientError(translate('This ID is already taken.', '이미 사용 중인 아이디예요.'));
      } else {
        setHandleClientError(outcome.message);
      }
    },
    [changeHandle, me?.handle],
  );

  const handleSubmitNickname = useCallback(
    async (raw: string) => {
      const validation = validateNickname(raw);
      if (!validation.ok) {
        setNicknameClientError(validation.message);
        return;
      }
      setNicknameClientError(null);
      const outcome = await changeNickname.mutateAsync(validation.normalized);
      if (outcome.kind === 'success') {
        await useAuthStore.getState().updateProfile({ nickname: outcome.response.nickname });
        setShowNicknameDialog(false);
        showEditedToast('Name', '이름을 수정했어요.');
      } else {
        setNicknameClientError(outcome.message);
      }
    },
    [changeNickname],
  );

  const handleSubmitBio = useCallback(
    async (raw: string) => {
      const validation = validateBio(raw);
      if (!validation.ok) {
        setBioClientError(validation.message);
        return;
      }
      setBioClientError(null);
      const outcome = await changeBio.mutateAsync(validation.normalized);
      if (outcome.kind === 'success') {
        setShowBioDialog(false);
        showEditedToast('Status Message', '상태 메시지를 수정했어요.');
      } else {
        setBioClientError(outcome.message);
      }
    },
    [changeBio],
  );

  const onPickImage = useCallback(async () => {
    setImageErrorMessage(null);
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) {
      setImageErrorMessage(translate('Photo access is required.', '사진 접근 권한이 필요합니다.'));
      return;
    }
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ImagePicker.MediaTypeOptions.Images,
      quality: 0.8,
      allowsEditing: true,
      aspect: [1, 1],
    });
    if (result.canceled || !result.assets?.[0]) return;
    const asset = result.assets[0];
    const outcome = await uploadImage.mutateAsync({
      uri: asset.uri,
      mimeType: asset.mimeType ?? 'image/jpeg',
      fileName: asset.fileName ?? null,
      fileSize: asset.fileSize ?? null,
    });
    if (outcome.kind === 'success') {
      showEditedToast('Profile Photo', '프로필 사진을 바꿨어요.');
    } else {
      setImageErrorMessage(
        outcome.message ??
          translate("Couldn't upload your profile photo.", '프로필 사진 업로드에 실패했어요.'),
      );
    }
  }, [uploadImage]);

  const onDeleteImage = useCallback(async () => {
    setImageErrorMessage(null);
    const outcome = await deleteImage.mutateAsync();
    if (outcome.kind === 'success') {
      useToastStore
        .getState()
        .show(translate('Profile Photo removed.', '프로필 사진을 지웠어요.'), {
          variant: TOAST_VARIANT.success,
          placement: TOAST_PLACEMENT.top,
        });
    } else {
      setImageErrorMessage(
        outcome.message ??
          translate("Couldn't remove your profile photo.", '프로필 사진 삭제에 실패했어요.'),
      );
    }
  }, [deleteImage]);

  // 중복 선택 방지의 **동기** 빗장. 버튼의 `disabled` 는 다음 렌더에야 걸리므로,
  // 같은 tick 에 두 번 들어오는 탭은 state 로 못 막는다 — 여기서 즉시 막는다.
  const signingOutRef = useRef(false);

  const onConfirmSignOut = useCallback(async () => {
    if (signingOutRef.current) return;
    signingOutRef.current = true;
    setSigningOut(true);
    try {
      await performLogout({
        unregisterPush: () => unregisterPushToken(),
        resetModule: () => {
          wipeAllRoomKeys();
          setEnabled(false);
          setStatus(MODULE_STATUS.off);
        },
        clearQueries: () => queryClient.clear(),
        clearMediaCache: () => clearMediaCache(),
        signOut: () => useAuthStore.getState().signOut(),
      });
      // 성공하면 auth status 가 unauthenticated 로 떨어지고 `(app)/_layout` 이
      // 곧바로 `/welcome`(= Get Started 화면)으로 보낸다. 이 화면은 그 길에
      // 언마운트되므로 여기서 상태를 되돌리지 않는다 — 되돌리면 사라지는 화면에
      // "Sign Out" 라벨이 한 프레임 깜빡인다.
    } catch (err) {
      // 스펙: 실패하면 **현재 화면을 유지**한다. 창을 닫고 토스트만 띄우면 사용자는
      // 그대로 My Profile 에 있고, 다시 누를 버튼이 바로 앞에 있다.
      signingOutRef.current = false;
      setSigningOut(false);
      setShowSignOutDialog(false);
      useToastStore.getState().show(logoutErrorMessage(err), {
        variant: TOAST_VARIANT.error,
        placement: TOAST_PLACEMENT.top,
      });
    }
  }, [queryClient, wipeAllRoomKeys, setEnabled, setStatus, clearMediaCache]);

  // 시트 항목. 순서·라벨·아이콘은 목업 그대로다(Profile Photo → User Name →
  // Handle → Status Message). 사진 삭제만 목업에 없는 줄인데, 올려 둔 사진이 있을
  // 때만 맨 아래에 빨강으로 붙인다 — 없는데 띄우면 누를 수는 있는데 아무 일도 안
  // 일어나는 줄이 되고, 아예 빼면 한 번 올린 사진을 내릴 길이 앱에서 사라진다.
  const editActions: readonly ProfileEditAction[] = useMemo(() => {
    const actions: ProfileEditAction[] = [
      {
        key: 'photo',
        icon: 'camera',
        label: uploadImage.isPending
          ? t('Uploading…', '올리는 중…')
          : t('Profile Photo', '프로필 사진'),
        disabled: uploadImage.isPending,
        onPress: () => void onPickImage(),
      },
      {
        key: 'nickname',
        icon: 'userRoundPen',
        label: t('Name', '이름'),
        onPress: () => {
          setNicknameClientError(null);
          setShowNicknameDialog(true);
        },
      },
      {
        key: 'handle',
        icon: 'atSign',
        label: t('ID', '아이디'),
        onPress: () => {
          setHandleClientError(null);
          setShowHandleDialog(true);
        },
      },
      {
        key: 'bio',
        icon: 'messageSquareText',
        label: t('Status Message', '상태 메시지'),
        onPress: () => {
          setBioClientError(null);
          setShowBioDialog(true);
        },
      },
    ];
    if (me?.profile_image_url) {
      actions.push({
        key: 'photo-delete',
        icon: 'trash',
        label: deleteImage.isPending
          ? t('Removing…', '지우는 중…')
          : t('Remove Photo', '사진 지우기'),
        destructive: true,
        disabled: deleteImage.isPending,
        onPress: () => void onDeleteImage(),
      });
    }
    return actions;
  }, [
    t,
    me?.profile_image_url,
    uploadImage.isPending,
    deleteImage.isPending,
    onPickImage,
    onDeleteImage,
  ]);

  return (
    <SafeAreaView style={styles.root} edges={['top', 'bottom']}>
      <ScrollView contentContainerStyle={styles.body}>
        <Text style={styles.screenTitle}>My Profile</Text>

        {/* 아바타 자체가 사진 변경 버튼이다. 목업에 "사진 편집" 링크가 없어졌는데,
            사진을 바꿀 길이 시트 안에만 있으면 아바타를 눌러 본 사람이 아무 반응도
            못 얻는다 — 두 입구가 같은 동작으로 이어진다. */}
        <Pressable
          testID="my-profile-edit-image"
          onPress={onPickImage}
          accessibilityRole="button"
          accessibilityLabel={t('Change profile photo', '프로필 사진 변경')}
          disabled={uploadImage.isPending}
          style={styles.avatarPress}
        >
          <View testID="my-profile-avatar" style={styles.avatar}>
            {avatarUri ? (
              <Image source={{ uri: avatarUri }} style={styles.avatarImage} contentFit="cover" />
            ) : (
              <OnboardingPixelMark width={66} height={70} color={AVATAR_MARK} />
            )}
          </View>
        </Pressable>
        {uploadImage.isPending ? (
          <Text style={styles.hintText}>{t('Uploading…', '올리는 중…')}</Text>
        ) : null}
        {imageErrorMessage ? (
          <Text testID="my-profile-image-error" style={styles.errorText}>
            {imageErrorMessage}
          </Text>
        ) : null}

        <Text style={styles.displayName}>{displayName}</Text>
        {/* 고유번호는 **남에게 불러 주는 값**이다(친구추가가 이걸로 된다). 눌러서 복사할
            수 있어야 한다 — 안 그러면 화면을 보며 손으로 옮겨 적게 되고, 소문자·숫자·
            마침표·언더스코어가 섞여 있어 오타가 잘 난다. `@` 는 빼고 복사한다:
            친구추가 입력은 `@` 를 벗겨서 보내므로 붙여 봐야 다시 지워진다.
            목업의 `@{handle}` 은 맨 글자지만 ⧉ 는 남겼다 — 이 글자가 눌린다는 걸
            알리는 유일한 표시라, 빼면 복사 기능이 화면에서 사라진 것과 같다. */}
        <Pressable
          testID="my-profile-copy-handle"
          onPress={copyHandle}
          accessibilityRole="button"
          accessibilityLabel={t(`Copy ID ${displayHandle}`, `고유번호 ${displayHandle} 복사`)}
          hitSlop={8}
        >
          <Text style={styles.handle}>
            @{displayHandle} <Text style={styles.copyGlyph}>⧉</Text>
          </Text>
        </Pressable>

        <Text testID="my-profile-bio" style={[styles.bio, displayBio ? null : styles.bioEmpty]}>
          {displayBio || t('No Status Message', '상태 메시지 없음')}
        </Text>

        {meQuery.isError ? (
          <Text style={styles.errorText}>
            {t("Couldn't load your profile.", '프로필을 불러올 수 없어요.')}
          </Text>
        ) : null}

        <View style={styles.actions}>
          <Pressable
            testID="my-profile-edit"
            accessibilityRole="button"
            onPress={() => setShowEditSheet(true)}
            style={[styles.cta, styles.ctaPrimary]}
          >
            <Text style={styles.ctaPrimaryText}>{t('Edit Profile', '프로필 수정')}</Text>
          </Pressable>
          <View testID="my-profile-avatar-qr-row" style={styles.secondaryRow}>
            {onOpenCharacterMaker ? (
              <Pressable
                testID="my-profile-character"
                accessibilityRole="button"
                onPress={onOpenCharacterMaker}
                style={[styles.cta, styles.ctaSurface, styles.rowCta]}
              >
                <Text style={styles.ctaSurfaceText}>{t('My Avatar', '내 아바타')}</Text>
              </Pressable>
            ) : null}
            <Pressable
              testID="my-profile-my-qr"
              accessibilityRole="button"
              onPress={onOpenMyQr}
              style={[styles.cta, styles.ctaSurface, styles.rowCta]}
            >
              <Text style={styles.ctaSurfaceText}>{t('My QR Code', '내 QR')}</Text>
            </Pressable>
          </View>
          <Pressable
            testID="my-profile-logout"
            accessibilityRole="button"
            onPress={() => setShowSignOutDialog(true)}
            style={[styles.cta, styles.ctaSurface]}
          >
            <Text style={styles.ctaDangerText}>{t('Sign Out', '로그아웃')}</Text>
          </Pressable>
          <Pressable
            testID="my-profile-back"
            accessibilityRole="button"
            onPress={onBack}
            style={styles.backLink}
          >
            <Text style={styles.backLinkText}>{t('Back', '뒤로가기')}</Text>
          </Pressable>
        </View>
      </ScrollView>

      <ProfileEditSheet
        visible={showEditSheet}
        actions={editActions}
        onClose={() => setShowEditSheet(false)}
      />

      <SignOutDialog
        visible={showSignOutDialog}
        isPending={signingOut}
        onConfirm={() => void onConfirmSignOut()}
        onDismiss={() => setShowSignOutDialog(false)}
      />

      <ChangeValueDialog
        testID="dialog-nickname"
        visible={showNicknameDialog}
        title="Edit Name"
        fieldLabel={t('Name', '이름')}
        initialValue={me?.nickname ?? authNickname ?? ''}
        placeholder={t('Enter your name', '이름을 입력하세요')}
        helperText={t(`Up to ${NICKNAME_MAX_LEN} characters`, `최대 ${NICKNAME_MAX_LEN}자`)}
        maxLength={NICKNAME_MAX_LEN}
        errorMessage={nicknameClientError}
        isSaving={changeNickname.isPending}
        onConfirm={handleSubmitNickname}
        onDismiss={() => {
          setShowNicknameDialog(false);
          setNicknameClientError(null);
        }}
      />
      <ChangeValueDialog
        testID="dialog-handle"
        visible={showHandleDialog}
        title="Edit ID"
        fieldLabel={t('ID', '아이디')}
        initialValue={me?.handle ?? authHandle ?? ''}
        placeholder={t('Enter your ID', '아이디를 입력하세요')}
        helperText={t(
          'Lowercase letters, numbers, . and _ — 1 to 30 characters',
          '영문 소문자, 숫자, . 과 _ — 1~30자',
        )}
        maxLength={30}
        autoCapitalize="none"
        errorMessage={handleClientError}
        statusText={handleStatus}
        onValueChange={onHandleValueChange}
        isSaving={changeHandle.isPending}
        onConfirm={handleSubmitHandle}
        onDismiss={() => {
          setShowHandleDialog(false);
          setHandleClientError(null);
          setHandleStatus(null);
        }}
      />
      <ChangeValueDialog
        testID="dialog-bio"
        visible={showBioDialog}
        title="Edit Status Message"
        fieldLabel={t('Status Message', '상태 메시지')}
        initialValue={me?.bio ?? ''}
        placeholder={t('Enter your status message', '상태 메시지를 입력하세요')}
        maxLength={BIO_MAX_LEN}
        multiline
        errorMessage={bioClientError}
        isSaving={changeBio.isPending}
        onConfirm={handleSubmitBio}
        onDismiss={() => {
          setShowBioDialog(false);
          setBioClientError(null);
        }}
      />
    </SafeAreaView>
  );
}

/** 목업 실측 150pt. 반경 12 는 2026-10-16 사용자 지시(예전 20 = 친구 행 아바타 비율). */
const AVATAR_SIZE = 150;
const AVATAR_RADIUS = 12;
/** 사진 없을 때의 픽셀 B 색 — 친구 탭 히어로 마크(`HERO_MARK`)와 같은 값. */
const AVATAR_MARK = dsColor.neutral.n600;
/** Sign Out / 파괴적 문구 빨강 — 이미 검정 화면에서 쓰이는 값이다(새 색 아님). */
const DANGER = dsColor.accent.red.a500;

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: redesignColors.background },
  body: {
    flexGrow: 1,
    paddingHorizontal: redesignLayout.screenPaddingX,
    paddingTop: 8,
    paddingBottom: 28,
    alignItems: 'center',
  },
  // 목업의 타이틀은 화면 왼쪽 끝에 붙어 있다. 가운데 정렬된 부모(body) 안이라
  // alignSelf 로 왼쪽에 못 박고, 폭을 100% 로 줘야 줄바꿈 기준이 화면 폭이 된다.
  screenTitle: {
    ...redesignType.displayHero,
    color: redesignColors.onDarkAccent,
    alignSelf: 'stretch',
  },
  avatarPress: { marginTop: 44 },
  avatar: {
    width: AVATAR_SIZE,
    height: AVATAR_SIZE,
    borderRadius: AVATAR_RADIUS,
    backgroundColor: redesignColors.surface,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  avatarImage: { width: AVATAR_SIZE, height: AVATAR_SIZE },
  displayName: {
    marginTop: 26,
    color: redesignColors.onDarkPrimary,
    fontSize: 20,
    fontFamily: fontFamily.bold,
  },
  handle: {
    marginTop: 8,
    color: redesignColors.onDarkSecondary,
    fontSize: 15,
    fontFamily: fontFamily.regular,
  },
  copyGlyph: { fontSize: 13 },
  bio: {
    marginTop: 26,
    color: redesignColors.onDarkPrimary,
    fontSize: 15,
    lineHeight: 24,
    fontFamily: fontFamily.regular,
    textAlign: 'center',
  },
  bioEmpty: { color: redesignColors.onDarkSecondary },
  hintText: {
    marginTop: 12,
    color: redesignColors.onDarkSecondary,
    fontSize: 13,
    fontFamily: fontFamily.medium,
  },
  errorText: { marginTop: 12, color: DANGER, fontSize: 13, fontFamily: fontFamily.medium },
  // 버튼 묶음은 항상 화면 아래쪽에 눌린다 — 상태메시지가 한 줄이든 다섯 줄이든
  // Edit Profile 이 같은 자리에 있어야 한다. body 의 flexGrow 와 짝이다.
  actions: { alignSelf: 'stretch', marginTop: 'auto', paddingTop: 40 },
  // 라운드 4 = 이 앱의 정본 CTA 반경(auth-primary-button.tsx). 로그인·회원가입
  // 버튼과 같은 모양으로 맞춘다.
  cta: {
    height: redesignLayout.ctaHeight,
    borderRadius: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryRow: { flexDirection: 'row', gap: 12 },
  rowCta: { flex: 1 },
  ctaPrimary: { backgroundColor: redesignColors.ctaBackground },
  ctaSurface: { backgroundColor: redesignColors.surface, marginTop: 12 },
  ctaPrimaryText: { ...redesignType.ctaLabel, color: redesignColors.ctaText },
  ctaSurfaceText: { ...redesignType.ctaLabel, color: redesignColors.onDarkPrimary },
  ctaDangerText: { ...redesignType.ctaLabel, color: DANGER },
  backLink: { marginTop: 20, paddingVertical: 8, alignItems: 'center' },
  backLinkText: { ...redesignType.label, color: redesignColors.onDarkPrimary },
});
