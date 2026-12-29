/** 파일 모아보기 — 한 방에서 주고받은 사진 · 동영상 · 파일. 휴대폰 `chat-files-modal` 과 같은 탭 · 거르기. */

import { useState } from 'react';

import { drmKindOf } from '@/features/chats/chat-files-model';
import { formatFileSize } from '@/features/media/media-file-naming';

import type { PcMessage } from '../engine/engine';
import { Modal } from './dialogs';
import { dayOf, Icon, MEDIA_LABEL, mediaUrl, Viewer, type Viewing } from './media';

const TABS = { all: '전체', media: '사진·동영상', file: '파일' };
const OWNERS = { all: '전체', sent: '보낸 파일', received: '받은 파일' };

/** '파일' 탭에 둘 것인가 — 보호 사진 · 영상은 형식이 모두 같아 휴대폰처럼 이름으로 가른다. */
const isDocument = ({ kind, locked, name }: NonNullable<PcMessage['media']>) =>
  locked ? !['image', 'video'].includes(drmKindOf(name ?? '')) : kind === 'file';

function Choice<T extends string>({
  label,
  items,
  value,
  onPick,
}: {
  label: string;
  items: Record<T, string>;
  value: T;
  onPick: (v: T) => void;
}) {
  return (
    <div className="seg" role="group" aria-label={label}>
      {(Object.keys(items) as T[]).map((k) => (
        <button key={k} type="button" aria-pressed={k === value} onClick={() => onPick(k)}>
          {items[k]}
        </button>
      ))}
    </div>
  );
}

function Thumb({ room, m }: { room: string; m: PcMessage }) {
  const [failed, setFailed] = useState(false);
  const { kind, locked } = m.media!;
  return (
    <span className="thumb">
      {kind === 'photo' && !locked && !failed ? (
        <img src={mediaUrl(room, m.id)} alt="" loading="lazy" onError={() => setFailed(true)} />
      ) : kind === 'video' ? (
        '▶'
      ) : (
        <Icon name="file" size={22} />
      )}
    </span>
  );
}

export function FilesDialog({
  room,
  rows,
  nameOf,
  onSave,
  onClose,
}: {
  room: string;
  rows: PcMessage[];
  nameOf: (id: string) => string;
  onSave: (id: string) => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<keyof typeof TABS>('all');
  const [owner, setOwner] = useState<keyof typeof OWNERS>('all');
  const [viewing, setViewing] = useState<Viewing | null>(null);
  // 아직 안 나간 것 · 깨진 첨부(이름도 크기도 모른다)는 뺀다.
  const files = rows
    .filter((m) => m.media && (m.status === 'sent' || m.status === 'received'))
    .filter((m) => !(m.media!.locked && m.media!.size === null))
    .reverse();
  const shown = files.filter(
    (m) =>
      (tab === 'all' || (tab === 'file') === isDocument(m.media!)) &&
      (owner === 'all' || (owner === 'sent') === m.mine),
  );
  const days = Map.groupBy(shown, (m) => dayOf(m.ts));
  // 크게 보던 사진이 사라졌으면(사라지는 메시지 · 삭제) 닫는다.
  const open = viewing !== null && rows.some((m) => m.id === viewing.id) ? viewing : null;
  return (
    <Modal title="파일 모아보기" onClose={onClose}>
      <Choice label="종류" items={TABS} value={tab} onPick={setTab} />
      <Choice label="보낸 사람" items={OWNERS} value={owner} onPick={setOwner} />
      <div className="files">
        {shown.length === 0 ? (
          <p className="muted">
            {files.length === 0 ? '아직 주고받은 파일이 없어요' : '조건에 맞는 파일이 없어요'}
          </p>
        ) : null}
        {[...days].map(([day, list]) => (
          <section key={day}>
            <h3>{day}</h3>
            {list.map((m) => {
              const { kind, locked, name, size } = m.media!;
              const about = [
                nameOf(m.from),
                new Date(m.ts).toTimeString().slice(0, 5),
                ...(size === null ? [] : [formatFileSize(size)]),
                ...(locked ? ['휴대폰에서 확인하세요'] : []),
              ].join(' · ');
              return (
                <button
                  key={`${m.from}/${m.id}`}
                  type="button"
                  className="file-row"
                  disabled={locked}
                  title={kind === 'file' ? '저장' : '크게 보기'}
                  onClick={() =>
                    kind === 'file'
                      ? onSave(m.id)
                      : setViewing({ url: mediaUrl(room, m.id), kind, id: m.id })
                  }
                >
                  <Thumb room={room} m={m} />
                  <span>
                    <b>{name ?? MEDIA_LABEL[kind]}</b>
                    <small>{about}</small>
                  </span>
                </button>
              );
            })}
          </section>
        ))}
      </div>
      {open ? (
        <Viewer v={open} onSave={() => onSave(open.id)} onClose={() => setViewing(null)} />
      ) : null}
    </Modal>
  );
}
