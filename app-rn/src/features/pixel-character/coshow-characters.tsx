import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, StyleSheet, Text, View } from 'react-native';

import { ApiRequestError, apiClient } from '@/api/client';
import { fromBase64 } from '@/crypto/encoding';
import { endpoints } from '@/api/endpoints';
import { translate, type Translate } from '@/features/i18n/language-store';
import { fontFamily } from '@/theme';
import { redesignColors } from '@/theme/redesign';

import { chibiLookFromPack, sanitizeChibiPack, type ChibiPack } from './chibi-pack';
import { CatFigure } from './components/cat-preview';
import { ChibiFigure } from './components/chibi-figure';
import { rememberCoshowOriginals } from './coshow-originals';
import { chibiLookFromRecipe } from './motion/chibi-look';
import { DEFAULT_CAT } from './cat/cat-sprite';
import type { PixelGrid } from './pixel-art';
import type { PixelRecipe } from './pixel-recipe';

/**
 * CO-SHOW 캐릭터 보관함 (2026-11-12).
 *
 * CO-SHOW 부스(이벤트 서버)에서 사진으로 캐릭터를 만들고 내 @아이디를 적으면 서버 보관함에 쌓인다.
 * 여기서 하나를 고르면 조합에 그 칸 데이터(`recipe.chibi`)가 실린다 — 저장해야 적용된다.
 * 고르기 전에는 아무것도 바뀌지 않는다(남이 내 아이디로 보내도 보관함에 쌓일 뿐이다).
 */

export interface CoshowCharacter {
  id: string;
  pack: ChibiPack;
  previewPng: string | null;
  /** CO-SHOW 에서 그린 원래 그림(앱용으로 바꾸기 전) — 칸 단위로 칠한다. */
  original: PixelGrid | null;
  /** 서버가 붙인 이름 — 받은 순서대로 "Co-Show-1", "Co-Show-2" … */
  title: string | null;
  createdAt: string | null;
}

type LoadState = 'loading' | 'ready' | 'unsupported' | 'error';

/** 서버 `preview_grid` → 칸 그리드. 틀리면 null (그림 없이 보여 준다). */
export function parsePreviewGrid(raw: unknown): PixelGrid | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const { size, palette, indices } = raw as Record<string, unknown>;
  if (!Number.isInteger(size) || (size as number) < 8 || (size as number) > 256) return null;
  if (
    !Array.isArray(palette) ||
    palette.some((c) => typeof c !== 'string' || !/^#[0-9a-f]{6}$/i.test(c))
  )
    return null;
  if (typeof indices !== 'string') return null;
  let cells: Uint8Array;
  try {
    cells = fromBase64(indices);
  } catch {
    return null;
  }
  const n = size as number;
  if (cells.length !== n * n) return null;
  const grid: PixelGrid = [];
  for (let y = 0; y < n; y += 1) {
    const row: (string | null)[] = [];
    for (let x = 0; x < n; x += 1) {
      const k = cells[y * n + x];
      row.push(k === 0 ? null : ((palette as string[])[k - 1] ?? null));
    }
    grid.push(row);
  }
  return grid;
}

/** 서버 응답 → 보관함 목록. 칸 데이터가 틀린 것은 뺀다. */
export function parseCharacters(rows: unknown): CoshowCharacter[] {
  const out: CoshowCharacter[] = [];
  if (!Array.isArray(rows)) return out;
  for (const row of rows as Record<string, unknown>[]) {
    if (typeof row?.id !== 'string' || typeof row.pack !== 'object' || row.pack === null) continue;
    const pack = sanitizeChibiPack({ ...(row.pack as object), id: row.id });
    if (!pack) continue;
    out.push({
      id: row.id,
      pack,
      previewPng: typeof row.preview_png === 'string' ? row.preview_png : null,
      original: parsePreviewGrid(row.preview_grid),
      title:
        typeof row.title === 'string' && row.title.trim() ? row.title.trim().slice(0, 40) : null,
      createdAt: typeof row.created_at === 'string' ? row.created_at : null,
    });
  }
  return out;
}

export function useCoshowCharacters() {
  const [items, setItems] = useState<CoshowCharacter[]>([]);
  const [state, setState] = useState<LoadState>('loading');

  const [attempt, setAttempt] = useState(0);
  const reload = useCallback(() => {
    setState('loading');
    setAttempt((n) => n + 1);
  }, []);

  useEffect(() => {
    let active = true;
    apiClient
      .request<{ characters?: unknown }>(endpoints.myCoshowCharacters, { timeoutMs: 10_000 })
      .then((resp) => {
        if (!active) return;
        const list = parseCharacters(resp?.characters);
        rememberCoshowOriginals(list);
        setItems(list);
        setState('ready');
      })
      .catch((err: unknown) => {
        if (!active) return;
        setState(err instanceof ApiRequestError && err.status === 404 ? 'unsupported' : 'error');
      });
    return () => {
      active = false;
    };
  }, [attempt]);

  const remove = useCallback(async (id: string) => {
    await apiClient.request(endpoints.myCoshowCharacter(id), {
      method: 'DELETE',
      timeoutMs: 10_000,
    });
    setItems((list) => list.filter((c) => c.id !== id));
  }, []);

  return { items, state, reload, remove };
}

function formatDate(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getMonth() + 1}.${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export type CoshowBox = ReturnType<typeof useCoshowCharacters>;

/** 내 아바타 화면의 '내 아바타' 탭 — 내가 꾸민 캐릭터와 CO-SHOW 에서 받은 캐릭터 중에서 고른다. */
export function CoshowCharacterPanel({
  box,
  recipe,
  onPick,
  onPickCat,
  disabled,
  tileWidth,
  t,
}: {
  /** 보관함 — 위쪽 미리보기도 원래 그림을 그려야 해서 화면이 들고 있다. */
  box: CoshowBox;
  recipe: PixelRecipe;
  /** null = 내가 꾸민 캐릭터로 */
  onPick: (pack: ChibiPack | null) => void;
  /** 고양이로 (2026-11-15) */
  onPickCat: () => void;
  disabled: boolean;
  tileWidth: number;
  t: Translate;
}) {
  const { items, state, reload, remove } = box;
  const own = useMemo(() => {
    const { chibi: _drop, cat: _cat, ...plain } = recipe;
    return chibiLookFromRecipe(plain);
  }, [recipe]);
  const cat = recipe.cat ?? DEFAULT_CAT;
  const selectedId = recipe.chibi?.id ?? null;
  const catOn = !recipe.chibi && Boolean(recipe.cat);
  const ownOn = !recipe.chibi && !recipe.cat;
  const figure = tileWidth - 24;

  const confirmRemove = (item: CoshowCharacter) => {
    Alert.alert(
      translate('Delete this character?', '이 캐릭터를 지울까요?'),
      translate('It will be removed from your CO-SHOW box.', 'CO-SHOW 보관함에서 지워져요.'),
      [
        { text: translate('Cancel', '취소'), style: 'cancel' },
        {
          text: translate('Delete', '지우기'),
          style: 'destructive',
          onPress: () => {
            remove(item.id).catch(() =>
              Alert.alert(
                translate("Couldn't delete it.", '지우지 못했어요. 잠시 후 다시 해 보세요.'),
              ),
            );
            if (selectedId === item.id) onPick(null);
          },
        },
      ],
    );
  };

  return (
    <View style={styles.wrap}>
      {/* 설명 문구는 뺐다 (2026-11-12) — 카드만 보여 준다 */}
      <View style={styles.grid}>
        <Pressable
          testID="coshow-pick-own"
          disabled={disabled}
          onPress={() => onPick(null)}
          accessibilityRole="button"
          accessibilityState={{ selected: ownOn, disabled }}
          style={[styles.card, { width: tileWidth }, ownOn && styles.cardOn]}
        >
          <ChibiFigure look={own} width={figure} />
          <Text style={[styles.label, ownOn && styles.labelOn]} numberOfLines={1}>
            {t('My avatar', '내가 꾸민 캐릭터')}
          </Text>
        </Pressable>
        {/* 고양이 (2026-11-15) — 고르면 고양이로 바뀌고, 얼굴 · 무늬 · 배경 탭에서 꾸민다 */}
        <Pressable
          testID="coshow-pick-cat"
          disabled={disabled}
          onPress={onPickCat}
          accessibilityRole="button"
          accessibilityState={{ selected: catOn, disabled }}
          style={[styles.card, { width: tileWidth }, catOn && styles.cardOn]}
        >
          <CatFigure look={cat} width={figure} />
          <Text style={[styles.label, catOn && styles.labelOn]} numberOfLines={1}>
            {t('Cat', '고양이')}
          </Text>
        </Pressable>
        {items.map((item) => {
          const on = selectedId === item.id;
          return (
            <Pressable
              key={item.id}
              testID={`coshow-pick-${item.id}`}
              disabled={disabled}
              onPress={() => onPick(item.pack)}
              onLongPress={() => confirmRemove(item)}
              accessibilityRole="button"
              accessibilityHint={t('Long press to delete', '길게 누르면 지울 수 있어요')}
              accessibilityState={{ selected: on, disabled }}
              style={[styles.card, { width: tileWidth }, on && styles.cardOn]}
            >
              <ChibiFigure look={chibiLookFromPack(item.pack)} width={figure} />

              <Text style={[styles.label, on && styles.labelOn]} numberOfLines={1}>
                {item.title ?? (formatDate(item.createdAt) || 'Co-Show')}
              </Text>
            </Pressable>
          );
        })}
      </View>
      {state === 'loading' ? <ActivityIndicator color={redesignColors.lime} /> : null}
      {state === 'ready' && items.length === 0 ? (
        <Text style={styles.note} testID="coshow-empty">
          {t(
            'No characters yet. Make one at the CO-SHOW booth and send it to your @ID.',
            '아직 받은 캐릭터가 없어요. CO-SHOW 부스에서 캐릭터를 만들고 내 @아이디로 보내 보세요.',
          )}
        </Text>
      ) : null}
      {state === 'unsupported' ? (
        <Text style={styles.note}>
          {t(
            "This server doesn't support CO-SHOW characters yet.",
            '이 서버는 아직 CO-SHOW 캐릭터를 지원하지 않아요.',
          )}
        </Text>
      ) : null}
      {state === 'error' ? (
        <Pressable onPress={() => void reload()} accessibilityRole="button">
          <Text style={styles.note}>
            {t("Couldn't load. Tap to retry.", '불러오지 못했어요. 눌러서 다시 시도')}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 12 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  card: {
    alignItems: 'center',
    gap: 6,
    paddingVertical: 10,
    borderRadius: 8,
    borderWidth: 2,
    borderColor: 'transparent',
    backgroundColor: redesignColors.surface,
  },
  cardOn: { borderColor: redesignColors.lime },
  label: { color: redesignColors.onDarkSecondary, fontSize: 12, fontFamily: fontFamily.medium },
  labelOn: { color: redesignColors.onDarkPrimary },
  note: { color: redesignColors.onDarkSecondary, fontSize: 13, lineHeight: 18 },
});
