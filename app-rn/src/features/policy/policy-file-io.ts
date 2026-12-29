import * as DocumentPicker from 'expo-document-picker';
import {
  cacheDirectory,
  deleteAsync,
  EncodingType,
  readAsStringAsync,
  writeAsStringAsync,
} from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';

import { POLICY_PRESETS } from './presets/presets';
import type { PresetJob } from './types';

/**
 * 보안 파일 고르기 · 예시 파일 내보내기.
 *
 * 고를 때는 `*\/*` 로 열고 확장자로 거른다 — .md 의 MIME 은 기기마다 달라(text/markdown ·
 * text/x-markdown · application/octet-stream …) MIME 으로 거르면 멀쩡한 파일이 안 보인다.
 * 앱 캐시에 복사된 사본은 읽은 뒤 늘 지운다(원본 파일을 기기에 남기지 않는다). 사용자 파일 앱의
 * 원본은 우리가 지울 수 없다.
 *
 * 여기서 막는 것은 셋뿐이다 — 확장자(.md · .txt), 크기(200KB), UTF-8 로 읽을 수 없는 글. 나머지는 파서가 너그럽게
 * 읽는다.
 */

export const POLICY_FILE_ERROR_KIND = { type: 'type', size: 'size', read: 'read' } as const;
export type PolicyFileErrorKind =
  (typeof POLICY_FILE_ERROR_KIND)[keyof typeof POLICY_FILE_ERROR_KIND];

const MESSAGES: Readonly<Record<PolicyFileErrorKind, string>> = {
  type: '.md · .txt 파일만 올릴 수 있어요.',
  size: '파일이 200KB보다 커요.',
  read: '파일을 읽지 못했어요.',
};

export class PolicyFileError extends Error {
  readonly kind: PolicyFileErrorKind;
  /** 고른 파일 이름 — 화면이 "가져오지 못했어요" 아래에 보인다. */
  readonly fileName: string | null;
  constructor(kind: PolicyFileErrorKind, fileName: string | null = null) {
    super(MESSAGES[kind]);
    this.name = 'PolicyFileError';
    this.kind = kind;
    this.fileName = fileName;
  }
}

/** 200KB + BOM 3바이트 — 정확한 한도는 읽은 뒤 파서가 잰다. 여기서는 큰 파일을 읽기 전에 거른다. */
const MAX_PICK_BYTES = 200 * 1024 + 3;
const ALLOWED_NAME = /\.(md|txt)$/i;

export interface PickedPolicyFile {
  fileName: string;
  text: string;
}

/** 파일을 골라 글로 읽는다. 고르지 않으면 null, 못 쓰는 파일이면 {@link PolicyFileError}. */
export async function pickPolicyFile(): Promise<PickedPolicyFile | null> {
  const result = await DocumentPicker.getDocumentAsync({
    type: '*/*',
    copyToCacheDirectory: true,
    multiple: false,
  });
  if (result.canceled || result.assets.length === 0) return null;
  const asset = result.assets[0];
  const fileName = asset.name ?? null;
  try {
    if (!ALLOWED_NAME.test(fileName ?? '')) throw new PolicyFileError('type', fileName);
    if (typeof asset.size === 'number' && asset.size > MAX_PICK_BYTES) {
      throw new PolicyFileError('size', fileName);
    }
    let text: string;
    try {
      text = await readAsStringAsync(asset.uri, { encoding: EncodingType.UTF8 });
    } catch {
      throw new PolicyFileError('read', fileName);
    }
    // UTF-8 이 아닌 글(메모장의 ANSI · CP949 등)은 깨진 글자(U+FFFD)로 바뀌어 온다 — 읽지 못한 것으로 본다.
    if (text.includes('\ufffd')) throw new PolicyFileError('read', fileName);
    return { fileName: asset.name, text };
  } finally {
    await deleteAsync(asset.uri, { idempotent: true }).catch(() => undefined);
  }
}

/**
 * 예시 파일을 OS 공유 창으로 내보낸다(고쳐서 다시 올리라고). `share-my-qr.ts` 와 같은 순서.
 * 캐시 파일은 지우지 않는다 — 받는 앱이 다 읽기 전에 공유 결과가 돌아올 수 있고, 담긴 것은 앱에
 * 이미 든 예시 글뿐이다.
 *
 * @returns 이 기기에서 공유를 쓸 수 없으면 false. 쓰기 · 공유 실패는 던진다.
 */
export async function sharePresetFile(job: PresetJob, dialogTitle: string): Promise<boolean> {
  if (!cacheDirectory || !(await Sharing.isAvailableAsync())) return false;
  const preset = POLICY_PRESETS[job];
  const uri = `${cacheDirectory}${preset.shareFileName}`;
  await writeAsStringAsync(uri, preset.text, { encoding: EncodingType.UTF8 });
  await Sharing.shareAsync(uri, {
    mimeType: 'text/markdown',
    UTI: 'public.plain-text',
    dialogTitle,
  });
  return true;
}
