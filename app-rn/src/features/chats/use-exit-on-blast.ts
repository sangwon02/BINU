/**
 * 내가 보고 있는 방이 **폭파되면 스스로 나간다.**
 *
 * 방장이 폭파하면 상대 기기는 `room_blast` 를 받아 로컬을 전부 지운다. 그런데 예전엔
 * 화면을 그대로 뒀다 — 상대는 텅 빈 방을 계속 들여다보고, 뭔가 보내려 할 때에야
 * "상대를 확인하지 못했어요" 같은 오류를 만났다. 방이 없어졌으면 방에서 나가는 게 맞다.
 *
 * ## 왜 방 화면이 하는가
 *
 * 앱 전역 blast 핸들러는 `_layout` 에 마운트돼 **어느 방이 열려 있는지 모른다.**
 * 방 화면은 자기 id 를 아는 유일한 주체다. 그래서 전역 핸들러는 표식만 남기고
 * (`blasted-rooms-store`), 화면이 그 표식을 보고 스스로 나간다.
 *
 * ## 나간 뒤 표식을 지우는 이유
 *
 * 비밀 1:1 방 id 는 `H(방장, 상대)` 로 **결정적으로 파생**된다 — 같은 상대와 방을
 * 다시 만들면 **같은 id 가 다시 나온다.** 표식을 남겨 두면 새 방이 열리자마자 다시
 * 튕겨 나간다.
 */

import { router } from 'expo-router';
import { useEffect, useRef } from 'react';
import { Alert } from 'react-native';

import { translate } from '@/features/i18n/language-store';

import { useBlastedRoomsStore } from './blasted-rooms-store';
import { CHATS_LIST_ROUTE } from './entry-routes';

/** 나갈 때 띄우는 안내. 아무 설명 없이 튕겨 나가면 사용자는 앱이 고장난 줄 안다. */
const BLAST_EXIT_TITLE = 'Chat Destroyed';
const BLAST_EXIT_BODY = 'The owner destroyed this chat, and all messages were deleted.';

/** 지금 열려 있는 방 화면들. */
const openRooms = new Set<string>();

/** 내가 PC 에서 나간 방을 이 휴대폰이 보고 있으면 안내 없이 목록으로 나간다. */
export function exitRoomIfOpen(roomId: string): void {
  if (openRooms.has(roomId)) router.dismissTo(CHATS_LIST_ROUTE);
}

/**
 * @param roomId 이 화면이 보여 주는 방. 빈 값이면 아무것도 하지 않는다.
 */
export function useExitOnBlast(roomId: string): void {
  const blasted = useBlastedRoomsStore((s) => (roomId === '' ? false : s.rooms.has(roomId)));
  // 한 방에 대해 한 번만 나간다 — 표식을 지우는 순간 상태가 다시 바뀌므로,
  // 이 가드가 없으면 effect 가 두 번 돌아 Alert 가 겹칠 수 있다.
  const exitedRef = useRef(false);

  useEffect(() => {
    if (!blasted || exitedRef.current) return;
    exitedRef.current = true;

    // 표식은 **나가기 전에** 지운다. 같은 id 의 방을 다시 만들었을 때 새 방이 열리자
    // 마자 튕기는 것을 막는다(비밀 1:1 id 는 방장·상대에서 결정적으로 파생된다).
    useBlastedRoomsStore.getState().clear(roomId);

    Alert.alert(
      translate(BLAST_EXIT_TITLE, '대화방 폭파됨'),
      translate(BLAST_EXIT_BODY, '방장이 이 대화방을 폭파해서 모든 메시지가 삭제됐어요.'),
    );
    // 대화 목록까지 내려간다 (2026-10-21). 예전엔 `router.back()` 이라 방 **위에** 그룹
    // 정보 · 프로필 · 미디어 화면이 떠 있으면 그 화면만 닫히고 폭파된 빈 방이 남았다
    // (실기기 재현: 그룹 정보를 보던 멤버가 폭파 뒤 "비밀 단체 대화" 빈 방에 갇힘). 강퇴도
    // 같은 표식으로 여기를 지난다. 목록이 스택에 없으면(딥링크 진입) `dismissTo` 가 지금
    // 화면을 목록으로 바꾼다.
    router.dismissTo(CHATS_LIST_ROUTE);
  }, [blasted, roomId]);

  useEffect(() => {
    openRooms.add(roomId);
    return () => {
      openRooms.delete(roomId);
    };
  }, [roomId]);

  // 방이 바뀌면(같은 화면 재사용) 가드를 푼다.
  useEffect(() => {
    exitedRef.current = false;
  }, [roomId]);
}
