/** 라임이 — 켠 방의 대화에서 찾은 약속을 묻는 카드 · 고치기 창 · 내 일정. 문구는 휴대폰 카드와 같은 함수. */

import { useState } from 'react';

import {
  cardButtons,
  cardText,
  dayText,
  timeText,
  typingClashText,
} from '@/features/assistant/companion/lime-copy';

import type { PcEvent, PcLime } from '../engine/lime';
import { Modal } from './dialogs';
import { MasticonFace } from './Sticker';

type Card = PcLime['cards'][string];

const HOUR_MS = 3_600_000;

/** `datetime-local` 칸의 값(이 컴퓨터 시간대). */
const fieldOf = (ms: number) => {
  const d = new Date(ms);
  return new Date(ms - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};

/** 방 머리의 켜기 버튼 — 켤 때마다 무엇을 하는지 묻는다(방마다 따로). */
export function LimeToggle({ room, on }: { room: string; on: boolean }) {
  const label = on ? '라임이 끄기' : '라임이 켜기';
  const flip = () => {
    const ask =
      '이 방에서 라임이를 켤까요?\n\n대화에서 약속을 찾으면 일정에 넣을지 물어봐요. 글은 이 PC 안에서만 읽어요.';
    if (on || window.confirm(ask)) void window.binu.limeTurn(room, !on);
  };
  return (
    <button
      type="button"
      className={on ? 'icon-btn lime-btn on' : 'icon-btn lime-btn'}
      aria-label={label}
      aria-pressed={on}
      title={`${label} (일정 잡아주기)`}
      onClick={flip}
    >
      <MasticonFace id="lime" size={24} />
    </button>
  );
}

export function LimeCard({ room, card }: { room: string; card: Card }) {
  const { s, title, place } = card;
  const [editing, setEditing] = useState(false);
  const [yes, no] = cardButtons(s.kind);
  const day = s.startAt ?? s.dayAt;
  const answer = (values: { title: string; startAt: number; place: string } | null) =>
    void window.binu.limeAnswer(room, s.id, values);
  const primary = () => {
    // 휴대폰 `canSaveDirectly` 와 같게 — 빠졌거나 오전 · 오후를 짐작한 시각은 창에서 확인받는다.
    const sure = !s.meridiemGuessed && (s.missing?.length ?? 0) === 0;
    if (sure && s.startAt != null && s.startAt > Date.now()) {
      answer({ title, startAt: s.startAt, place });
    } else setEditing(true);
  };
  return (
    <section className="lime-card" aria-label="라임이의 일정 제안">
      <MasticonFace id="lime" size={40} />
      <div>
        <p>{cardText(s, title)}</p>
        <div className="lime-pills">
          {day != null ? <span>{dayText(day)}</span> : null}
          {s.startAt != null ? <span>{timeText(s.startAt)}</span> : null}
          {place !== '' ? <span>{place}</span> : null}
        </div>
        {s.conflicts?.map((c) => (
          <p key={c.id} className="lime-clash">
            {typingClashText(c.title)}
          </p>
        ))}
      </div>
      <div className="lime-actions">
        <button type="button" onClick={() => setEditing(true)}>
          고치기
        </button>
        <button type="button" onClick={() => answer(null)}>
          {no}
        </button>
        <button type="button" className="primary" onClick={primary}>
          {yes}
        </button>
      </div>
      {editing ? (
        <EditDialog card={card} yes={yes} onClose={() => setEditing(false)} onSave={answer} />
      ) : null}
    </section>
  );
}

function EditDialog({
  card: { s, ...first },
  yes,
  onClose,
  onSave,
}: {
  card: Card;
  yes: string;
  onClose: () => void;
  onSave: (values: { title: string; startAt: number; place: string }) => void;
}) {
  const [title, setTitle] = useState(first.title);
  const [place, setPlace] = useState(first.place);
  const [when, setWhen] = useState(() =>
    fieldOf(
      s.startAt ??
        s.guessAt ??
        (s.dayAt != null
          ? new Date(s.dayAt).setHours(18, 0, 0, 0)
          : Math.ceil((Date.now() + HOUR_MS / 2) / HOUR_MS) * HOUR_MS),
    ),
  );
  const startAt = new Date(when).getTime();
  const past = startAt <= Date.now();
  const ready = title.trim() !== '' && Number.isFinite(startAt) && !past;
  return (
    <Modal title="일정 고치기" onClose={onClose}>
      <label className="labeled">
        제목
        <input
          className="field"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          maxLength={100}
        />
      </label>
      <label className="labeled">
        날짜 · 시각
        <input
          className="field"
          type="datetime-local"
          value={when}
          onChange={(e) => setWhen(e.target.value)}
        />
      </label>
      <label className="labeled">
        장소
        <input
          className="field"
          value={place}
          onChange={(e) => setPlace(e.target.value)}
          maxLength={100}
          placeholder="없으면 비워 두세요"
        />
      </label>
      <p className="muted">
        {past
          ? '지난 시각이에요. 앞으로 올 시각으로 골라 주세요'
          : s.meridiemGuessed
            ? '오전 · 오후가 맞는지 확인해 주세요'
            : '약속 한 시간 전과 시작할 때 알려 드려요'}
      </p>
      <div className="modal-actions">
        <button type="button" onClick={onClose}>
          닫기
        </button>
        <button
          type="button"
          className="primary"
          disabled={!ready}
          onClick={() => onSave({ title: title.trim(), startAt, place: place.trim() })}
        >
          {yes}
        </button>
      </div>
    </Modal>
  );
}

export function EventsDialog({
  events,
  onRoom,
  onClose,
}: {
  events: PcEvent[];
  onRoom: (room: string) => void;
  onClose: () => void;
}) {
  const remove = (e: PcEvent) => {
    const where = e.phone ? ' 휴대폰에서도 지워져요.' : '';
    if (window.confirm(`‘${e.title}’ 일정을 지울까요?${where}`)) void window.binu.eventRemove(e.id);
  };
  return (
    <Modal title="내 일정" onClose={onClose}>
      <ul className="pick events">
        {events.map(({ room, ...e }) => {
          const body = (
            <>
              <b>{e.title}</b>
              <span>
                {dayText(e.startAt)} {timeText(e.startAt)}
                {e.place === undefined ? '' : ` · ${e.place}`}
              </span>
            </>
          );
          return (
            <li key={e.id}>
              {room === undefined ? (
                <div>{body}</div>
              ) : (
                <button type="button" title="대화방 열기" onClick={() => onRoom(room)}>
                  {body}
                </button>
              )}
              <button type="button" className="small-btn" onClick={() => remove(e)}>
                지우기
              </button>
            </li>
          );
        })}
        {events.length === 0 ? <li className="muted">다가올 일정이 없어요</li> : null}
      </ul>
      <p className="muted">
        대화방 위쪽 라임이를 켜 두면 대화에서 찾은 약속을 여기에 넣을 수 있어요
      </p>
    </Modal>
  );
}
