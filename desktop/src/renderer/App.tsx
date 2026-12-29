import QRCode from 'qrcode';
import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';

import { parseBubblePayload, type BubblePayload } from '@/features/chats/chat-card';
import { stepCursor } from '@/features/chats/chat-room-search-model';
import { findLinks } from '@/features/chats/link-util';
import { commentCountOf, foldComments } from '@/features/chats/message-comment';
import {
  canEditMessage,
  decodeEditBodyText,
  editableTextOf,
  encodeEditBodyText,
  foldMessageEdits,
} from '@/features/chats/message-edit';
import {
  REACTION_GLYPH,
  REACTION_ORDER,
  reactionLabel,
  summarize,
  type ReactionMap,
} from '@/features/chats/reactions';
import { formatFileSize } from '@/features/media/media-file-naming';
import { quoteFromMessage } from '@/features/chats/reply-view-model';
import {
  decodeReplyBodyText,
  encodeReplyBodyText,
  type ReplyQuoteWire,
} from '@/features/chats/normal-reply-body-codec';
import { isStickerBody, parseStickerBody } from '@/features/stickers/sticker-body';

import type {
  PcFriend,
  PcFriendRequest,
  PcMessage,
  PcPerson,
  PcProfile,
  PcSnapshot,
  PcTyper,
} from '../engine/engine';
import { cardLabelOf } from '../engine/card';
import { foundText, queryOf, type PcFound } from '../engine/find';
import type { PcPokes } from '../engine/poke';
import { LANG_NAME, type TranslateLang } from '../engine/translate-lang';
import { BlockedDialog, GroupDialog, ProfileDialog, RoomInfoDialog } from './dialogs';
import { EventsDialog, LimeCard, LimeToggle } from './Lime';
import { motionMode, MotionStage, setMotion } from './Motion';
import { PokeButton, PokeHand, pokePreview, PokeReactDialog, PokeRoom } from './Poke';
import { FilesDialog } from './Files';
import { dayOf, Icon, MEDIA_LABEL, mediaUrl, Viewer, type Viewing } from './media';
import { MasticonFace, StickerPicker, StickerView } from './Sticker';
import { forgetTranslations, langsIn, retryFailed, Translated, TranslateTo } from './Translate';

const UNSUPPORTED = '휴대폰에서 확인하세요';
/** 사라지는 메시지 초 — 휴대폰 타이머 창(`disappear-timer-sheet`)과 같은 값. */
const TTL_CHOICES = [0, 3, 5, 10];

// ── 휴대폰 앱과 같은 모양 조각 ─────────────────────────────────────────────────

/** 휴대폰 앱 기본 프로필의 픽셀 마크 — app-rn onboarding-pixel-mark.tsx 의 PATH 와 같다. */
const MARK =
  'M192.5 38.5C192.5 40.7091 190.709 42.5 188.5 42.5H111.5C109.291 42.5 107.5 44.2909 107.5 46.5V338.5C107.5 340.709 109.291 342.5 111.5 342.5H188.5C190.709 342.5 192.5 344.291 192.5 346.5V391C192.5 393.209 194.291 395 196.5 395H283.5C285.709 395 287.5 393.209 287.5 391V349C287.5 346.791 289.291 345 291.5 345H371C373.209 345 375 343.209 375 341V244C375 241.791 373.209 240 371 240H286.5C284.291 240 282.5 238.209 282.5 236V151.5C282.5 149.291 284.291 147.5 286.5 147.5H371C373.209 147.5 375 145.709 375 143.5V46.5C375 44.2909 373.209 42.5 371 42.5H291.5C289.291 42.5 287.5 40.7091 287.5 38.5V4C287.5 1.79086 285.709 0 283.5 0H196.5C194.291 0 192.5 1.79086 192.5 4V38.5ZM270 326C270 328.209 268.209 330 266 330H196.5C194.291 330 192.5 328.209 192.5 326V244C192.5 241.791 194.291 240 196.5 240H266C268.209 240 270 241.791 270 244V326ZM0 236C0 238.209 1.79086 240 4 240H61C63.2091 240 65 238.209 65 236V149C65 146.791 63.2091 145 61 145H4C1.79086 145 0 146.791 0 149V236ZM270 141C270 143.209 268.209 145 266 145H196.5C194.291 145 192.5 143.209 192.5 141V69C192.5 66.7909 194.291 65 196.5 65H266C268.209 65 270 66.7909 270 69V141Z';

/** 휴대폰 앱 PixelAvatar 의 기본 모양(사진 없음) — online 을 주면 오른쪽 위 접속 배지. */
const clock = (ms: number) => {
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/** 사진은 바로 그리고, 영상은 재생 카드 — 누르면 크게(`Viewer`). 파일은 이름 · 크기 — 누르면 저장. */
function MediaBubble({
  room,
  m,
  onOpen,
  onSave,
}: {
  room: string;
  m: PcMessage;
  onOpen: (v: Viewing) => void;
  onSave: () => void;
}) {
  const media = m.media!;
  const [failed, setFailed] = useState(false);
  const label = MEDIA_LABEL[media.kind];
  if (media.locked || failed) {
    return (
      <div className="bubble unsupported">
        {failed
          ? `${label}을 불러오지 못했어요`
          : `${media.name ?? label} · ${UNSUPPORTED}`}
      </div>
    );
  }
  if (media.kind === 'file') {
    const name = media.name ?? '파일';
    const size = media.size === null ? '' : formatFileSize(media.size);
    return (
      <button type="button" className="bubble file" onClick={onSave} aria-label={`${name} ${size} 저장`}>
        <Icon name="file" size={28} />
        <span>
          <b>{name}</b>
          {size === '' ? null : <small>{size}</small>}
        </span>
      </button>
    );
  }
  const url = mediaUrl(room, m.id);
  // 받기 전에 제 크기를 잡는다(휴대폰이 실어 준 원본 비율) — 도착할 때 화면이 튀지 않게.
  const ratio = media.width && media.height ? `${media.width} / ${media.height}` : undefined;
  return (
    <button
      type="button"
      className="media"
      style={{ aspectRatio: ratio }}
      onClick={() => onOpen({ url, kind: media.kind as 'photo' | 'video', id: m.id })}
      aria-label={`${label} 크게 보기`}
    >
      {media.kind === 'photo' ? (
        <img src={url} alt="사진" loading="lazy" onError={() => setFailed(true)} />
      ) : (
        <span className="play">
          ▶{media.durationMs ? <em>{clock(media.durationMs)}</em> : null}
        </span>
      )}
    </button>
  );
}

/** 자음 · 모음만 쓴 글(ㅋㅋ · ㅇㅇ)은 한글 글꼴이 한 글자 폭으로 그려 띄엄띄엄 보인다 — 그 부분만 좁힌다. */
/** 인용 한 줄 — 휴대폰처럼 미디어는 빈 글로 오고, 이모티콘은 본문 원문이 온다. */
const snippetOf = (snippet: string) =>
  snippet === ''
    ? '사진 · 동영상 · 파일'
    : isStickerBody(snippet)
      ? '이모티콘'
      : (cardLabelOf(snippet) ?? snippet);

/** 글 · 이모티콘 · 답장 말풍선. `lost` = 원래 메시지가 지워진 댓글(인용 글을 보이지 않는다). */
function TextBody({
  m,
  nameOf,
  recipe,
  lost,
  me,
  onFriend,
}: {
  m: PcMessage;
  nameOf: (id: string) => string;
  recipe?: unknown;
  lost: boolean;
  me: string;
  onFriend: (username: string) => void;
}) {
  if (m.text === null) return <div className="bubble unsupported">{UNSUPPORTED}</div>;
  const sticker = parseStickerBody(m.text);
  if (sticker) return <StickerView sticker={sticker} senderId={m.from} recipe={recipe} />;
  const card = parseBubblePayload(m.text);
  if (card.kind !== 'plain') return <CardBubble card={card} me={me} onFriend={onFriend} />;
  const reply = decodeReplyBodyText(m.text);
  if (reply === null) {
    return (
      <div className="bubble">
        <Translated text={m.text} fades={m.ttl !== undefined}>
          {(text) => <LinkedText text={text} />}
        </Translated>
      </div>
    );
  }
  return (
    <div className="bubble">
      <div className="quote">
        {lost ? null : <b>{nameOf(reply.quote.senderId)}</b>}
        <span>{lost ? '원본 메시지를 찾을 수 없어요' : snippetOf(reply.quote.snippet)}</span>
      </div>
      <Translated text={reply.text} fades={m.ttl !== undefined}>
        {(text) => <LinkedText text={text} />}
      </Translated>
    </div>
  );
}

/**
 * 카드 말풍선 — 휴대폰 `card-bubble-content` 와 같은 모양. PC 는 전화를 걸 수 없어 연락처는 번호를 끌어서 복사하게만
 * 두고, 비밀 대화는 휴대폰에서만 연다.
 */
function CardBubble({
  card,
  me,
  onFriend,
}: {
  card: Exclude<BubblePayload, { kind: 'plain' }>;
  me: string;
  onFriend: (username: string) => void;
}) {
  const [photo, setPhoto] = useState<string | null>(null);
  const imageUrl = card.kind === 'friend' ? card.imageUrl : null;
  useEffect(() => {
    if (imageUrl !== null) void window.binu.cardPhoto(imageUrl).then(setPhoto);
  }, [imageUrl]);
  if (card.kind === 'friend') {
    const mine = card.username === me;
    return (
      <button
        type="button"
        className="bubble card"
        disabled={mine}
        onClick={() => onFriend(card.username)}
      >
        <span className="card-row">
          <Avatar size={36} photo={photo} />
          <span className="card-text">
            <span className="card-name">
              <b>{card.nickname}</b> <small>@{card.handle ?? card.username}</small>
            </span>
            {card.bio ? <small>{card.bio}</small> : null}
          </span>
        </span>
        {mine ? null : <span className="card-foot">눌러서 대화하기</span>}
      </button>
    );
  }
  const [glyph, title, line] =
    card.kind === 'contact'
      ? ['👤', card.name, card.phone ?? '번호 없음']
      : ['🔒', '비밀 대화', '휴대폰에서 열어 주세요'];
  return (
    <div className="bubble card">
      <span className="card-row">
        <span className="card-glyph" aria-hidden>
          {glyph}
        </span>
        <span className="card-text">
          <b className="card-name">{title}</b>
          <small>{line}</small>
        </span>
      </span>
    </div>
  );
}

function Jamo({ text }: { text: string }) {
  return text
    .split(/([ㄱ-ㆎ]+)/)
    .map((part, i) => (i % 2 === 1 ? <span key={i} className="jamo">{part}</span> : part));
}

/** 글 속 주소는 눌러서 연다. 휴대폰처럼 바로 열지 않고 주소를 보여 주고 묻는다(피싱 링크 실수 방지). */
function LinkedText({ text }: { text: string }) {
  let at = 0;
  const parts: ReactNode[] = [];
  for (const { start, end, url } of findLinks(text)) {
    parts.push(
      <Jamo key={at} text={text.slice(at, start)} />,
      <a
        key={`link${start}`}
        href={url}
        onClick={(e) => {
          e.preventDefault();
          if (window.confirm(`이 링크로 이동할까요?\n\n${url}`)) void window.binu.openLink(url);
        }}
      >
        {text.slice(start, end)}
      </a>,
    );
    at = end;
  }
  return [...parts, <Jamo key="end" text={text.slice(at)} />];
}

/** 새 버전 안내 줄 — 켤 때와 6시간마다 본다(PC 앱은 며칠씩 켜 둔다). '나중에' 는 이번 실행 동안만. */
function UpdateBanner() {
  const [update, setUpdate] = useState<{ url: string; required: boolean } | null>(null);
  const [later, setLater] = useState(false);
  useEffect(() => {
    const check = () => void window.binu.update().then(setUpdate);
    check();
    const timer = setInterval(check, 6 * 60 * 60_000);
    return () => clearInterval(timer);
  }, []);
  if (update === null || (later && !update.required)) return null;
  return (
    <div className="banner">
      {update.required ? '업데이트가 필요해요' : '새 버전이 나왔어요'}
      <span>
        <button type="button" onClick={() => void window.binu.openLink(update.url)}>
          업데이트
        </button>
        {update.required ? null : (
          <button type="button" onClick={() => setLater(true)}>
            나중에
          </button>
        )}
      </span>
    </div>
  );
}

const keyOf = (m: PcMessage) => `${m.from}/${m.id}`;

/** 언어팩을 받아도 된다고 했다. */
const PACKS_OK_KEY = 'binu-translate-packs-ok';

/** 화면에 그릴 줄 — 수정본은 원래 글에 얹고, 댓글은 원래 글 아래로 모은다(휴대폰과 같은 함수). */
function viewOf(messages: PcMessage[]) {
  const rows = messages.map((m) => ({
    messageId: m.id,
    senderId: m.from,
    bodyText: m.text,
    timestamp: m.ts,
    status: m.status,
    m,
  }));
  const edits = foldMessageEdits(rows);
  const comments = foldComments(edits.rows, { keepOrphans: true });
  // 마지막 수정이 안 나갔으면 원래 글 아래에 알린다(화면은 고치기 전 글 그대로다).
  const editFailed = new Set<string>();
  for (const m of messages) {
    const edit = m.mine ? decodeEditBodyText(m.text) : null;
    if (edit === null) continue;
    if (m.status === 'failed') editFailed.add(edit.targetId);
    else editFailed.delete(edit.targetId);
  }
  const shown = (r: (typeof rows)[number]): PcMessage => ({ ...r.m, text: r.bodyText });
  return {
    rows: comments.rows.map(shown),
    commentsOf: new Map([...comments.commentsOf].map(([id, list]) => [id, list.map(shown)])),
    lost: comments.orphanIds,
    edited: edits.editedIds,
    editFailed,
  };
}

/** 말풍선 아래 — 달린 반응(누르면 나도 · 다시 누르면 취소)과 '댓글 N'(누르면 펼친다). */
function UnderBubble({
  m,
  me,
  comments,
  nameOf,
  onReact,
}: {
  m: PcMessage;
  me: string;
  comments: PcMessage[];
  nameOf: (id: string) => string;
  onReact: (emoji: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const map = (m.reactions ?? {}) as ReactionMap;
  const { counts, mine } = summarize(map, me);
  const { count } = commentCountOf(comments);
  const given = REACTION_ORDER.filter((e) => counts[e] > 0);
  if (given.length === 0 && count === 0) return null;
  return (
    <>
      <div className="under">
        {given.map((e) => (
          <button
            key={e}
            type="button"
            className={mine === e ? 'chip on' : 'chip'}
            title={Object.keys(map).filter((u) => map[u] === e).map(nameOf).join(', ')}
            aria-label={`${reactionLabel(e)} ${counts[e]}`}
            aria-pressed={mine === e}
            onClick={() => onReact(e)}
          >
            {REACTION_GLYPH[e]} {counts[e]}
          </button>
        ))}
        {count > 0 ? (
          <button type="button" className="chip" aria-expanded={open} onClick={() => setOpen(!open)}>
            댓글 {count}
          </button>
        ) : null}
      </div>
      {open && count > 0 ? (
        <ul className="comments">
          {comments.map((c) => (
            <li key={`${c.from}/${c.id}`}>
              <b>{nameOf(c.from)}</b>
              <span>
                <Translated text={editableTextOf(c.text ?? '')} fades={c.ttl !== undefined}>
                  {(text) => <LinkedText text={text} />}
                </Translated>
              </span>
              <time>{timeOf(c.ts)}</time>
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

/** 작성 중 — 휴대폰처럼 맨 아래에 그 사람의 마스티콘과 움직이는 점 세 개. */
function TypingRow({ typers }: { typers: PcTyper[] }) {
  if (typers.length === 0) return null;
  return (
    <div className="typing" aria-label={`${typers.map((t) => t.name).join(', ')} 입력 중`}>
      {typers.slice(0, 3).map((t) => (
        <MasticonFace key={t.name} id={t.masticon} size={30} />
      ))}
      <span className="typing-dots" aria-hidden>
        <i />
        <i />
        <i />
      </span>
    </div>
  );
}

interface MenuAt {
  m: PcMessage;
  x: number;
  y: number;
}

/** 누른 자리에 뜨는 메뉴 — 바깥 · Esc 로 닫는다. */
function PopMenu({
  x,
  y,
  label,
  onClose,
  children,
}: {
  x: number;
  y: number;
  label: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  useLayoutEffect(() => {
    // 창 밖으로 나가지 않게 — 그려 본 크기로 자리를 다시 잡는다.
    const { width, height } = box.current!.getBoundingClientRect();
    setPos({
      left: Math.max(8, Math.min(x, window.innerWidth - width - 8)),
      top: Math.max(8, Math.min(y, window.innerHeight - height - 8)),
    });
    box.current!.focus(); // Tab 으로 바로 메뉴 안을 옮겨 다니게
  }, [x, y]);
  useEffect(() => {
    const onKey = (e: { key: string }) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div
      className="menu-back"
      onClick={onClose}
      onContextMenu={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div
        ref={box}
        className="msg-menu"
        role="menu"
        tabIndex={-1}
        aria-label={label}
        style={pos}
        onClick={(e) => e.stopPropagation()}
      >
        {children}
      </div>
    </div>
  );
}

/** 메시지 메뉴(⋯ · 오른쪽 클릭). */
function MessageMenu({
  at,
  me,
  canPost,
  onClose,
  onReact,
  onReply,
  onEdit,
  onSave,
  onRemove,
}: {
  at: MenuAt;
  me: string;
  canPost: boolean;
  onClose: () => void;
  onReact: (emoji: string) => void;
  onReply: () => void;
  onEdit: () => void;
  onSave: () => void;
  onRemove: (everyone: boolean) => void;
}) {
  const { m } = at;
  const arrived = m.status === 'sent' || m.status === 'received';
  const item = (label: string, run: () => void, danger = false) => (
    <button
      type="button"
      role="menuitem"
      className={danger ? 'danger' : undefined}
      onClick={() => {
        onClose();
        run();
      }}
    >
      {label}
    </button>
  );
  const { mine } = summarize((m.reactions ?? {}) as ReactionMap, me);
  return (
    <PopMenu x={at.x} y={at.y} label="메시지 메뉴" onClose={onClose}>
      {arrived ? (
        <div className="msg-menu-react">
          {REACTION_ORDER.map((e) => (
            <button
              key={e}
              type="button"
              role="menuitem"
              className={mine === e ? 'on' : undefined}
              aria-label={reactionLabel(e)}
              onClick={() => {
                onClose();
                onReact(e);
              }}
            >
              {REACTION_GLYPH[e]}
            </button>
          ))}
        </div>
      ) : null}
      {canPost && (m.media || m.text !== null) ? item('답장', onReply) : null}
      {canPost &&
      m.status === 'sent' &&
      m.ttl === undefined &&
      canEditMessage({ senderId: m.from, bodyText: m.text, status: m.status }, me)
        ? item('수정', onEdit)
        : null}
      {m.media && !m.media.locked
        ? item(`${MEDIA_LABEL[m.media.kind]} 저장`, onSave)
        : null}
      {item('이 PC에서만 삭제', () => onRemove(false))}
      {m.mine && m.status === 'sent' ? item('모두에게서 삭제', () => onRemove(true), true) : null}
    </PopMenu>
  );
}

function Avatar({
  size = 46,
  online,
  photo,
}: {
  size?: number;
  online?: boolean;
  photo?: string | null;
}) {
  const s = size / 46;
  return (
    <span className="avatar" style={{ width: size, height: size, borderRadius: Math.round(4 * s) }}>
      {photo ? (
        <img src={photo} alt="" />
      ) : (
        <svg
          width={Math.round(26 * s)}
          height={Math.round(27 * s)}
          viewBox="0 0 373 394"
          aria-hidden
        >
          <path d={MARK} fill="currentColor" />
        </svg>
      )}
      {online !== undefined ? (
        <span className={online ? 'avatar-badge on' : 'avatar-badge'} />
      ) : null}
    </span>
  );
}

const timeOf = (ts: number) =>
  new Date(ts).toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' });
/** 목록 시간 — 오늘이면 09:11, 아니면 11월 24일 (휴대폰 채팅 목록과 같게). */
const listTimeOf = (ts: number) =>
  new Date(ts).toDateString() === new Date().toDateString()
    ? new Date(ts).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false })
    : new Date(ts).toLocaleDateString('ko-KR', { month: 'long', day: 'numeric' });

export function App() {
  const [snap, setSnap] = useState<PcSnapshot | null>(null);
  const refresh = useCallback(() => void window.binu.snapshot().then(setSnap), []);
  useEffect(() => {
    refresh();
    const off = window.binu.onChanged(refresh);
    return () => off();
  }, [refresh]);
  if (snap === null) return null;
  return snap.phase === 'linked' ? <Main snap={snap} /> : <Pairing snap={snap} />;
}

// ── 연결 ────────────────────────────────────────────────────────────────────

function useRemaining(expiresAt: string | null): string {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (expiresAt === null) return undefined;
    const t = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(t);
  }, [expiresAt]);
  if (expiresAt === null) return '';
  const s = Math.max(0, Math.round((Date.parse(expiresAt) - now) / 1_000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function Pairing({ snap }: { snap: PcSnapshot }) {
  const [image, setImage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const qrText = snap.qr?.text ?? null;
  const remaining = useRemaining(snap.qr?.expiresAt ?? null);
  useEffect(() => {
    if (qrText === null) {
      setImage(null);
      return;
    }
    void QRCode.toDataURL(qrText, { margin: 1, width: 280, errorCorrectionLevel: 'M' }).then(
      setImage,
    );
  }, [qrText]);
  const pair = () => {
    setBusy(true);
    void window.binu.pair().finally(() => setBusy(false));
  };
  const devServer = snap.server.includes('dev.') || snap.server.includes('127.0.0.1');

  return (
    // 휴대폰 첫 화면과 같은 구성 — 검정 바탕의 로고 + 라임 패널
    <div className="pairing">
      <section className="hero">
        <svg className="hero-mark" viewBox="0 0 373 394" aria-hidden>
          <path d={MARK} fill="currentColor" />
        </svg>
        <h1 className="wordmark brand">BINU</h1>
      </section>
      <section className="pair-panel">
        {snap.qr !== null ? (
          <>
            <h2 className="pair-title">휴대폰으로 QR 코드를 스캔해 주세요</h2>
            {image !== null ? (
              <img className="qr" src={image} alt="연결 QR 코드" />
            ) : (
              <div className="qr" />
            )}
            <p className="pair-lead">휴대폰 BINU › 설정 › PC 연결</p>
            <p className="pair-sub">{remaining} 뒤에 만료돼요</p>
            <div className="row">
              <button type="button" className="dark" onClick={pair} disabled={busy}>
                새 QR 만들기
              </button>
              {devServer ? (
                <button type="button" className="dark" onClick={() => void window.binu.copyQr()}>
                  QR 내용 복사 (개발용)
                </button>
              ) : null}
            </div>
          </>
        ) : (
          <>
            <h2 className="pair-title">휴대폰 BINU와 연결하기</h2>
            <p className="pair-lead">
              연결하면 PC에서도 일반 채팅을 할 수 있어요.{'\n'}휴대폰이 꺼져 있어도 계속 주고받을 수
              있어요.
            </p>
            <button type="button" className="dark" onClick={pair} disabled={busy}>
              QR 코드 만들기
            </button>
          </>
        )}
        {snap.notice !== null ? <p className="pair-notice">{snap.notice}</p> : null}
        <p className="pair-sub">{snap.server}</p>
      </section>
    </div>
  );
}

// ── 찾기 ────────────────────────────────────────────────────────────────────

/** 맞은 곳만 라임으로. 한 줄이라 뒤쪽에서 맞았으면 그 조금 앞부터 보인다. */
function Marked({ text, q, cut = false }: { text: string; q: string; cut?: boolean }) {
  const line = text.replace(/\s+/g, ' ');
  const at = line.toLowerCase().indexOf(q);
  if (at < 0) return <Jamo text={line} />;
  const from = cut && at > 10 ? at - 8 : 0;
  return (
    <>
      {from > 0 ? '…' : null}
      <Jamo text={line.slice(from, at)} />
      <mark>
        <Jamo text={line.slice(at, at + q.length)} />
      </mark>
      <Jamo text={line.slice(at + q.length)} />
    </>
  );
}

/** 채팅 목록 검색 결과 — 방마다 하나. 글이 맞은 방을 누르면 그 글로 간다. */
function FoundRooms({
  query,
  snap,
  room,
  onOpen,
}: {
  query: string;
  snap: PcSnapshot;
  room: string | null;
  onOpen: (f: PcFound) => void;
}) {
  const [found, setFound] = useState<{ q: string; list: PcFound[] } | null>(null);
  useEffect(() => {
    let stale = false;
    const timer = setTimeout(
      () =>
        void window.binu.find(query).then((list) => {
          if (!stale) setFound({ q: queryOf(query), list });
        }),
      150,
    );
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [query, snap.rooms]);
  return (
    <ul className="rooms" aria-label="검색 결과">
      {found?.list.map((f) => {
        const r = snap.rooms.find((x) => x.peer === f.room);
        if (r === undefined) return null;
        return (
          <li key={f.room}>
            <button
              type="button"
              className={f.room === room ? 'room active' : 'room'}
              onClick={() => onOpen(f)}
            >
              <Avatar />
              <span className="room-body">
                <span className="room-top">
                  <span className="room-name">
                    {f.text === null ? <Marked text={r.name} q={found.q} /> : r.name}
                  </span>
                  {f.ts > 0 ? <span className="room-time">{listTimeOf(f.ts)}</span> : null}
                </span>
                <span className="room-last">
                  {f.text === null ? (
                    <Jamo text={r.last} />
                  ) : (
                    <Marked text={f.text} q={found.q} cut />
                  )}
                </span>
              </span>
            </button>
          </li>
        );
      })}
      {found?.list.length === 0 ? <li className="muted pad">찾는 대화가 없어요</li> : null}
    </ul>
  );
}

/** 대화방 머리줄 자리의 검색 줄 — 휴대폰과 같은 순서 · 말. Enter = 더 오래된 글, Shift+Enter = 더 새 글. */
function FindBar({
  q,
  at,
  total,
  onQuery,
  onStep,
  onClose,
  field,
}: {
  q: string;
  at: number;
  total: number;
  onQuery: (q: string) => void;
  onStep: (delta: number) => void;
  onClose: () => void;
  field: RefObject<HTMLInputElement | null>;
}) {
  return (
    <header className="conv-head find-head" role="search">
      <div className="find-field">
        <Icon name="search" size={16} />
        <input
          ref={field}
          value={q}
          autoFocus
          maxLength={200}
          placeholder="대화 내용 검색"
          aria-label="대화 내용 검색"
          onChange={(e) => onQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'Escape') onClose();
            if (e.key === 'Enter') onStep(e.shiftKey ? -1 : 1);
          }}
        />
        {q.trim() === '' ? null : (
          <span
            className="find-count"
            role="status"
            aria-label={total === 0 ? '결과 없음' : `${total}개 중 ${at + 1}번째`}
          >
            {total === 0 ? '결과 없음' : `${at + 1}/${total}`}
          </span>
        )}
      </div>
      <button
        type="button"
        className="icon-btn"
        aria-label="이전 결과"
        title="이전 결과"
        disabled={total === 0}
        onClick={() => onStep(1)}
      >
        <Icon name="up" />
      </button>
      <button
        type="button"
        className="icon-btn"
        aria-label="다음 결과"
        title="다음 결과"
        disabled={total === 0}
        onClick={() => onStep(-1)}
      >
        <Icon name="down" />
      </button>
      <button type="button" className="icon-btn" aria-label="검색 닫기" title="검색 닫기" onClick={onClose}>
        ✕
      </button>
    </header>
  );
}

// ── 대화 ────────────────────────────────────────────────────────────────────

function Main({ snap }: { snap: PcSnapshot }) {
  const [room, setRoom] = useState<string | null>(snap.rooms[0]?.peer ?? null);
  const roomNow = useRef(room);
  roomNow.current = room;
  const [messages, setMessages] = useState<PcMessage[]>([]);
  /** `messages` 가 어느 방의 것인가 — 방을 바꾼 직후에는 아직 앞 방의 글이다. */
  const [loaded, setLoaded] = useState<string | null>(null);
  /** 열어 둔 콕 채팅 · 반응하려는 콕. */
  const [pokeRoom, setPokeRoom] = useState<string | null>(null);
  const [pokeId, setPokeId] = useState<string | null>(null);
  const [motion, setMotionMode] = useState(motionMode);
  const [motionSpace, setMotionSpace] = useState(0);
  const [draft, setDraft] = useState('');
  const [viewing, setViewing] = useState<Viewing | null>(null);
  const [menuAt, setMenuAt] = useState<MenuAt | null>(null);
  /** 고치는 중인 내 글 — `before` 는 그 전에 입력창에 쓰던 글(끝나면 되돌린다). */
  const [editing, setEditing] = useState<{ m: PcMessage; before: string } | null>(null);
  const [recipes, setRecipes] = useState<Record<string, unknown>>({});
  const view = useMemo(() => viewOf(messages), [messages]);
  const [tab, setTab] = useState<'chats' | 'friends'>('chats');
  const [menu, setMenu] = useState(false);
  const [roomMenuAt, setRoomMenuAt] = useState<{ x: number; y: number } | null>(null);
  const [dialog, setDialog] = useState<
    'group' | 'invite' | 'info' | 'files' | 'blocked' | 'events' | null
  >(null);
  const [picker, setPicker] = useState(false);
  const [replyTo, setReplyTo] = useState<{ quote: ReplyQuoteWire; name: string } | null>(null);
  const [typers, setTypers] = useState<PcTyper[]>([]);
  /** 사라지는 메시지 초 — 휴대폰처럼 하나 보내면 다시 꺼진다(0 = 끔). */
  const [ttl, setTtl] = useState(0);
  /** 초를 바꾼 횟수 — 파일을 올리는 사이 쓰거나 끈 초를 되살리지 않게. */
  const ttlPicks = useRef(0);
  const pickTtl = (sec: number) => {
    ttlPicks.current += 1;
    setTtl(sec);
  };
  const [ttlMenuAt, setTtlMenuAt] = useState<{ x: number; y: number } | null>(null);
  /** 번역을 켠 방 → 보여 줄 언어. 껐다 켜면 원문이다(휴대폰과 같다). */
  const [langs, setLangs] = useState<Record<string, TranslateLang>>({});
  const [langMenuAt, setLangMenuAt] = useState<{ x: number; y: number } | null>(null);
  /** 언어팩을 받는 중인 방. */
  const [gettingPack, setGettingPack] = useState<string | null>(null);
  useEffect(() => forgetTranslations, []);
  const translateTo = async (lang: TranslateLang | null) => {
    if (room === null || loaded !== room) return;
    if (lang === null) return setLangs(({ [room]: _off, ...rest }) => rest);
    const sources = langsIn([...view.rows, ...[...view.commentsOf.values()].flat()]);
    const bytes = await window.binu.translateMissing(sources, lang);
    // 지금 받을 것이 없어도 처음 켤 때는 묻는다 — 켜 두면 다른 언어가 나올 때 알아서 받는다.
    if (bytes > 0 || localStorage.getItem(PACKS_OK_KEY) === null) {
      const ask =
        bytes > 0
          ? `번역 언어팩을 받을까요? (약 ${Math.ceil(bytes / 1e6)}MB)\n\n한 번만 받으면 인터넷 없이도 이 PC 안에서 번역해요. 대화에 다른 언어가 나오면 그 언어팩도 받아요. 메시지는 PC 밖으로 나가지 않아요.`
          : '번역을 켤까요?\n\n대화에 다른 언어가 나오면 언어팩을 받아요. (언어마다 약 25 - 70MB) 한 번만 받으면 인터넷 없이도 이 PC 안에서 번역해요. 메시지는 PC 밖으로 나가지 않아요.';
      if (!window.confirm(ask)) return;
      localStorage.setItem(PACKS_OK_KEY, '1');
    }
    if (bytes > 0) {
      setGettingPack(room);
      const ok = await window.binu.translatePrepare(sources, lang);
      setGettingPack((now) => (now === room ? null : now));
      if (!ok) {
        // 이미 있는 언어팩으로 옮길 수 있는 글이 있으면 켠다 — 나머지는 원문으로 둔다.
        const left = await Promise.all(
          sources.filter((s) => s !== lang).map((s) => window.binu.translateMissing([s], lang)),
        );
        const some = left.includes(0);
        window.alert(
          some
            ? '받지 못한 언어팩이 있어 그 언어는 원문으로 보여요. 인터넷 연결을 확인해 주세요'
            : '언어팩을 받지 못했어요. 인터넷 연결을 확인하고 다시 시도해 주세요',
        );
        if (!some) return;
      }
    }
    retryFailed();
    setLangs((prev) => ({ ...prev, [room]: lang }));
  };
  /** 채팅 목록 검색어. */
  const [query, setQuery] = useState('');
  /** 방 안 검색 — at = 보고 있는 글(null 이면 가장 최근에 맞은 글). */
  const [find, setFind] = useState<{ room: string; q: string; at: string | null } | null>(null);
  const finding = find !== null && find.room === room && loaded === room ? find : null;
  const findQ = finding === null ? '' : queryOf(finding.q);
  const hits = useMemo(
    () => view.rows.filter((m) => foundText(m.text, findQ) !== null).map(keyOf).reverse(),
    [view, findQ],
  );
  const hitAt = Math.max(0, hits.indexOf(finding?.at ?? ''));
  const hit = hits[hitAt];
  const findField = useRef<HTMLInputElement>(null);
  const openFind = () => {
    if (room === null) return;
    setFind((f) => f ?? { room, q: '', at: null });
    findField.current?.select();
  };
  const bottom = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);

  const load = useCallback((r: string) => {
    void window.binu.messages(r).then((rows) => {
      setMessages(rows);
      setLoaded(r);
    });
    void window.binu.read(r);
  }, []);
  useEffect(() => {
    // 앞 방의 이름 · 초대 창이 다른 방에 남으면 그 방을 바꿔 버린다.
    setDialog((d) => (d === 'info' || d === 'invite' || d === 'files' ? null : d));
    setFind((f) => (f?.room === room ? f : null));
    if (room === null) {
      setMessages([]);
      void window.binu.read(null);
      return undefined;
    }
    setPokeRoom(null);
    load(room);
    setReplyTo(null);
    setPicker(false);
    setMenuAt(null);
    setRoomMenuAt(null);
    setViewing(null);
    setMediaNote(null);
    pickTtl(0);
    setTtlMenuAt(null);
    setLangMenuAt(null);
    stopEdit();
    const off = window.binu.onRoom((changed) => {
      if (changed === room) load(room);
    });
    const loadTypers = () => void window.binu.typers(room).then(setTypers);
    loadTypers();
    const offTyping = window.binu.onTyping((changed) => {
      if (changed === room) loadTypers();
    });
    window.addEventListener('blur', stopTyping);
    return () => {
      off();
      offTyping();
      window.removeEventListener('blur', stopTyping);
      stopTyping();
    };
  }, [room, load]);
  // 내가 쓰는 중 — 휴대폰과 같게 3초마다 다시 알리고, 비우거나 · 보내거나 · 방 · 창을 떠나면 멈춘다.
  const typingIn = useRef<{ room: string; at: number } | null>(null);
  function stopTyping() {
    const was = typingIn.current;
    typingIn.current = null;
    if (was !== null) void window.binu.typing(was.room, false);
  }
  const noteTyping = (text: string) => {
    if (room === null) return;
    if (text.trim() === '') return stopTyping();
    if (Date.now() - (typingIn.current?.at ?? 0) < 3_000) return;
    typingIn.current = { room, at: Date.now() };
    void window.binu.typing(room, true);
  };
  // 작성 중 표시 · 라임이 카드가 마지막 글을 가리지 않게 — 맨 아래를 보고 있을 때만 따라 내려간다.
  const limeCard = room === null ? undefined : snap.lime.cards[room];
  const grew = typers.length > 0 || limeCard !== undefined;
  useEffect(() => {
    const list = bottom.current?.parentElement;
    if (grew && list && list.scrollHeight - list.scrollTop - list.clientHeight < 160)
      bottom.current?.scrollIntoView({ block: 'end' });
  }, [grew, typers.length, limeCard?.s.id]);
  // 새 글이 왔을 때만 맨 아래로 — 반응 · 읽음 · 수정으로 화면이 바뀔 때는 보던 자리에 둔다.
  const last = view.rows[view.rows.length - 1];
  const lastKey = last ? `${room}/${last.from}/${last.id}` : room;
  useEffect(() => {
    // 찾은 글을 보는 동안에는 남이 새 글을 보내도 그 자리에 둔다.
    if (hit === undefined || last?.mine) bottom.current?.scrollIntoView({ block: 'end' });
  }, [lastKey, picker, replyTo, editing]);
  // 아바타가 설 자리를 만들 때만 — 끝나서 걷을 때는 그사이 위로 올라가 읽던 자리에 둔다.
  useEffect(() => {
    if (motionSpace > 0 && hit === undefined) bottom.current?.scrollIntoView({ block: 'end' });
  }, [motionSpace]);
  // 찾은 글로 — 위의 '맨 아래로' 다음에 있어야 방을 열면서 찾아갈 때 이 자리가 남는다.
  useEffect(() => {
    list.current?.querySelector('.msg.hit')?.scrollIntoView({ block: 'center' });
  }, [find, hit]);
  useEffect(() => {
    const onFind = (e: globalThis.KeyboardEvent) => {
      // 한글 자판에서는 key 가 'ㄹ' 이라 자리(code)로 본다.
      const mod = navigator.platform.startsWith('Mac') ? e.metaKey : e.ctrlKey;
      if (!mod || e.code !== 'KeyF' || dialog !== null || viewing !== null) return;
      e.preventDefault();
      openFind();
    };
    window.addEventListener('keydown', onFind);
    return () => window.removeEventListener('keydown', onFind);
  });
  // 글을 쓴 사람들(과 나 · 상대)의 꾸민 아바타 조합 — 아바타 이모티콘 · 모션 · 콕 채팅.
  const avatarUsers = [
    ...new Set([
      ...(snap.me === null ? [] : [snap.me]),
      ...(room === null || room.startsWith('g_') ? [] : [room]),
      ...view.rows.map((m) => m.from),
      ...(snap.pokes?.rooms.map((r) => r.peer) ?? []),
    ]),
  ]
    .slice(0, 100)
    .join('\n');
  useEffect(() => {
    if (avatarUsers === '') return;
    void window.binu
      .recipes(avatarUsers.split('\n'))
      .then((r) => setRecipes((prev) => ({ ...prev, ...r })));
  }, [avatarUsers, snap.online, room, picker]);

  const startEdit = (m: PcMessage) => {
    setReplyTo(null);
    setPicker(false);
    setEditing({ m, before: editing?.before ?? draft });
    setDraft(editableTextOf(m.text ?? ''));
    input.current?.focus();
  };
  function stopEdit() {
    if (editing !== null) setDraft(editing.before);
    setEditing(null);
  }
  // 고치는 사이 그 글이 지워졌으면(휴대폰에서 삭제 등) 수정을 접는다 — 지운 글을 인용한 수정본이 나가지 않게.
  useEffect(() => {
    if (editing && !view.rows.some((m) => m.id === editing.m.id && m.mine)) stopEdit();
    // 크게 보던 사진이 사라졌다(사라지는 메시지 · 삭제).
    if (viewing && !view.rows.some((m) => m.id === viewing.id)) setViewing(null);
  }, [view]);
  const send = () => {
    const text = draft.trim();
    if (room === null || text.length === 0) return;
    stopTyping();
    if (editing !== null) {
      const { m } = editing;
      const now = editableTextOf(m.text ?? '');
      if (text !== now) {
        const body = encodeEditBodyText({ messageId: m.id, senderId: m.from }, now, text);
        void window.binu.send(room, body);
      }
      stopEdit();
      return;
    }
    setDraft('');
    setReplyTo(null);
    pickTtl(0);
    void window.binu.send(room, replyTo ? encodeReplyBodyText(replyTo.quote, text) : text, ttl);
  };
  const sendSticker = (body: string) => {
    setPicker(false);
    pickTtl(0);
    if (room !== null) void window.binu.send(room, body, ttl);
  };
  const nameOf = (id: string) =>
    id.toLowerCase() === snap.me?.toLowerCase()
      ? '나'
      : (messages.find((x) => x.from.toLowerCase() === id.toLowerCase())?.name ?? id);
  /**
   * 휴대폰처럼 — 미디어는 빈 인용, 답장의 답장은 안쪽 본문만(quoteFromMessage). 사라지는 글은 원문을 싣지 않는다 —
   * 답장에 실린 글은 안 사라진다. 카드는 이름만 — 받는 앱은 인용을 그대로 보여 준다.
   */
  const reply = (m: PcMessage) => {
    const text = m.text ?? '';
    const bodyText = m.ttl === undefined ? (cardLabelOf(text) ?? text) : '사라지는 메시지';
    const quote = m.media
      ? { messageId: m.id, senderId: m.from, snippet: '' }
      : quoteFromMessage({ messageId: m.id, senderId: m.from, bodyText });
    stopEdit();
    setReplyTo({ quote, name: nameOf(m.from) });
    input.current?.focus();
  };
  const react = (m: PcMessage, emoji: string) => {
    if (room !== null) void window.binu.react(room, m.id, emoji);
  };
  const save = async (id: string) => {
    if (room === null) return;
    const r = await window.binu.saveMedia(room, id);
    if (r === 'failed') window.alert('저장하지 못했어요. 다시 시도해 주세요');
  };
  const remove = (m: PcMessage, everyone: boolean) => {
    const ask = everyone
      ? '모두에게서 삭제할까요? 상대 화면에서도 지워져요.'
      : '이 PC에서만 삭제할까요? 휴대폰에는 남아 있어요.';
    if (room === null || !window.confirm(ask)) return;
    if (editing?.m.id === m.id) stopEdit();
    void window.binu.remove(room, m.id, m.from, everyone);
  };
  // 사진 · 동영상 · 파일 — 고르기 · 끌어다 놓기. 올리는 동안 버튼을 막고, 못 보낸 것은 아래에 알린다.
  const [uploading, setUploading] = useState(false);
  const [mediaNote, setMediaNote] = useState<string | null>(null);
  const sendMedia = async (run: () => Promise<{ problems: string[]; sent: number }>) => {
    setUploading(true);
    setMediaNote(null);
    pickTtl(0);
    const picks = ttlPicks.current;
    let sent = 0;
    try {
      const r = await run();
      sent = r.sent;
      setMediaNote(r.problems.length > 0 ? r.problems.join('\n') : null);
    } finally {
      setUploading(false);
      // 하나도 안 나갔다(고르기를 닫음 · 모두 거절) — 켜 둔 초를 돌려놓는다. 다음 글이 안 사라지는 글로 나가지 않게.
      if (sent === 0 && ttlPicks.current === picks) setTtl(ttl);
    }
  };
  const onDrop = (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    const files = [...e.dataTransfer.files];
    if (room !== null && files.length > 0 && !uploading && canPost) {
      void sendMedia(() => window.binu.dropMedia(room, files, ttl));
    }
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Escape') {
      stopEdit();
      setReplyTo(null);
      setPicker(false);
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send();
    }
  };
  // 보고 있던 단톡이 목록에서 빠지면(나감 · 내보내짐) 닫는다. 1:1 은 글이 없어도 열어 둘 수 있다.
  const openGroup = useRef<string | null>(null);
  useEffect(() => {
    if (snap.rooms.some((r) => r.peer === room && r.group !== null)) openGroup.current = room;
    else if (room !== null && openGroup.current === room) setRoom(null);
  }, [snap.rooms, room]);
  const closeMenu = useCallback(() => setMenuAt(null), []);
  const closeRoomMenu = useCallback(() => setRoomMenuAt(null), []);
  const closeTtlMenu = useCallback(() => setTtlMenuAt(null), []);
  const closeLangMenu = useCallback(() => setLangMenuAt(null), []);
  const closeViewer = useCallback(() => setViewing(null), []);
  const openChat = (peer: string) => {
    if (peer === snap.me) return;
    setTab('chats');
    setRoom(peer);
  };
  /** 친구 카드를 눌렀다 — 친구면 대화를 열고, 아니면 추가할지 묻는다. 이름은 카드 말고 서버 것을 쓴다. */
  const openFriend = async (username: string) => {
    const found = await window.binu.search(username).catch(() => []);
    if (roomNow.current !== room) return; // 찾는 사이 다른 방으로 옮겼다
    const p = found.find((x) => x.username === username);
    if (p === undefined) return window.alert('친구를 찾지 못했어요. 잠시 뒤 다시 해 주세요');
    if (p.relation === 'friend') return openChat(username);
    if (p.relation === 'requested') return window.alert('이미 친구 요청을 보냈어요');
    const incoming = p.relation === 'incoming';
    const ask = incoming
      ? `${p.nickname}님이 친구 요청을 보냈어요.\n\n수락할까요?`
      : `${p.nickname}님은 아직 친구가 아니에요.\n\n친구로 추가할까요?`;
    if (!window.confirm(ask)) return;
    const ok = await window.binu.addFriend(username).catch(() => false);
    const done = incoming ? '친구 요청을 수락했어요' : '친구 추가를 요청했어요';
    window.alert(ok ? done : '추가하지 못했어요. 잠시 뒤 다시 해 주세요');
  };
  // 알림을 눌렀다 — '' 이면 친구 소식이다.
  const openPoke = (id: string) => {
    setTab('chats');
    setRoom(null);
    setPokeRoom(id);
  };
  /** 나간 단톡 — 일정에는 남아 있지만 열 방이 없다. */
  const leftGroup = (r: string | undefined) =>
    r !== undefined && r.startsWith('g_') && !snap.rooms.some((x) => x.peer === r);
  useEffect(() =>
    window.binu.onOpen((r) => {
      if (r === '') setTab('friends');
      else if (r.startsWith('pk_')) openPoke(r);
      else if (!leftGroup(r)) openChat(r);
    }),
  );
  const poke = snap.pokes?.rooms.find((r) => r.id === pokeRoom) ?? null;
  const incomingPoke = snap.pokes?.incoming.find((p) => p.id === pokeId) ?? null;
  const unlink = () => {
    if (window.confirm('이 PC의 연결을 해제할까요? PC에 있는 대화가 지워져요.'))
      void window.binu.unlink();
  };
  const rooms =
    room !== null && !snap.rooms.some((r) => r.peer === room)
      ? [
          {
            peer: room,
            name: room,
            last: '',
            ts: 0,
            unread: 0,
            group: null,
            muted: false,
            pinned: false,
            pending: null,
          },
          ...snap.rooms,
        ]
      : snap.rooms;
  const current = rooms.find((r) => r.peer === room);
  const roomName = current?.name ?? room;
  const group = current?.group ?? null;
  const hidden = room !== null && (snap.hide.rooms[room] ?? snap.hide.all);
  const canPost = group?.canPost !== false && !hidden;
  const unread = snap.rooms.reduce((n, r) => n + r.unread, 0);
  const blocked = !group && snap.blocked?.some((b) => b.username === room) === true;
  const block = async () => {
    if (room === null) return;
    const ask = `${roomName}님을 차단할까요? 서로 친구가 끊기고, 차단을 풀어도 친구는 다시 추가해야 해요.`;
    if (!blocked && !window.confirm(ask)) return;
    if (!(await window.binu.block(room, !blocked)))
      window.alert('처리하지 못했어요. 다시 시도해 주세요');
  };
  const clearRoom = () => {
    if (room !== null && window.confirm('이 PC에서 대화를 지울까요? 휴대폰에는 남아 있어요.'))
      void window.binu.clearRoom(room);
  };
  const leaveRoom = () => {
    const ask = group
      ? '단톡방에서 나갈까요? 휴대폰 BINU 앱을 열면 나가지고, 휴대폰의 대화도 지워져요.'
      : '대화방에서 나갈까요? 휴대폰의 대화도 지워져요.';
    if (room === null || !window.confirm(ask)) return;
    void window.binu.leaveRoom(room);
    if (!group) setRoom(null);
  };
  const roomItem = (label: string, run: () => void, danger = false) => (
    <button
      type="button"
      role="menuitem"
      className={danger ? 'danger' : undefined}
      onClick={() => {
        closeRoomMenu();
        run();
      }}
    >
      {label}
    </button>
  );

  return (
    <div className="main">
      {dialog === 'group' ? (
        <GroupDialog onClose={() => setDialog(null)} onCreated={openChat} />
      ) : dialog === 'invite' && room !== null && group ? (
        <GroupDialog
          room={{ id: room, members: group.members }}
          onClose={() => setDialog(null)}
          onCreated={openChat}
        />
      ) : dialog === 'info' && room !== null && group ? (
        <RoomInfoDialog
          room={room}
          title={group.title ?? ''}
          autoName={roomName ?? ''}
          description={group.description}
          canManage={group.canManage}
          onClose={() => setDialog(null)}
        />
      ) : dialog === 'files' && room !== null ? (
        <FilesDialog
          room={room}
          rows={view.rows}
          nameOf={(id) => (group || id === snap.me ? nameOf(id) : (roomName ?? id))}
          onSave={(id) => void save(id)}
          onClose={() => setDialog(null)}
        />
      ) : incomingPoke ? (
        <PokeReactDialog poke={incomingPoke} onClose={() => setPokeId(null)} onRoom={openPoke} />
      ) : dialog === 'blocked' ? (
        <BlockedDialog blocked={snap.blocked ?? []} onClose={() => setDialog(null)} />
      ) : dialog === 'events' ? (
        <EventsDialog
          events={snap.lime.events.map(({ room: r, ...e }) =>
            r === undefined || leftGroup(r) ? e : { ...e, room: r },
          )}
          onClose={() => setDialog(null)}
          onRoom={(r) => {
            setDialog(null);
            openChat(r);
          }}
        />
      ) : null}
      <aside className="side">
        <header className="side-head">
          <span className="wordmark">BINU</span>
          <button
            type="button"
            className="icon-btn"
            aria-label="단톡방 만들기"
            title="단톡방 만들기"
            onClick={() => setDialog('group')}
          >
            <Icon name="plus" size={22} />
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label="설정"
            aria-expanded={menu}
            onClick={() => setMenu(!menu)}
          >
            <Icon name="settings" size={22} />
          </button>
          {menu ? (
            <div className="menu">
              <button
                type="button"
                onClick={() => {
                  setMenu(false);
                  setDialog('events');
                }}
              >
                내 일정
              </button>
              <button
                type="button"
                onClick={() => void window.binu.setAlerts('popup', !snap.alerts.popup)}
              >
                {snap.alerts.popup ? '알림 끄기' : '알림 켜기'}
              </button>
              {snap.alerts.popup ? (
                <button
                  type="button"
                  onClick={() => void window.binu.setAlerts('sound', !snap.alerts.sound)}
                >
                  {snap.alerts.sound ? '알림 소리 끄기' : '알림 소리 켜기'}
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => {
                  setMotion(motion !== 'full');
                  setMotionMode(motionMode());
                }}
              >
                {motion === 'full' ? '아바타 모션 끄기' : '아바타 모션 켜기'}
              </button>
              {snap.blocked !== null ? (
                <button
                  type="button"
                  onClick={() => {
                    setMenu(false);
                    setDialog('blocked');
                  }}
                >
                  차단한 사람
                </button>
              ) : null}
              <button
                type="button"
                className="danger"
                onClick={() => {
                  setMenu(false);
                  unlink();
                }}
              >
                이 PC 연결 해제
              </button>
            </div>
          ) : null}
        </header>
        {tab === 'friends' ? (
          <FriendsPanel
            me={snap.me ?? ''}
            online={snap.online}
            onOpen={openChat}
            pokes={snap.pokes}
            onPokeRoom={openPoke}
            onPokeReact={setPokeId}
          />
        ) : (
          <div className="find-field side-find">
            <Icon name="search" size={16} />
            <input
              value={query}
              maxLength={200}
              placeholder="채팅 검색"
              aria-label="채팅 검색"
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && !e.nativeEvent.isComposing) setQuery('');
              }}
            />
            {query === '' ? null : (
              <button type="button" aria-label="검색어 지우기" onClick={() => setQuery('')}>
                ✕
              </button>
            )}
          </div>
        )}
        {tab === 'friends' ? null : query.trim() !== '' ? (
          <FoundRooms
            query={query}
            snap={snap}
            room={room}
            onOpen={(f) => {
              setRoom(f.room);
              setFind(f.text === null ? null : { room: f.room, q: query, at: null });
            }}
          />
        ) : (
          <ul className="rooms">
            {/* 휴대폰처럼 콕은 대화 목록 맨 위에 따로 */}
            {snap.pokes?.incoming.map((p) => (
              <li key={p.id}>
                <button type="button" className="room poke-row" onClick={() => setPokeId(p.id)}>
                  <span className="poke-mark">
                    <PokeHand size={26} />
                  </span>
                  <span className="room-body">
                    <span className="room-name">{p.name}</span>
                    <span className="room-last">콕 찔렀어요. 눌러서 반응하기</span>
                  </span>
                </button>
              </li>
            ))}
            {snap.pokes?.rooms.map((r) => (
              <li key={r.id}>
                <button
                  type="button"
                  className={r.id === pokeRoom ? 'room poke-row active' : 'room poke-row'}
                  onClick={() => openPoke(r.id)}
                >
                  <Avatar />
                  <span className="room-body">
                    <span className="room-top">
                      <span className="room-name">{r.name}</span>
                      <span className="poke-tag">콕 1회성</span>
                    </span>
                    <span className="room-last">
                      <Jamo text={pokePreview(r)} />
                    </span>
                  </span>
                </button>
              </li>
            ))}
            {rooms.map((r) => (
              <li key={r.peer}>
                <button
                  type="button"
                  className={r.peer === room ? 'room active' : 'room'}
                  onClick={() => setRoom(r.peer)}
                >
                  <Avatar />
                  <span className="room-body">
                    <span className="room-top">
                      <span className="room-name">{r.name}</span>
                      {r.group ? (
                        <span className="room-count">{r.group.members.length}</span>
                      ) : null}
                      {r.pinned ? (
                        <span className="room-muted" title="고정된 대화" aria-label="고정된 대화">
                          <Icon name="pin" size={14} />
                        </span>
                      ) : null}
                      {r.muted ? (
                        <span className="room-muted" title="알림 끔" aria-label="알림 끔">
                          <Icon name="muted" size={14} />
                        </span>
                      ) : null}
                      {r.ts > 0 ? <span className="room-time">{listTimeOf(r.ts)}</span> : null}
                    </span>
                    <span className="room-bottom">
                      <span className="room-last">
                        {r.pending === 'create' ? (
                          '휴대폰 앱을 열면 만들어져요'
                        ) : r.pending === 'leave' ? (
                          '휴대폰 앱을 열면 나가져요'
                        ) : (
                          <Jamo text={r.last} />
                        )}
                      </span>
                      {r.unread > 0 ? (
                        <span className="badge">{r.unread > 99 ? '99+' : r.unread}</span>
                      ) : null}
                    </span>
                  </span>
                </button>
              </li>
            ))}
            {rooms.length === 0 && !snap.pokes?.rooms.length && !snap.pokes?.incoming.length ? (
              <li className="muted pad">아직 대화가 없어요. 친구 탭에서 대화를 시작해 보세요</li>
            ) : null}
          </ul>
        )}
        {/* 휴대폰 아래 탭과 같은 모양 · 순서(친구 | 채팅) */}
        <nav className="tabbar" role="tablist">
          {(['friends', 'chats'] as const).map((t) => (
            <button
              key={t}
              type="button"
              role="tab"
              aria-selected={tab === t}
              className={tab === t ? 'tab on' : 'tab'}
              onClick={() => setTab(t)}
            >
              <Icon name={t} size={20} />
              {t === 'friends' ? '친구' : '채팅'}
              {(t === 'chats' ? unread : snap.requests) > 0 ? (
                <span className="badge">
                  {Math.min(t === 'chats' ? unread : snap.requests, 99)}
                  {(t === 'chats' ? unread : snap.requests) > 99 ? '+' : null}
                </span>
              ) : null}
            </button>
          ))}
        </nav>
      </aside>
      <section className="conv" onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
        <UpdateBanner />
        {!snap.online ? <div className="banner">인터넷 연결을 확인해 주세요</div> : null}
        {snap.notice !== null ? (
          <div className="banner">
            {snap.notice}
            <button
              type="button"
              aria-label="안내 닫기"
              onClick={() => void window.binu.dismissNotice()}
            >
              ✕
            </button>
          </div>
        ) : null}
        {current?.pending === 'invite' ? (
          <div className="banner">휴대폰 BINU 앱을 열면 친구가 초대돼요</div>
        ) : null}
        {snap.history !== null ? (
          <div className="banner">
            {snap.history.phase === 'importing'
              ? `휴대폰에서 이전 대화를 가져오고 있어요 · ${snap.history.count}개`
              : '휴대폰 BINU 앱을 열면 이전 대화를 가져와요'}
          </div>
        ) : null}
        {poke !== null ? (
          <PokeRoom key={poke.id} room={poke} me={snap.me ?? ''} recipes={recipes} />
        ) : room === null ? (
          <div className="empty">
            <svg width={112} height={118} viewBox="0 0 373 394" aria-hidden>
              <path d={MARK} fill="currentColor" />
            </svg>
            <p className="empty-title">
              {pokeRoom !== null ? '콕 채팅이 사라졌어요' : '대화를 골라 주세요'}
            </p>
            <p className="muted">
              {pokeRoom !== null
                ? '한 명이라도 나가면 대화는 남지 않아요'
                : '친구 탭에서 새 대화를 시작할 수도 있어요'}
            </p>
          </div>
        ) : (
          <>
            {finding !== null ? (
              <FindBar
                q={finding.q}
                at={hitAt}
                total={hits.length}
                field={findField}
                onQuery={(q) => setFind({ room, q, at: null })}
                onStep={(delta) =>
                  setFind({ ...finding, at: hits[stepCursor(hitAt, hits.length, delta)] ?? null })
                }
                onClose={() => {
                  setFind(null);
                  input.current?.focus();
                }}
              />
            ) : (
              <header className="conv-head">
                <span className="conv-name">{roomName}</span>
                <span className="handle">{group ? `${group.members.length}명` : `@${room}`}</span>
                <button
                  type="button"
                  className={langs[room] ? 'icon-btn on' : 'icon-btn'}
                  aria-label={langs[room] ? `대화 번역 · ${LANG_NAME[langs[room]]}` : '대화 번역'}
                  title="대화 번역"
                  aria-haspopup="menu"
                  disabled={gettingPack === room}
                  onClick={(e) => {
                    const r = e.currentTarget.getBoundingClientRect();
                    setLangMenuAt({ x: r.right, y: r.bottom });
                  }}
                >
                  <Icon name="languages" />
                </button>
                <LimeToggle room={room} on={snap.lime.rooms.includes(room)} />
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="대화 내용 검색"
                  title="대화 내용 검색"
                  onClick={openFind}
                >
                  <Icon name="search" />
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="대화방 메뉴"
                  aria-haspopup="menu"
                  onClick={(e) => {
                    const r = e.currentTarget.getBoundingClientRect();
                    setRoomMenuAt({ x: r.right, y: r.bottom });
                  }}
                >
                  ⋯
                </button>
              </header>
            )}
            {langMenuAt ? (
              <PopMenu {...langMenuAt} label="대화 번역" onClose={closeLangMenu}>
                {[null, ...(Object.keys(LANG_NAME) as TranslateLang[])].map((lang) => {
                  const on = (langs[room] ?? null) === lang;
                  return (
                    <button
                      key={lang ?? 'off'}
                      type="button"
                      role="menuitemradio"
                      aria-checked={on}
                      className={on ? 'on' : undefined}
                      onClick={() => {
                        closeLangMenu();
                        void translateTo(lang);
                      }}
                    >
                      {lang === null ? '원문 보기' : LANG_NAME[lang]}
                    </button>
                  );
                })}
              </PopMenu>
            ) : null}
            {gettingPack === room ? <div className="banner">번역 언어팩을 받고 있어요</div> : null}
            {roomMenuAt ? (
              <PopMenu {...roomMenuAt} label="대화방 메뉴" onClose={closeRoomMenu}>
                {snap.rooms.some((r) => r.peer === room)
                  ? roomItem(
                      current?.pinned ? '고정 해제' : '고정',
                      () => void window.binu.pin(room, !current?.pinned),
                    )
                  : null}
                {snap.rooms.some((r) => r.peer === room)
                  ? roomItem(
                      current?.muted ? '알림 켜기' : '이 PC 알림 끄기',
                      () => void window.binu.mute(room, !current?.muted),
                    )
                  : null}
                {roomItem('파일 모아보기', () => setDialog('files'))}
                {group && !current?.pending
                  ? roomItem('친구 초대', () => setDialog('invite'))
                  : null}
                {group && current?.pending !== 'create'
                  ? roomItem(group.canManage ? '방 이름 · 설명 바꾸기' : '방 정보', () =>
                      setDialog('info'),
                    )
                  : null}
                {!group && snap.blocked !== null
                  ? roomItem(blocked ? '차단 해제' : '차단하기', () => void block())
                  : null}
                {roomItem('이 PC에서 대화 지우기', clearRoom)}
                {roomItem('대화방 나가기', leaveRoom, true)}
              </PopMenu>
            ) : null}
            {/* 찾는 동안은 원문 — 원문에서 찾으므로 맞은 글이 보여야 한다 */}
            <TranslateTo.Provider
              value={loaded === room && finding === null ? (langs[room] ?? null) : null}
            >
              <div className="msgs" ref={list}>
                {view.rows.map((m, i) => {
                  const prev = view.rows[i - 1];
                  const newDay = prev === undefined || dayOf(prev.ts) !== dayOf(m.ts);
                  // 휴대폰처럼 상대가 이어서 보낸 첫 말풍선에만 프로필 · 이름(단톡은 보낸 사람이 바뀔 때도)
                  const head = !m.mine && (newDay || prev?.mine !== false || prev.from !== m.from);
                  return (
                    <Fragment key={keyOf(m)}>
                      {newDay ? (
                        <div className="day">
                          <span>{dayOf(m.ts)}</span>
                        </div>
                      ) : null}
                      <div className={`msg${m.mine ? ' mine' : ''}${keyOf(m) === hit ? ' hit' : ''}`}>
                        {m.mine ? null : head ? <Avatar size={36} /> : <span className="avatar-space" />}
                        <div className="msg-col">
                          {head ? <div className="sender">{group ? m.name : roomName}</div> : null}
                          <div
                            className="msg-line"
                            onContextMenu={(e) => {
                              e.preventDefault();
                              setMenuAt({ m, x: e.clientX, y: e.clientY });
                            }}
                          >
                            {m.media ? (
                              <MediaBubble
                                room={room}
                                m={m}
                                onOpen={setViewing}
                                onSave={() => void save(m.id)}
                              />
                            ) : (
                              <TextBody
                                m={m}
                                nameOf={nameOf}
                                recipe={recipes[m.from.toLowerCase()]}
                                lost={view.lost.has(m.id)}
                                me={snap.me ?? ''}
                                onFriend={(u) => void openFriend(u)}
                              />
                            )}
                            <div className="meta">
                              {/* 카톡처럼 — 상대가 아직 안 읽은 내 메시지에 1 */}
                              {!group && m.mine && m.status === 'sent' && m.ts > (snap.peerReads[room] ?? 0) ? (
                                <span className="unread-mark" aria-label="안 읽음">
                                  1
                                </span>
                              ) : null}
                              {/* 단톡 — 아직 안 읽은 사람 수. 휴대폰처럼 남의 글에도 */}
                              {group && m.unread ? (
                                <span className="unread-mark" aria-label={`안 읽은 사람 ${m.unread}명`}>
                                  {m.unread}
                                </span>
                              ) : null}
                              {view.edited.has(m.id) ? <span>수정됨</span> : null}
                              {m.ttl ? <span className="ttl">⏱ {m.ttl}초</span> : null}
                              {m.status === 'sending'
                                ? '보내는 중'
                                : m.status === 'relay'
                                  ? '휴대폰 앱을 열면 전송돼요'
                                  : timeOf(m.ts)}
                            </div>
                            {/* 시간 뒤에 둔다 — 숨어 있어도 자리를 차지해서, 앞에 두면 시간이 말풍선에서 떨어진다 */}
                            {(m.media || m.text !== null) && canPost ? (
                              <button type="button" className="reply-btn" title="답장" aria-label="답장" onClick={() => reply(m)}>
                                ↩
                              </button>
                            ) : null}
                            <button
                              type="button"
                              className="reply-btn"
                              title="더 보기"
                              aria-label="메시지 메뉴"
                              aria-haspopup="menu"
                              onClick={(e) => {
                                const r = e.currentTarget.getBoundingClientRect();
                                setMenuAt({ m, x: r.left, y: r.bottom });
                              }}
                            >
                              ⋯
                            </button>
                          </div>
                          <UnderBubble
                            m={m}
                            me={snap.me ?? ''}
                            comments={view.commentsOf.get(m.id) ?? []}
                            nameOf={nameOf}
                            onReact={(e) => react(m, e)}
                          />
                          {m.status === 'failed' ? (
                            <div className="fail">{m.note ?? '보내지 못했어요'}</div>
                          ) : m.mine && m.note ? (
                            <div className="fail soft">{m.note}</div>
                          ) : view.editFailed.has(m.id) ? (
                            <div className="fail">수정한 글을 보내지 못했어요</div>
                          ) : null}
                        </div>
                      </div>
                    </Fragment>
                  );
                })}
                <TypingRow typers={typers} />
                {motionSpace > 0 ? <div style={{ flex: 'none', height: motionSpace }} /> : null}
                <div ref={bottom} />
              </div>
            </TranslateTo.Provider>
            {loaded === room ? (
              <MotionStage
                key={room}
                room={room}
                me={snap.me ?? ''}
                peer={group ? (view.rows.findLast((m) => !m.mine)?.from ?? '') : room}
                rows={view.rows}
                edited={view.edited}
                recipes={recipes}
                mode={motion}
                list={list}
                onSpace={setMotionSpace}
              />
            ) : null}
            {/* 이모티콘 창과 같이 그리면 작은 창에서 입력 칸이 밖으로 밀려난다 */}
            {limeCard !== undefined && !picker ? (
              <LimeCard key={limeCard.s.id} room={room} card={limeCard} />
            ) : null}
            {viewing ? (
              <Viewer v={viewing} onSave={() => void save(viewing.id)} onClose={closeViewer} />
            ) : null}
            {menuAt ? (
              <MessageMenu
                at={menuAt}
                me={snap.me ?? ''}
                canPost={canPost}
                onClose={closeMenu}
                onReact={(e) => react(menuAt.m, e)}
                onReply={() => reply(menuAt.m)}
                onEdit={() => startEdit(menuAt.m)}
                onSave={() => void save(menuAt.m.id)}
                onRemove={(everyone) => remove(menuAt.m, everyone)}
              />
            ) : null}
            {blocked || !canPost ? (
              <div className="composer locked">
                {blocked
                  ? '차단한 사람이에요'
                  : current?.pending === 'create'
                    ? '휴대폰 BINU 앱을 열면 방이 만들어져요'
                    : hidden
                      ? '모듈 없으면 가리기를 켠 방이에요. 휴대폰에서 보내 주세요'
                      : '방장 · 부방장만 글을 쓸 수 있는 방이에요'}
              </div>
            ) : (
              <div className="composer">
                {picker ? (
                  <StickerPicker
                    me={{ id: snap.me ?? '', recipe: recipes[(snap.me ?? '').toLowerCase()] }}
                    onPick={sendSticker}
                  />
                ) : null}
                {replyTo ? (
                  <div className="reply-bar">
                    <div>
                      <b>{replyTo.name}에게 답장</b>
                      <span>{snippetOf(replyTo.quote.snippet)}</span>
                    </div>
                    <button type="button" aria-label="답장 취소" onClick={() => setReplyTo(null)}>
                      ✕
                    </button>
                  </div>
                ) : null}
                {editing ? (
                  <div className="reply-bar">
                    <div>
                      <b>메시지 수정</b>
                      <span>{editableTextOf(editing.m.text ?? '')}</span>
                    </div>
                    <button type="button" aria-label="수정 취소" onClick={stopEdit}>
                      ✕
                    </button>
                  </div>
                ) : null}
                {uploading || mediaNote !== null ? (
                  <div className="media-note">{uploading ? '파일을 보내는 중…' : mediaNote}</div>
                ) : null}
                {ttlMenuAt ? (
                  <PopMenu {...ttlMenuAt} label="사라지는 메시지" onClose={closeTtlMenu}>
                    {TTL_CHOICES.map((sec) => (
                      <button
                        key={sec}
                        type="button"
                        role="menuitemradio"
                        aria-checked={sec === ttl}
                        className={sec === ttl ? 'on' : undefined}
                        onClick={() => {
                          pickTtl(sec);
                          closeTtlMenu();
                        }}
                      >
                        {sec === 0 ? '끄기' : `읽고 ${sec}초 뒤 사라짐`}
                      </button>
                    ))}
                  </PopMenu>
                ) : null}
                <div className="composer-bar">
                  <button
                    type="button"
                    className="attach"
                    aria-label="사진 · 동영상 · 파일 보내기"
                    title="사진 · 동영상 · 파일"
                    disabled={uploading}
                    onClick={() => room !== null && void sendMedia(() => window.binu.pickMedia(room, ttl))}
                  >
                    +
                  </button>
                  <button
                    type="button"
                    className={picker ? 'attach on' : 'attach'}
                    aria-label="이모티콘"
                    title="이모티콘"
                    onClick={() => setPicker((v) => !v)}
                  >
                    ☺
                  </button>
                  <button
                    type="button"
                    className={ttl > 0 ? 'attach ttl-btn on' : 'attach ttl-btn'}
                    aria-label={ttl > 0 ? `사라지는 메시지 ${ttl}초` : '사라지는 메시지'}
                    title="사라지는 메시지"
                    aria-haspopup="menu"
                    disabled={editing !== null}
                    onClick={(e) => {
                      const r = e.currentTarget.getBoundingClientRect();
                      setTtlMenuAt({ x: r.left, y: r.top - 190 });
                    }}
                  >
                    {ttl > 0 ? `${ttl}초` : '⏱'}
                  </button>
                  <textarea
                    ref={input}
                    value={draft}
                    onChange={(e) => {
                      setDraft(e.target.value);
                      noteTyping(e.target.value);
                    }}
                    onKeyDown={onKey}
                    placeholder="메시지 보내기..."
                    rows={1}
                    maxLength={4000}
                  />
                  <button
                    type="button"
                    className="send"
                    aria-label="보내기"
                    onClick={send}
                    disabled={draft.trim() === ''}
                  >
                    <Icon name="send" size={22} />
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}

// ── 친구 ────────────────────────────────────────────────────────────────────

function PersonRow({
  person,
  action,
  extra,
  onOpen,
}: {
  person: PcFriend;
  extra?: ReactNode;
  action?: { label: string; onPress?: () => void; disabled?: boolean; primary?: boolean };
  onOpen?: () => void;
}) {
  return (
    <li className="person">
      <button type="button" className="person-main" onClick={onOpen} disabled={!onOpen}>
        <Avatar size={40} />
        <span className="person-text">
          <span className="person-name">{person.nickname}</span>
          <span className="person-handle">@{person.handle || person.username}</span>
        </span>
      </button>
      {extra}
      {action ? (
        <button
          type="button"
          className={action.primary ? 'small-btn primary' : 'small-btn'}
          onClick={action.onPress}
          disabled={action.disabled === true || !action.onPress}
        >
          {action.label}
        </button>
      ) : null}
    </li>
  );
}

function FriendsPanel({
  me,
  online,
  onOpen,
  pokes,
  onPokeRoom,
  onPokeReact,
}: {
  me: string;
  online: boolean;
  onOpen: (username: string) => void;
  /** null = 이 서버는 아직 PC 에서 찌를 수 없다. */
  pokes: PcPokes | null;
  onPokeRoom: (id: string) => void;
  onPokeReact: (pokeId: string) => void;
}) {
  const [friends, setFriends] = useState<PcFriend[]>([]);
  const [requests, setRequests] = useState<PcFriendRequest[]>([]);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<PcPerson[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  const [profile, setProfile] = useState<PcProfile | null>(null);
  const [editing, setEditing] = useState(false);
  const loadProfile = useCallback(() => void window.binu.profile().then(setProfile), []);
  useEffect(loadProfile, [loadProfile, online]);

  const reload = useCallback(() => {
    void window.binu.friends().then(setFriends);
    void window.binu.requests().then(setRequests);
  }, []);
  useEffect(() => {
    reload();
    return window.binu.onFriends(reload);
  }, [reload]);

  const search = () => {
    setFailed(false);
    const q = query.trim();
    if (q.length === 0) {
      setResults(null);
      return;
    }
    void window.binu.search(q).then(setResults);
  };
  const add = (username: string) => {
    setBusy(username);
    void window.binu
      .addFriend(username)
      .then((ok) => {
        setFailed(!ok);
        reload();
        if (query.trim().length > 0) void window.binu.search(query.trim()).then(setResults);
      })
      .finally(() => setBusy(null));
  };
  const accept = (r: PcFriendRequest) => {
    setBusy(r.requestId);
    void window.binu
      .acceptFriend(r.requestId)
      .then((ok) => {
        setFailed(!ok);
        reload();
      })
      .finally(() => setBusy(null));
  };

  const actionFor = (p: PcPerson) => {
    if (p.relation === 'friend' || friends.some((f) => f.username === p.username))
      return { label: '대화', onPress: () => onOpen(p.username) };
    if (p.relation === 'requested') return { label: '요청함', disabled: true };
    return {
      label: p.relation === 'incoming' ? '수락' : '친구 추가',
      onPress: () => add(p.username),
      disabled: busy === p.username,
      primary: true,
    };
  };

  return (
    <div className="friends">
      {/* 휴대폰 친구 탭의 내 카드 */}
      <div className="me-card">
        <Avatar size={52} online={online} photo={profile?.photo} />
        <span className="person-text">
          <span className="me-name">{profile?.nickname || `@${me}`}</span>
          <span className="person-handle">{online ? '이 PC에서 연결됨' : '연결이 끊겼어요'}</span>
        </span>
        {profile !== null ? (
          <button type="button" className="small-btn" onClick={() => setEditing(true)}>
            수정
          </button>
        ) : null}
      </div>
      {editing && profile !== null ? (
        <ProfileDialog
          profile={profile}
          onChanged={loadProfile}
          onClose={() => setEditing(false)}
        />
      ) : null}
      <h3 className="section">친구 추가</h3>
      <form
        className="new"
        onSubmit={(e) => {
          e.preventDefault();
          search();
        }}
      >
        <input
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            if (e.target.value.trim() === '') setResults(null);
          }}
          placeholder="친구 아이디"
          aria-label="친구 아이디"
        />
        <button type="submit" className="primary" disabled={query.trim() === ''}>
          찾기
        </button>
      </form>
      {failed ? <p className="muted pad">추가하지 못했어요. 잠시 뒤 다시 해 주세요</p> : null}
      {results !== null ? (
        <>
          <h3 className="section">검색 결과</h3>
          <ul className="people">
            {results.map((p) => (
              <PersonRow key={p.username} person={p} action={actionFor(p)} />
            ))}
            {results.length === 0 ? <li className="muted pad">찾는 사람이 없어요</li> : null}
          </ul>
        </>
      ) : null}
      {requests.length > 0 ? (
        <>
          <h3 className="section">
            받은 친구 요청 <em>{requests.length}</em>
          </h3>
          <ul className="people">
            {requests.map((r) => (
              <PersonRow
                key={r.requestId}
                person={r}
                action={{
                  label: '수락',
                  onPress: () => accept(r),
                  disabled: busy === r.requestId,
                  primary: true,
                }}
              />
            ))}
          </ul>
        </>
      ) : null}
      <h3 className="section">
        친구 <em>{friends.length}</em>
      </h3>
      <ul className="people">
        {friends.map((f) => (
          <PersonRow
            key={f.username}
            person={f}
            onOpen={() => onOpen(f.username)}
            action={{ label: '대화', onPress: () => onOpen(f.username) }}
            extra={
              pokes ? (
                <PokeButton
                  user={f.username}
                  name={f.nickname}
                  pokes={pokes}
                  onRoom={onPokeRoom}
                  onReact={onPokeReact}
                />
              ) : null
            }
          />
        ))}
        {friends.length === 0 ? <li className="muted pad">아직 친구가 없어요</li> : null}
      </ul>
    </div>
  );
}
