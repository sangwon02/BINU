/** 본 화면 위에 뜨는 창 — 단톡 만들기 · 초대, 내 프로필, 차단한 사람. */

import { useEffect, useRef, useState, type ReactNode } from 'react';

import type { PcFriend, PcProfile } from '../engine/engine';

/** 브라우저 dialog — Esc · 포커스 가두기는 브라우저가 한다. 바깥을 눌러도 닫힌다. */
export function Modal({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => ref.current?.showModal(), []);
  return (
    <dialog
      ref={ref}
      className="modal"
      aria-label={title}
      onClose={onClose}
      onMouseDown={(e) => e.target === ref.current && onClose()}
    >
      <div className="modal-body">
        <h2>{title}</h2>
        {children}
      </div>
    </dialog>
  );
}

/** 단톡 만들기, `room` 을 주면 그 방에 초대. 서로 친구인 사람만 고를 수 있다. */
export function GroupDialog({
  room,
  onClose,
  onCreated,
}: {
  room?: { id: string; members: string[] };
  onClose: () => void;
  onCreated: (room: string) => void;
}) {
  const [friends, setFriends] = useState<PcFriend[] | null>(null);
  const [title, setTitle] = useState('');
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    void window.binu.friends().then(setFriends);
  }, []);
  const list = (friends ?? []).filter((f) => !room?.members.includes(f.username));
  const ready = picked.size > 0 && (room !== undefined || title.trim() !== '');
  const submit = async () => {
    const members = [...picked];
    if (room !== undefined) await window.binu.invite(room.id, members);
    else {
      const id = await window.binu.createGroup(title.trim(), members);
      if (id !== null) onCreated(id);
    }
    onClose();
  };
  return (
    <Modal title={room ? '친구 초대' : '단톡방 만들기'} onClose={onClose}>
      {room ? null : (
        <input
          className="field"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          maxLength={30}
          placeholder="방 이름 (1-30자)"
          aria-label="방 이름"
        />
      )}
      <ul className="pick">
        {list.map((f) => (
          <li key={f.username}>
            <label>
              <input
                type="checkbox"
                checked={picked.has(f.username)}
                onChange={(e) => {
                  const next = new Set(picked);
                  if (e.target.checked) next.add(f.username);
                  else next.delete(f.username);
                  setPicked(next);
                }}
              />
              <span className="person-name">{f.nickname}</span>
              <span className="person-handle">@{f.handle || f.username}</span>
            </label>
          </li>
        ))}
        {friends !== null && list.length === 0 ? (
          <li className="muted">{room ? '초대할 친구가 없어요' : '아직 친구가 없어요'}</li>
        ) : null}
      </ul>
      <p className="muted">휴대폰 BINU 앱을 열면 처리돼요</p>
      <div className="modal-actions">
        <button type="button" onClick={onClose}>
          취소
        </button>
        <button type="button" className="primary" disabled={!ready} onClick={() => void submit()}>
          {room ? `초대 ${picked.size || ''}` : '만들기'}
        </button>
      </div>
    </Modal>
  );
}

/**
 * 단톡방 이름 · 설명 — 방장 · 부방장만 바꾼다(휴대폰 '그룹 정보' 와 같은 칸 · 같은 길이).
 *
 * `title` 은 방장이 붙인 이름(없으면 '')이다. 목록에 보이는 이름(`autoName`)은 이름 없는 방이면 멤버 이름으로
 * 지은 것이라 칸에 넣지 않고 흐린 안내로만 보인다 — 예전엔 칸에 넣고 그대로 저장해서, 설명만 바꿔도
 * "철수, 영희, 민수 외 2명" 이 모두의 방 이름으로 굳었다(2026-12-22 오디팅). 이름 칸이 비어 있으면 이름은
 * 보내지 않는다.
 */
export function RoomInfoDialog({
  room,
  canManage,
  onClose,
  autoName,
  ...now
}: {
  room: string;
  title: string;
  autoName: string;
  description: string;
  canManage: boolean;
  onClose: () => void;
}) {
  const [title, setTitle] = useState(now.title);
  const [description, setDescription] = useState(now.description);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const save = async () => {
    setBusy(true);
    const named = title.trim();
    const ok = await window.binu
      .setGroupInfo(room, named === '' ? null : named, description.trim())
      .catch(() => false);
    setBusy(false);
    if (ok) onClose();
    else setNote('바꾸지 못했어요. 잠시 뒤 다시 해 주세요');
  };
  return (
    <Modal title={canManage ? '방 이름 · 설명 바꾸기' : '방 정보'} onClose={onClose}>
      <input
        className="field"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        maxLength={30}
        readOnly={!canManage}
        placeholder={now.title === '' && autoName !== '' ? autoName : '방 이름 (1-30자)'}
        aria-label="방 이름"
      />
      <textarea
        className="field"
        value={description}
        onChange={(e) => setDescription(e.target.value)}
        maxLength={200}
        rows={4}
        readOnly={!canManage}
        placeholder={canManage ? '설명 (200자까지)' : '설명이 없어요'}
        aria-label="설명"
      />
      <p className="muted">
        {note ?? (canManage ? '멤버 모두에게 바뀐 이름 · 설명이 보여요' : '방장 · 부방장만 바꿀 수 있어요')}
      </p>
      <div className="modal-actions">
        <button type="button" onClick={onClose}>
          닫기
        </button>
        {canManage ? (
          <button
            type="button"
            className="primary"
            disabled={
              busy ||
              // 이름이 있던 방은 이름을 지울 수 없다(서버가 빈 이름을 막는다). 없던 방은 비워 둔 채 설명만 바꾼다.
              (title.trim() === '' && now.title !== '') ||
              (title.trim() === now.title && description.trim() === now.description)
            }
            onClick={() => void save()}
          >
            저장
          </button>
        ) : null}
      </div>
    </Modal>
  );
}

/** 서버처럼 가운데를 정사각으로 잘라 512px JPEG 로 — 사진의 회전 정보는 createImageBitmap 이 반영한다. */
async function squareJpeg(file: File): Promise<Uint8Array> {
  const img = await createImageBitmap(file);
  const side = Math.min(img.width, img.height);
  const canvas = new OffscreenCanvas(512, 512);
  canvas
    .getContext('2d')!
    .drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, 512, 512);
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.85 });
  return new Uint8Array(await blob.arrayBuffer());
}

export function ProfileDialog({
  profile,
  onChanged,
  onClose,
}: {
  profile: PcProfile;
  onChanged: () => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(profile.nickname);
  const file = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const run = async (work: () => Promise<boolean>, fail: string) => {
    setBusy(true);
    setNote(null);
    const ok = await work().catch(() => false);
    setBusy(false);
    if (ok) onChanged();
    else setNote(fail);
    return ok;
  };
  const save = async () => {
    const next = name.trim();
    if (
      next === profile.nickname ||
      (await run(() => window.binu.setNickname(next), '이름을 바꾸지 못했어요'))
    )
      onClose();
  };
  return (
    <Modal title="내 프로필" onClose={onClose}>
      <div className="photo-row">
        {profile.photo ? (
          <img className="photo" src={profile.photo} alt="내 사진" />
        ) : (
          <span className="photo" />
        )}
        <input
          ref={file}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          hidden
          onChange={(e) => {
            const picked = e.target.files?.[0];
            e.target.value = ''; // 같은 사진을 다시 골라도 바뀜으로 친다
            if (picked)
              void run(
                async () => window.binu.setPhoto(await squareJpeg(picked)),
                '사진을 바꾸지 못했어요',
              );
          }}
        />
        <button type="button" disabled={busy} onClick={() => file.current?.click()}>
          사진 바꾸기
        </button>
        {profile.photo ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => void run(() => window.binu.setPhoto(null), '사진을 지우지 못했어요')}
          >
            사진 지우기
          </button>
        ) : null}
      </div>
      <input
        className="field"
        value={name}
        onChange={(e) => setName(e.target.value)}
        maxLength={30}
        placeholder="이름 (1-30자)"
        aria-label="이름"
      />
      <p className="muted">
        {note ?? '친구들에게 보이는 이름 · 사진이에요. 휴대폰에서도 같이 바뀌어요'}
      </p>
      <div className="modal-actions">
        <button type="button" onClick={onClose}>
          닫기
        </button>
        <button
          type="button"
          className="primary"
          disabled={busy || name.trim() === ''}
          onClick={() => void save()}
        >
          저장
        </button>
      </div>
    </Modal>
  );
}

export function BlockedDialog({ blocked, onClose }: { blocked: PcFriend[]; onClose: () => void }) {
  return (
    <Modal title="차단한 사람" onClose={onClose}>
      <ul className="pick">
        {blocked.map((p) => (
          <li key={p.username}>
            <span className="person-name">{p.nickname}</span>
            <button
              type="button"
              className="small-btn"
              onClick={() => void window.binu.block(p.username, false)}
            >
              차단 해제
            </button>
          </li>
        ))}
        {blocked.length === 0 ? <li className="muted">차단한 사람이 없어요</li> : null}
      </ul>
      <div className="modal-actions">
        <button type="button" onClick={onClose}>
          닫기
        </button>
      </div>
    </Modal>
  );
}
