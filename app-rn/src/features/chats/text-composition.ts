import { requireOptionalNativeModule } from 'expo-modules-core';
import { Platform } from 'react-native';

/**
 * 보내기 직전 · 입력창에서 아직 조합 중인 한글을 확정한다 (2026-10-22 · iOS 천지인).
 *
 * TestFlight 실기기 제보: 천지인 키보드로 "아야" 를 보내면 "아ㅇ" 가 갔다. 천지인은 마지막 글자의
 * 획(ㅣ · ㆍ)을 조합 중(marked text)으로 들고 있는데, 그 획들이 입력창 글(JS)에 들어오기 전에
 * 보내기를 누르면 빠진 채로 나간다. 네이티브에서 조합을 확정하고 입력창 글 전체를 받아 온다
 * (`BinuIdentityModule.swift` · `commitTextComposition`).
 *
 * iOS 가 아니거나 이 함수가 없는 옛 빌드면 null — 부르는 쪽은 지금 들고 있는 글로 보낸다.
 */
interface TextCompositionNative {
  commitTextComposition?(): Promise<string | null>;
}

const native =
  Platform.OS === 'ios' ? requireOptionalNativeModule<TextCompositionNative>('BinuIdentity') : null;

export function canCommitTextComposition(): boolean {
  return typeof native?.commitTextComposition === 'function';
}

export async function commitTextComposition(): Promise<string | null> {
  if (native === null || typeof native.commitTextComposition !== 'function') return null;
  try {
    return await native.commitTextComposition();
  } catch {
    return null;
  }
}
