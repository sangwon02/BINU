import { useCallback, useMemo, useState } from 'react';
import { Alert, Linking } from 'react-native';

import { translate, useT } from '@/features/i18n/language-store';
import {
  CameraPermissionDenied,
  pickNormalCameraPhoto,
  pickNormalDocuments,
  pickNormalImages,
  pickNormalVideo,
  readPickedDocument,
  readPickedImage,
  type PickedFile,
} from '@/features/media/normal-media-picker';

import {
  contactCardBodyFrom,
  attachFailedTitle,
  cannotPickText,
  confirmAttachSend,
  runAttachCard,
  runAttachImages,
  runAttachPick,
} from './attach-actions-model';
import {
  MEDIA_ALBUM_KIND,
  MEDIA_ALBUM_MAX,
  newMediaAlbumId,
  type MediaAlbumTag,
} from './media-album';
import { pickContact } from './contact-picker';
import type { AttachOption } from './components/attach-sheet';
import { playSendSound } from './send-sound';

export interface AttachActionsDeps {
  /** 비밀방에서만 지원 형식을 DRM으로 검사한다. 일반방은 기존 첨부 경로다. */
  protectWithDrm?: boolean;
  /** 시스템 고르기 화면이 떠 있는 동안 새 비밀방이 잠기지 않게 잡아 둔다. 놓는 함수를 돌려준다. */
  beginPickerLease?: () => () => void;
  /**
   * 봉인 · 업로드 · 전송 — 스레드의 기존 미디어 경로를 그대로 받는다.
   *
   * `album` 은 사진을 여러 장 골랐을 때만 온다. 그때는 실패를 알림 대신 **throw** 해야
   * 한다 — 묶음 전송이 실패를 모아 한 번만 알린다(`runAttachImages`).
   */
  sendPickedFile: (picked: PickedFile, album?: MediaAlbumTag) => Promise<void>;
  /** 카드(연락처 · 비밀채팅 바로가기)는 본문 텍스트로 나간다. */
  sendBody: (body: string) => Promise<void>;
  /**
   * 동영상 전용 경로(선택). 넘기면 '동영상' 항목이 이걸 쓴다 — 큰 파일은 청크
   * 암호화·업로드로 가야 해서 기존 인라인 픽업과 흐름이 다르기 때문이다. 안 넘기면
   * 기존 인라인 픽업 그대로다(다른 스레드들은 손대지 않는다).
   */
  sendVideo?: () => Promise<void>;
  /** 친구 공유 — 친구 선택 모달을 여는 것까지만. 전송은 모달이 담당. */
  onOpenFriendCard?: () => void;
  /** 채팅 게임(점수 도전) 열기. 안 주면 항목이 없다 — 일반 1:1 · 단톡만 넘긴다. */
  onOpenGame?: () => void;
  /**
   * 비밀채팅 바로가기 카드 본문을 만든다(취소·실패는 null → 전송 안 함).
   *
   * 안 넘기면 항목 자체를 **숨긴다**. 이 카드는 "보낸 사람이 방장인 비밀방" 을 가리켜야
   * 하는데, 그 방을 확보하려면 1:1 상대와 모듈이 필요하다 — 그걸 못 하는 화면(비밀방
   * 안 · 단톡방)에서 항목만 띄우면 눌러도 갈 곳 없는 카드가 나간다. 예전엔 boolean
   * 스위치였는데, 켜 놓고 만드는 쪽을 안 넘기는 실수를 타입으로 막는다.
   */
  buildSecretShortcutBody?: () => Promise<string | null>;
}

/**
 * 카톡식 첨부 메뉴 — 사진 · 카메라 · 동영상 · 문서 · 연락처 · 친구 공유 · 비밀채팅 바로가기.
 *
 * 이 목록은 원래 레거시 스레드(`normal-e2e-chat-thread`)에만 있었고, Signal 스택으로
 * 컷오버한 라이브 스레드 4종은 '+' 버튼이 **사진 하나**만 열었다. 네 파일에 같은 메뉴를
 * 복붙하면 옵션이 하나씩 어긋나기 시작한다(실제로 레거시 3개 스레드가 이미 조금씩
 * 다르다). 한 곳에 두고 스레드는 전송 함수만 넘긴다.
 *
 * 흐름 자체(취소 처리 · 오류 알림 · 카드는 텍스트 경로)는 `attach-actions-model` 의
 * 순수 함수가 들고 있다 — 여기서는 시트 열림 상태와 옵션 목록만 조립한다.
 */
/**
 * 카메라 권한 거부는 '파일을 선택할 수 없습니다' 로 뭉개지 않는다 — 한 번 거부하면
 * 시스템이 다시 묻지 않아서, 설정으로 가는 길을 알려 주지 않으면 버튼이 영영 죽는다.
 */
async function pickCameraOrExplain() {
  try {
    return await pickNormalCameraPhoto();
  } catch (error) {
    if (!(error instanceof CameraPermissionDenied)) throw error;
    Alert.alert(
      translate('Camera Access Needed', '카메라 권한 필요'),
      translate(
        'To take and send photos, allow camera access in Settings.',
        '사진을 찍어 보내려면 설정에서 카메라 접근을 허용해 주세요.',
      ),
      [
        { text: translate('Cancel', '취소'), style: 'cancel' },
        {
          text: translate('Open Settings', '설정 열기'),
          onPress: () => void Linking.openSettings(),
        },
      ],
    );
    return null;
  }
}

/**
 * 고른 파일을 실제로 보내기 시작할 때 보내기 효과음을 **한 번** 낸다 — 사진 열 장을 한 번에 골라도
 * 한 번이다. 취소하거나 읽기에서 막혀(DRM · 크기) 보내지 않으면 울리지 않는다.
 * 누를 때마다 새로 감싼다(한 번 고르기 = 한 번). 보내기를 **먼저** 시작하고 소리는 그 뒤에 낸다.
 */
export function withSendSoundOnce<A extends unknown[]>(
  send: (...args: A) => Promise<void>,
): (...args: A) => Promise<void> {
  let played = false;
  return (...args: A) => {
    const sending = send(...args);
    if (!played) {
      played = true;
      playSendSound();
    }
    return sending;
  };
}

export function useAttachActions(deps: AttachActionsDeps): {
  attachOpen: boolean;
  openAttach: () => void;
  closeAttach: () => void;
  attachOptions: AttachOption[];
  /**
   * 첨부 한 번(고르기 · 읽기 · 보내기)이 끝나지 않았다. 여러 장을 보낼 때 장 사이에는 업로드 상태가
   * 잠깐 내려가서 `attachBusy` 만으로는 진행 중인지 알 수 없다.
   */
  attachRunning: boolean;
} {
  const [attachOpen, setAttachOpen] = useState(false);
  const [runningCount, setRunningCount] = useState(0);
  const t = useT();
  const {
    sendPickedFile,
    sendBody,
    sendVideo,
    onOpenFriendCard,
    onOpenGame,
    buildSecretShortcutBody,
    protectWithDrm = false,
    beginPickerLease,
  } = deps;

  const track = useCallback(
    (run: Promise<void>) => {
      const release = beginPickerLease?.();
      setRunningCount((count) => count + 1);
      void run.finally(() => {
        release?.();
        setRunningCount((count) => count - 1);
      });
    },
    [beginPickerLease],
  );

  const cardAndSend = useCallback(
    (build: () => Promise<string | null>) => {
      setAttachOpen(false);
      void runAttachCard({ build, send: sendBody, alert: Alert.alert });
    },
    [sendBody],
  );

  const attachOptions = useMemo<AttachOption[]>(() => {
    // `icon` 은 이모지 문자열이 아니라 아이콘 이름이다(2026-08 리디자인). 이모지는
    // 기기마다 글리프·색·폭이 달라 검정+라임 톤에서 혼자 튀었다. 'Photos' 는 카메라가
    // 아니라 **라이브러리**를 여니까 camera 가 아니라 image 를 쓴다 — 촬영으로 오해할
    // 아이콘을 달면 안 된다.
    //
    // 라벨이 영어인 것은 2026-08 "채팅 파일 추가" 목업이 그렇게 찍혀 있어서다
    // (친구 탭 · 프로필 리디자인과 같은 규칙). 목업의 문구를 글자 그대로 쓴다 —
    // 예전 '문서 (HWP·Word)' 처럼 형식을 덧붙이면 목업과 갈린다.
    const options: AttachOption[] = [
      {
        // 바로 찍어 보내기. 찍은 한 장은 앨범 사진 한 장과 같은 길(runAttachImages)로
        // 나간다 — 읽기 · DRM · 크기 검사 · 미리보기를 따로 두지 않는다.
        key: 'camera',
        icon: 'camera',
        label: t('Camera', '카메라'),
        onPress: () => {
          setAttachOpen(false);
          track(
            runAttachImages({
              pick: pickCameraOrExplain,
              read: (asset) => readPickedImage(asset, protectWithDrm),
              send: withSendSoundOnce(sendPickedFile),
              newAlbumId: newMediaAlbumId,
              alert: Alert.alert,
              // 찍은 사진도 보내기 전에 한 번 묻는다(2026-11-07 · 첨부 전송 확인).
              confirm: confirmAttachSend(MEDIA_ALBUM_KIND.photo),
            }),
          );
        },
      },
      {
        key: 'photo',
        icon: 'photoImage',
        label: t('Photos', '사진'),
        onPress: () => {
          setAttachOpen(false);
          track(
            runAttachImages({
              pick: () => pickNormalImages(MEDIA_ALBUM_MAX),
              read: (asset) => readPickedImage(asset, protectWithDrm),
              send: withSendSoundOnce(sendPickedFile),
              newAlbumId: newMediaAlbumId,
              alert: Alert.alert,
              confirm: confirmAttachSend(MEDIA_ALBUM_KIND.photo),
            }),
          );
        },
      },
      {
        key: 'video',
        icon: 'videoCamera',
        label: t('Videos', '동영상'),
        onPress: () => {
          setAttachOpen(false);
          track(
            sendVideo
              ? // 고르기가 실패하면(복사 공간 부족 · 내려받지 못한 영상) 고른 것 전체가 안 간다 — 조용히 끝내지 않는다.
                sendVideo().catch(() => Alert.alert(attachFailedTitle(), cannotPickText()))
              : runAttachPick({
                  pick: pickNormalVideo,
                  send: withSendSoundOnce(sendPickedFile),
                  alert: Alert.alert,
                  confirm: confirmAttachSend(MEDIA_ALBUM_KIND.video),
                }),
          );
        },
      },
      {
        key: 'document',
        icon: 'documentFiles',
        label: t('Files', '파일'),
        // 파일도 사진처럼 여러 개를 골라 한 묶음으로 보낸다(2026-11-07). 읽기 · DRM · 크기 검사는
        // 보낼 차례가 된 파일만 한다 — 열 개를 한꺼번에 메모리에 올리지 않는다.
        onPress: () => {
          setAttachOpen(false);
          track(
            runAttachImages({
              pick: () => pickNormalDocuments(MEDIA_ALBUM_MAX),
              read: (asset) => readPickedDocument(asset, protectWithDrm),
              send: withSendSoundOnce(sendPickedFile),
              newAlbumId: newMediaAlbumId,
              alert: Alert.alert,
              kind: MEDIA_ALBUM_KIND.file,
              confirm: confirmAttachSend(MEDIA_ALBUM_KIND.file),
            }),
          );
        },
      },
      {
        key: 'contact',
        icon: 'messageSquareMore',
        label: t('Contacts', '연락처'),
        onPress: () => cardAndSend(async () => contactCardBodyFrom(await pickContact())),
      },
    ];
    if (onOpenFriendCard) {
      options.push({
        key: 'friend',
        icon: 'usersRound',
        label: t('Share Friend', '친구 공유'),
        onPress: () => {
          setAttachOpen(false);
          onOpenFriendCard();
        },
      });
    }
    if (onOpenGame) {
      options.push({
        // 친구와 점수 도전 — 게임을 하고 도전장을 보낸다(`features/games`).
        key: 'game',
        icon: 'dices',
        label: t('Game', '게임'),
        onPress: () => {
          setAttachOpen(false);
          onOpenGame();
        },
      });
    }
    if (buildSecretShortcutBody) {
      options.push({
        key: 'secret-shortcut',
        icon: 'lock',
        // ⚠️ 이 항목은 **목업 밖**이다(목업은 Photos~Share Friend 다섯 줄뿐). 기능은
        // 남겨야 해서 목업의 말투(영어 · 동사구)만 따라 임시로 붙인 문구다. 비밀방을
        // 가리키는 말은 `chat-preview-sheet` 의 'Secret Chat' 으로 통일했다 —
        // 목업에 이 줄이 찍히면 그때 정본 문구로 바꿔라.
        label: t('Share Secret Chat', '비밀 채팅 공유'),
        onPress: () => cardAndSend(buildSecretShortcutBody),
      });
    }
    return options;
  }, [
    cardAndSend,
    sendVideo,
    sendPickedFile,
    onOpenFriendCard,
    buildSecretShortcutBody,
    protectWithDrm,
    t,
    track,
  ]);

  return {
    attachOpen,
    openAttach: () => setAttachOpen(true),
    closeAttach: () => setAttachOpen(false),
    attachOptions,
    attachRunning: runningCount > 0,
  };
}
