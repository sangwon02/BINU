import type { LucideProps } from 'lucide-react-native';
import Building2 from 'lucide-react-native/icons/building-2';
import ChevronDown from 'lucide-react-native/icons/chevron-down';
import ChevronUp from 'lucide-react-native/icons/chevron-up';
import Download from 'lucide-react-native/icons/download';
import FileCheck from 'lucide-react-native/icons/file-check';
import FileX from 'lucide-react-native/icons/file-x';
import Landmark from 'lucide-react-native/icons/landmark';
import Lock from 'lucide-react-native/icons/lock';
import RefreshCw from 'lucide-react-native/icons/refresh-cw';
import Scale from 'lucide-react-native/icons/scale';
import Trash2 from 'lucide-react-native/icons/trash-2';
import Upload from 'lucide-react-native/icons/upload';
import type { ComponentType } from 'react';
import { View } from 'react-native';

import { redesignColors } from '@/theme/redesign';

/**
 * 설정 › 보안 파일 아이콘(11/13 목업) — `LucideIcon` 표에 아직 없는 것들. 그리는 규칙은 `LucideIcon` 과 같다
 * (stroke 1.75 · View 로 감싸 testID). 다른 화면도 쓰게 되면 `components/icons/lucide-icon.tsx` 표로 옮긴다.
 */
const GLYPHS = {
  landmark: Landmark,
  building: Building2,
  scale: Scale,
  download: Download,
  upload: Upload,
  fileCheck: FileCheck,
  fileX: FileX,
  refresh: RefreshCw,
  trash: Trash2,
  lock: Lock,
  chevronDown: ChevronDown,
  chevronUp: ChevronUp,
} as const satisfies Record<string, ComponentType<LucideProps>>;

export type PolicyGlyphName = keyof typeof GLYPHS;

/** 장식 — 접근성 레이블은 감싸는 줄 · 단추가 든다. */
export function PolicyGlyph({
  name,
  size = 22,
  color = redesignColors.onDarkPrimary,
}: {
  name: PolicyGlyphName;
  size?: number;
  color?: string;
}) {
  const Glyph = GLYPHS[name];
  return (
    <View testID={`policy-glyph-${name}`}>
      <Glyph size={size} color={color} strokeWidth={1.75} fill="none" />
    </View>
  );
}
