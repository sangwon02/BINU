import { resolveProfileImageUri } from '@/features/profile/profile-utils';

import { displayName } from '../friends-model';
import { useContactRequestPrompt } from '../use-contact-request-prompt';
import { ContactRequestModal } from './add-friend-modals';

/**
 * 받은 친구 요청 모달 — 탭 셸(`(tabs)/_layout`)에 한 번 마운트해서 친구·채팅 어느 탭에
 * 있어도 뜬다. 상태 규칙은 {@link useContactRequestPrompt} 에 있다.
 */
export function ContactRequestPrompt() {
  const prompt = useContactRequestPrompt();
  const request = prompt.current;
  return (
    <ContactRequestModal
      visible={request !== null}
      name={request ? displayName(request) : ''}
      handle={request?.handle ?? null}
      statusMessage={request?.bio ?? null}
      imageUri={resolveProfileImageUri(request?.profile_image_url ?? null)}
      isSubmitting={prompt.isSubmitting}
      onAccept={prompt.accept}
      onDecline={prompt.decline}
      onClose={prompt.close}
    />
  );
}
