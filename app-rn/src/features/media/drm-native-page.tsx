import { requireNativeViewManager, requireOptionalNativeModule } from 'expo-modules-core';
import { View, type ViewProps } from 'react-native';

import { translate } from '@/features/i18n/language-store';

interface DrmNativeModule {
  beginDrmPageSession(): Promise<{ handle: string; publicKey: string }>;
  endDrmPageSession(handle: string): Promise<void>;
  renderDrmPage(
    handle: string,
    viewerId: string,
    page: number,
    envelopeBase64: string,
  ): Promise<void>;
}

const native = requireOptionalNativeModule<DrmNativeModule>('BinuIdentity');
const NativePage = native ? requireNativeViewManager('BinuIdentity') : View;

export function DrmNativePage(props: ViewProps) {
  return <NativePage {...props} />;
}

export async function beginDrmPageSession() {
  if (!native) {
    throw new Error(
      translate(
        'The protected viewer isn’t installed. Please reinstall the app.',
        '보호 뷰어가 설치되지 않았습니다. 앱을 다시 설치해 주세요.',
      ),
    );
  }
  return native.beginDrmPageSession();
}

export async function endDrmPageSession(handle: string) {
  await native?.endDrmPageSession(handle);
}

export async function displayDrmPage(
  handle: string,
  viewerId: string,
  page: number,
  envelopeBase64: string,
) {
  if (!native) {
    throw new Error(
      translate('The protected viewer isn’t installed.', '보호 뷰어가 설치되지 않았습니다.'),
    );
  }
  await native.renderDrmPage(handle, viewerId, page, envelopeBase64);
}
