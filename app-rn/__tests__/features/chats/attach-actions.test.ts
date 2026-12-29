/**
 * 카톡식 첨부 — 어떤 항목이 어떤 경로로 나가는가.
 *
 * ⚠️ 회귀 방어: 사진·동영상·문서는 **미디어 봉인 경로**, 연락처·친구·바로가기 카드는
 * **텍스트 경로**로 나가야 한다. 카드를 미디어 경로에 태우면 업로드할 바이트가 없고,
 * 미디어를 텍스트로 보내면 본문에 바이트가 실린다.
 *
 * 그리고 취소(피커 null)는 오류가 아니다 — 아무것도 보내지 않고 조용히 끝나야 한다.
 * 반대로 크기 초과는 반드시 사용자에게 보여야 한다("보냈는데 안 갔다" 방지).
 */

import { MediaSizeExceeded } from '@/crypto/normal/media';
import { CONTACT_CARD_TAG, SECRET_SHORTCUT_CARD_TAG } from '@/features/chats/chat-card';
import {
  contactCardBodyFrom,
  runAttachCard,
  runAttachImages,
  runAttachPick,
  runVideoBatch,
  secretShortcutCardBody,
} from '@/features/chats/attach-actions-model';
import { useLanguageStore } from '@/features/i18n/language-store';
import { MediaPickerTooLarge } from '@/features/media/normal-media-picker';

const FILE = { bytes: new Uint8Array([1, 2]), contentType: 'video/mp4', originalSize: 2 };

describe('runAttachPick', () => {
  it('고른 파일을 미디어 경로로 넘긴다', async () => {
    const send = jest.fn(async () => undefined);
    const alert = jest.fn();

    await runAttachPick({ pick: async () => FILE, send, alert });

    expect(send).toHaveBeenCalledWith(FILE);
    expect(alert).not.toHaveBeenCalled();
  });

  it('취소하면 아무것도 보내지 않고 알림도 없다', async () => {
    const send = jest.fn(async () => undefined);
    const alert = jest.fn();

    await runAttachPick({ pick: async () => null, send, alert });

    expect(send).not.toHaveBeenCalled();
    expect(alert).not.toHaveBeenCalled();
  });

  it('피커 단계 크기 초과는 사용자에게 보인다', async () => {
    const send = jest.fn(async () => undefined);
    const alert = jest.fn();

    await runAttachPick({
      pick: async () => {
        throw new MediaPickerTooLarge('video', 300 * 1024 * 1024, 200 * 1024 * 1024);
      },
      send,
      alert,
    });

    expect(send).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledWith(
      'Attachment failed',
      'This video is too large. You can send up to 200MB.',
    );
  });

  it('한국어 모드 알림 문구는 예전 그대로다', async () => {
    useLanguageStore.setState({ language: 'ko' });
    try {
      const alert = jest.fn();
      await runAttachPick({
        pick: async () => {
          throw new MediaPickerTooLarge('image', 60 * 1024 * 1024, 48 * 1024 * 1024);
        },
        send: jest.fn(async () => undefined),
        alert,
      });
      expect(alert).toHaveBeenCalledWith('첨부 실패', '사진이 너무 커요. 48MB까지 보낼 수 있어요.');
    } finally {
      useLanguageStore.setState({ language: 'en' });
    }
  });

  it('전송 단계 크기 초과도 사용자에게 보인다', async () => {
    const alert = jest.fn();

    await runAttachPick({
      pick: async () => FILE,
      send: async () => {
        throw new MediaSizeExceeded(60 * 1024 * 1024, 48 * 1024 * 1024);
      },
      alert,
    });

    expect(alert).toHaveBeenCalledWith(
      'Attachment failed',
      'This file is too large. You can send up to 48MB.',
    );
  });

  it('그 밖의 전송 실패도 조용히 넘기지 않는다', async () => {
    const alert = jest.fn();

    await runAttachPick({
      pick: async () => FILE,
      send: async () => {
        throw new Error('network');
      },
      alert,
    });

    expect(alert).toHaveBeenCalledWith('Attachment failed', expect.stringContaining('error'));
  });
});

describe('runAttachCard', () => {
  it('카드 본문을 텍스트 경로로 보낸다', async () => {
    const send = jest.fn(async () => undefined);
    const alert = jest.fn();

    await runAttachCard({ build: async () => 'body', send, alert });

    expect(send).toHaveBeenCalledWith('body');
    expect(alert).not.toHaveBeenCalled();
  });

  it('선택 취소(null)면 보내지 않는다', async () => {
    const send = jest.fn(async () => undefined);

    await runAttachCard({ build: async () => null, send, alert: jest.fn() });

    expect(send).not.toHaveBeenCalled();
  });
});

describe('카드 본문', () => {
  it('연락처는 CONTACT sentinel 을 단다', () => {
    const body = contactCardBodyFrom({ name: '홍길동', phone: '010-0000-0000' });
    expect(body).toContain(CONTACT_CARD_TAG);
    expect(body).toContain('홍길동');
  });

  it('연락처 선택을 취소하면 본문이 없다', () => {
    expect(contactCardBodyFrom(null)).toBeNull();
  });

  it('비밀채팅 바로가기는 SECRET sentinel 만 담는다 (Step 5 · peer 축)', () => {
    const body = secretShortcutCardBody();
    expect(body).toContain(SECRET_SHORTCUT_CARD_TAG);
    // Step 5 (2026-08-03) · roomId · 필드 · 제거 · 카드는 · label · 만 · 담고 · 탭 시
    // 봉투 · 발신자 · 를 · peer · 로 · 삼는다.
    expect(body).not.toContain('room=');
  });
});

describe('runAttachImages (사진 여러 장)', () => {
  const photo = (n: number) => ({
    bytes: new Uint8Array([n]),
    contentType: 'image/jpeg',
    originalSize: 1,
  });

  it('한 장이면 예전처럼 묶음 표식 없이 보낸다', async () => {
    const send = jest.fn(async () => undefined);
    await runAttachImages({
      pick: async () => [1],
      read: async (n: number) => photo(n),
      send,
      newAlbumId: () => 'al',
      alert: jest.fn(),
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]).toEqual([photo(1)]);
  });

  it('여러 장은 고른 순서대로 한 장씩 같은 묶음 표식을 달아 보낸다', async () => {
    const order: string[] = [];
    const send = jest.fn(async (picked: { bytes: Uint8Array }) => {
      order.push(`send-${picked.bytes[0]}`);
    });
    await runAttachImages({
      pick: async () => [1, 2, 3],
      read: async (n: number) => {
        order.push(`read-${n}`);
        return photo(n);
      },
      send,
      newAlbumId: () => 'al',
      alert: jest.fn(),
    });
    // 읽기와 보내기가 번갈아 — 열 장을 한꺼번에 메모리에 올리지 않는다.
    expect(order).toEqual(['read-1', 'send-1', 'read-2', 'send-2', 'read-3', 'send-3']);
    expect(send.mock.calls.map((call) => (call as unknown[])[1])).toEqual([
      { id: 'al', index: 0, count: 3 },
      { id: 'al', index: 1, count: 3 },
      { id: 'al', index: 2, count: 3 },
    ]);
  });

  it('실패한 장이 있어도 나머지는 보내고, 알림은 한 번만 모아서 띄운다', async () => {
    const send = jest.fn(async (picked: { bytes: Uint8Array }) => {
      if (picked.bytes[0] === 2) throw new Error('업로드 실패');
    });
    const alert = jest.fn();
    await runAttachImages({
      pick: async () => [1, 2, 3, 4],
      read: async (n: number) => {
        if (n === 4) throw new MediaPickerTooLarge('image', 60 * 1024 * 1024, 48 * 1024 * 1024);
        return photo(n);
      },
      send,
      newAlbumId: () => 'al',
      alert,
    });
    expect(send).toHaveBeenCalledTimes(3);
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert.mock.calls[0]?.[1]).toContain("Couldn't send 2 of 4 photos.");
    expect(alert.mock.calls[0]?.[1]).toContain('업로드 실패');
    expect(alert.mock.calls[0]?.[1]).toContain('This photo is too large. You can send up to 48MB.');
  });

  it('취소하면 아무것도 보내지 않는다', async () => {
    const send = jest.fn(async () => undefined);
    const alert = jest.fn();
    await runAttachImages({
      pick: async () => null,
      read: async () => photo(1),
      send,
      newAlbumId: () => 'al',
      alert,
    });
    expect(send).not.toHaveBeenCalled();
    expect(alert).not.toHaveBeenCalled();
  });
});

describe('runVideoBatch — 동영상 여러 개', () => {
  const run = async (fail: Record<string, string>) => {
    const alert = jest.fn();
    const sounds: boolean[] = [];
    const sent: string[] = [];
    await runVideoBatch({
      videos: ['a', 'b', 'c'],
      alert,
      send: async (video, { sound, say }) => {
        sounds.push(sound);
        sent.push(video);
        const reason = fail[video];
        if (reason === 'throw') throw new Error('boom');
        if (reason !== undefined) say('보내기 실패', reason);
      },
    });
    return { alert, sounds, sent };
  };

  it('고른 순서대로 보내고 효과음은 첫 번째만 낸다', async () => {
    const { alert, sounds, sent } = await run({});
    expect(sent).toEqual(['a', 'b', 'c']);
    expect(sounds).toEqual([true, false, false]);
    expect(alert).not.toHaveBeenCalled();
  });

  it('한 개가 실패해도 나머지를 보내고, 끝에 한 번만 알린다', async () => {
    const { alert, sent } = await run({ a: '최대 2GB', b: '최대 2GB' });
    expect(sent).toEqual(['a', 'b', 'c']);
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert.mock.calls[0]).toEqual(['보내기 실패', "Couldn't send 2 of 3 videos.\n최대 2GB"]);
  });

  it('전부 실패하면 개수로 말하고 사유는 겹치지 않게 적는다', async () => {
    const { alert } = await run({ a: '없음', b: '공간 부족', c: '없음' });
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert.mock.calls[0]?.[1]).toBe("Couldn't send 3 videos.\n없음\n공간 부족");
  });

  it('던져도 나머지를 보낸다', async () => {
    const { alert, sent } = await run({ b: 'throw' });
    expect(sent).toEqual(['a', 'b', 'c']);
    expect(alert).toHaveBeenCalledTimes(1);
  });

  it('한 개만 골랐으면 그 사유를 그대로 보여 준다', async () => {
    const alert = jest.fn();
    await runVideoBatch({
      videos: ['a'],
      alert,
      send: async (_video, { say }) => say('보내기 실패', '최대 2GB'),
    });
    expect(alert.mock.calls).toEqual([['보내기 실패', '최대 2GB']]);
  });
});
