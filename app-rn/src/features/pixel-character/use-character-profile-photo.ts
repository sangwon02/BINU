import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Alert } from 'react-native';

import {
  profileKeys,
  useDeleteProfileImage,
  useMe,
  useUploadProfileImage,
} from '@/api/hooks/useProfile';
import type { MeResponse } from '@/api/schemas/profile';
import { TOAST_PLACEMENT, TOAST_VARIANT, useToastStore } from '@/components/toast';
import { useT } from '@/features/i18n/language-store';
import { resolveProfileImageUri } from '@/features/profile/profile-utils';
import { useAuthStore } from '@/store/auth-store';

import {
  commitPendingBackup,
  deletePhotoBackup,
  discardPendingBackup,
  downloadPendingBackup,
  hasPhotoBackup,
  PHOTO_BACKUP_MIME,
  photoBackupUri,
  removeFile,
  writeCharacterPng,
} from './character-photo-files';
import type { PixelRecipe } from './pixel-recipe';
import {
  characterStorageGeneration,
  loadCharacterPhotoUrl,
  loadOriginalPhoto,
  loadPendingCharacterPhoto,
  saveCharacterPhotoUrl,
  saveOriginalPhoto,
  savePendingCharacterPhoto,
  type PendingCharacterPhoto,
} from './pixel-storage';

/** 사진 교체 중에는 조합 변경과 저장도 함께 막는다. */
export function useCharacterProfilePhoto(
  owner: string,
  recipe: PixelRecipe,
  persist: (recipe: PixelRecipe) => void,
) {
  const t = useT();
  const queryClient = useQueryClient();
  const meQuery = useMe();
  const upload = useUploadProfileImage();
  const deleteImage = useDeleteProfileImage();
  const [busy, setBusy] = useState(false);
  const [pendingValue, setPendingValue] = useState<boolean | null>(null);
  const [, refresh] = useState(0);
  const recipeRef = useRef(recipe);
  useEffect(() => {
    recipeRef.current = recipe;
  }, [recipe]);
  const busyRef = useRef(false);
  const mounted = useRef(true);
  const [generation] = useState(characterStorageGeneration);
  const active = () =>
    generation === characterStorageGeneration() && useAuthStore.getState().username === owner;
  const notify = () => {
    if (mounted.current) refresh((n) => n + 1);
  };
  const currentUrl = meQuery.data?.profile_image_url ?? null;
  const recordedUrl = loadCharacterPhotoUrl(owner);
  const on = !!recordedUrl && currentUrl === recordedUrl;
  const uncertain = loadPendingCharacterPhoto(owner) !== null;
  const blocked =
    busy ||
    upload.isPending ||
    deleteImage.isPending ||
    meQuery.data === undefined ||
    meQuery.isFetching ||
    uncertain;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const setProfileUrl = (url: string | null) => {
    queryClient.setQueryData<MeResponse>(profileKeys.me(), (me) => {
      const current = me ?? meQuery.data;
      return current ? { ...current, profile_image_url: url } : me;
    });
    notify();
  };

  const finishUpload = async (pending: PendingCharacterPhoto, url: string | null) => {
    if (!active()) return;
    saveCharacterPhotoUrl(owner, url);
    if (pending.replacesOriginal) {
      saveOriginalPhoto(owner, { url: pending.originalUrl });
      if (pending.backupUri) {
        if (!(await commitPendingBackup(owner, pending.backupUri))) return;
      } else {
        await deletePhotoBackup(owner);
      }
    }
    if (active()) savePendingCharacterPhoto(owner, null);
    notify();
  };

  // 응답을 잃은 아바타를 원본으로 보관하지 않게 서버부터 확인한다.
  const reconcile = async (): Promise<boolean> => {
    const pending = loadPendingCharacterPhoto(owner);
    if (!pending) return true;
    try {
      const result = await meQuery.refetch();
      if (!result.isSuccess || !result.data || !active()) return false;
      const url = result.data.profile_image_url ?? null;
      if (url === pending.previousUrl) {
        if (pending.backupUri) await discardPendingBackup(pending.backupUri);
        if (active()) savePendingCharacterPhoto(owner, null);
      } else {
        await finishUpload(pending, url);
      }
      setProfileUrl(url);
      return !loadPendingCharacterPhoto(owner);
    } catch {
      return false;
    }
  };

  const withBusy = async (value: boolean, job: () => Promise<void>) => {
    if (busyRef.current || !active()) return;
    busyRef.current = true;
    setBusy(true);
    setPendingValue(value);
    try {
      await job();
    } finally {
      busyRef.current = false;
      if (mounted.current) {
        setBusy(false);
        setPendingValue(null);
      }
    }
  };

  const showFailure = (message: string, retry: () => void) => {
    if (!mounted.current || !active()) return;
    Alert.alert(t("Couldn't change your avatar photo", '아바타 사진을 바꾸지 못했어요'), message, [
      { text: t('Close', '닫기'), style: 'cancel' },
      { text: t('Try Again', '다시 시도'), onPress: retry },
    ]);
  };
  const fallback = t("Couldn't upload your avatar.", '아바타 업로드에 실패했어요.');
  const unresolved = t(
    "Couldn't verify your avatar photo. Please try again.",
    '아바타 사진을 확인하지 못했어요. 다시 시도해 주세요.',
  );
  const toast = (message: string) => {
    if (mounted.current && active())
      useToastStore.getState().show(message, {
        variant: TOAST_VARIANT.success,
        placement: TOAST_PLACEMENT.top,
      });
  };

  const uploadAvatar = async (target: PixelRecipe, pending: PendingCharacterPhoto) => {
    let uri: string | null = null;
    try {
      const png = await writeCharacterPng(target);
      uri = png.uri;
      if (!active()) return;
      // 앱을 닫아도 업로드 결과를 확인할 수 있게 먼저 기록한다.
      savePendingCharacterPhoto(owner, pending);
      const outcome = await upload.mutateAsync({
        uri,
        mimeType: 'image/png',
        fileName: 'binu-avatar.png',
        fileSize: png.size,
      });
      if (!active()) return;
      if (outcome.kind === 'invalid') {
        savePendingCharacterPhoto(owner, null);
      }
      if (outcome.kind !== 'success') throw new Error(outcome.message);
      await finishUpload(pending, outcome.response.profile_image_url ?? null);
      if (!active()) return;
      setProfileUrl(outcome.response.profile_image_url ?? null);
      persist(target);
      toast(t('Avatar saved.', '아바타를 저장했어요.'));
    } catch (error) {
      if (!active()) return;
      if (loadPendingCharacterPhoto(owner)) {
        const resolved = await reconcile();
        const url = queryClient.getQueryData<MeResponse>(profileKeys.me())?.profile_image_url;
        if (
          active() &&
          resolved &&
          url &&
          url !== pending.previousUrl &&
          url === loadCharacterPhotoUrl(owner)
        ) {
          persist(target);
        }
      } else if (pending.backupUri) await discardPendingBackup(pending.backupUri);
      showFailure(error instanceof Error ? error.message : fallback, () =>
        toggle(true, recipeRef.current),
      );
    } finally {
      if (uri) await removeFile(uri);
    }
  };

  const allowWithoutBackup = () =>
    new Promise<boolean>((resolve) => {
      Alert.alert(
        t('Replace with your avatar?', '아바타로 바꿀까요?'),
        t(
          "We couldn't keep a copy of your current photo, so you won't be able to restore it.",
          '지금 사진을 보관하지 못해서 나중에 되돌릴 수 없어요.',
        ),
        [
          { text: t('Cancel', '취소'), style: 'cancel', onPress: () => resolve(false) },
          {
            text: t('Replace Anyway', '그래도 바꾸기'),
            style: 'destructive',
            onPress: () => resolve(true),
          },
        ],
        { cancelable: false },
      );
    });

  const turnOn = async (target: PixelRecipe) => {
    if (!(await reconcile())) {
      showFailure(unresolved, () => toggle(true, recipeRef.current));
      return;
    }
    // 확인 중 갱신된 캐시를 기준으로 원본을 고른다.
    const current = queryClient.getQueryData<MeResponse>(profileKeys.me()) ?? meQuery.data;
    const url = current?.profile_image_url ?? null;
    const replacesOriginal = !url || url !== loadCharacterPhotoUrl(owner);
    const imageUri = resolveProfileImageUri(url);
    const backupUri =
      replacesOriginal && imageUri ? await downloadPendingBackup(owner, imageUri) : null;
    if (!mounted.current || !active()) {
      if (backupUri) await discardPendingBackup(backupUri);
      return;
    }
    if (replacesOriginal && imageUri && !backupUri && !(await allowWithoutBackup())) return;
    if (!mounted.current || !active()) return;
    await uploadAvatar(target, {
      previousUrl: url,
      replacesOriginal,
      originalUrl: replacesOriginal ? url : null,
      backupUri,
    });
  };

  const turnOff = async () => {
    if (!(await reconcile())) {
      showFailure(unresolved, () => toggle(false, recipeRef.current));
      return;
    }
    const original = loadOriginalPhoto(owner);
    const hasBackup = original?.url !== null && (await hasPhotoBackup(owner));
    if (!active()) return;
    if (!hasBackup && original?.url !== null) {
      Alert.alert(
        t('Previous photo unavailable', '이전 사진이 없어요'),
        t('Your previous photo is not on this device.', '이전 사진이 이 기기에 없어요.'),
      );
      return;
    }
    try {
      const outcome = hasBackup
        ? await upload.mutateAsync({
            uri: photoBackupUri(owner),
            mimeType: PHOTO_BACKUP_MIME,
            fileName: 'profile-photo-backup.jpg',
          })
        : await deleteImage.mutateAsync();
      if (!active()) return;
      if (outcome.kind !== 'success') throw new Error(outcome.message);
      saveCharacterPhotoUrl(owner, null);
      saveOriginalPhoto(owner, null);
      await deletePhotoBackup(owner);
      if (!active()) return;
      setProfileUrl(outcome.response.profile_image_url ?? null);
      toast(t('Avatar profile photo turned off.', '아바타 프로필 사진을 껐어요.'));
    } catch (error) {
      showFailure(error instanceof Error ? error.message : fallback, () =>
        toggle(false, recipeRef.current),
      );
    }
  };

  const toggle = (value: boolean, target: PixelRecipe) => {
    void withBusy(value, () => (value ? turnOn(target) : turnOff()));
  };

  const recover = () =>
    void withBusy(true, async () => {
      if (!(await reconcile())) showFailure(unresolved, recover);
    });

  // 다시 들어와도 미확인 업로드부터 정리한다.
  useEffect(() => {
    if (loadPendingCharacterPhoto(owner)) recover();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [owner]);

  return {
    busy: busy || upload.isPending || deleteImage.isPending,
    isBusy: () => busyRef.current || upload.isPending || deleteImage.isPending,
    on,
    profileError: meQuery.isError && meQuery.data === undefined,
    value: pendingValue ?? (uncertain ? true : on),
    blocked,
    toggle,
    save: (target: PixelRecipe) => {
      if (busyRef.current || upload.isPending || deleteImage.isPending) return;
      if (on || uncertain) toggle(true, target);
      else {
        persist(target);
        toast(t('Avatar saved.', '아바타를 저장했어요.'));
      }
    },
  };
}
