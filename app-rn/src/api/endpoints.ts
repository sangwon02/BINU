/**
 * Server path constants. Base is the server root — there is NO `/api` prefix.
 * Legacy password auth lives at `/login` + `/register` (NO `/auth` prefix);
 * phone-code auth lives under `/auth/phone/*`.
 *
 * The paths listed in `publicPaths` are PUBLIC (no Bearer) and must be called
 * with `auth: false`. Everything else requires a Bearer token.
 */
export const endpoints = {
  // --- public (auth: false) ---
  // 비밀번호 로그인/가입(구 앱용). 이 앱은 더 이상 부르지 않지만 서버는 구 앱을 위해 그대로
  // 두므로 public 목록의 기준 경로로 남긴다. 휴대폰 인증 · ID 찾기 · 비밀번호 찾기 경로는
  // 화면과 함께 걷어냈다(2026-10-27 · 아래 phoneAuth* 로 대체).
  login: '/login',
  register: '/register',
  health: '/health',
  activeNotices: '/notices/active',
  // 앱 최신 · 최소 버전 (2026-12-01) — 새 버전 안내 팝업. 인증 없음.
  appVersion: '/app/version',
  // 휴대폰 번호 + 인증번호 로그인/가입 (2026-10-27 · 텔레그램식). 인증을 마치면 가입된 번호는
  // 바로 세션을, 처음 보는 번호는 가입 티켓을 받는다 — 로그인 전 단계라 전부 public.
  // 구 서버엔 없으므로(404) 발송 단계가 "서버 업데이트 필요" 로 안내한다(`use-phone-auth.ts`).
  phoneAuthRequest: '/auth/phone/request',
  phoneAuthVerify: '/auth/phone/verify',
  phoneAuthSignup: '/auth/phone/signup',
  // --- authed ---
  // 토큰 갱신 (2026-10-27) — 아직 유효한 토큰을 같은 로그인의 새 토큰으로 바꾼다. 구 서버엔
  // 없으므로(404) 부르는 쪽(`features/auth/session-refresh.ts`)이 조용히 넘어간다.
  authRefresh: '/auth/refresh',
  conversations: '/conversations',
  // ⚠️ `/conversations/direct` 는 완전 폐기 — 서버가 type 무관 무조건 410 Gone
  // (정상 1:1 · P2-CD Step 1 / 비밀 1:1 · Step 5). 정상은 peerUserId 로 직접
  // 대화 시작 · 비밀은 use-start-secret-conversation.ts (K_author peer 축 · 서버
  // 방 없음). 옛 `secretConversationsDirect` 항목과 유일 호출부였던
  // `useCreateSecretDirectConversation` 훅은 2026-08-08 제거.
  conversationMessages: (roomId: string) => `/conversations/${roomId}/messages`,
  conversationPending: (roomId: string) => `/conversations/${roomId}/pending`,
  // --- group conversations (#17) ---
  conversationsGroup: '/conversations/group',
  conversationsGroupSearch: '/conversations/group/search',
  conversationsJoin: '/conversations/join',
  conversationMembers: (roomId: string) => `/conversations/${roomId}/members`,
  // 같은 방 멤버들의 모듈 상태 — 일반 단톡 모듈 보호 (2026-11-02).
  conversationModuleStates: (roomId: string) => `/conversations/${roomId}/module-states`,
  conversationMember: (roomId: string, username: string) =>
    `/conversations/${roomId}/members/${username}`,
  conversationOwner: (roomId: string) => `/conversations/${roomId}/owner`,
  conversationAdmins: (roomId: string) => `/conversations/${roomId}/admins`,
  conversationAdmin: (roomId: string, username: string) =>
    `/conversations/${roomId}/admins/${username}`,
  conversationNotice: (roomId: string) => `/conversations/${roomId}/notice`,
  conversationInfo: (roomId: string) => `/conversations/${roomId}/info`,
  conversationSettings: (roomId: string) => `/conversations/${roomId}/settings`,
  conversationInvites: (roomId: string) => `/conversations/${roomId}/invites`,
  conversationInvite: (roomId: string, token: string) =>
    `/conversations/${roomId}/invites/${token}`,
  // --- P3 context gate ---
  conversationPolicy: (roomId: string) => `/conversations/${roomId}/policy`,
  conversationSecretKeyMeta: (roomId: string) => `/conversations/${roomId}/secret-key-meta`,
  conversationPerSenderKeys: (roomId: string) => `/conversations/${roomId}/per-sender-keys`,
  conversationPerSenderKey: (roomId: string, sender: string) =>
    `/conversations/${roomId}/per-sender-keys/${sender}`,
  /**
   * 이 상대에게 내 K_author 를 줄 때 '동시 접속 요구' on/off (내 메시지 잠금).
   *
   * P2-CD 에서 1:1 서버 방을 없애며 방 축 `/conversations/{id}/copresence` 는
   * 410 Gone 이 됐는데 대체 경로가 없어, 서버 강제 로직은 살아 있는데 **켤 문이
   * 없는** 상태였다 (2026-08-06 실기기 · PUT 410 → 토글이 되돌아감). peer 축.
   */
  peerCopresence: (peerUserId: string) => `/peers/${peerUserId}/copresence`,
  conversationBlast: (roomId: string) => `/conversations/${roomId}/blast`,
  // Legacy Secret Group Chat (MLS-lite · GKEK+K_S) endpoints · P2-E 착수 시 폐기
  // (서버 커밋 e3cd665 · 앱 커밋 a885ae1). P2-E 로 정상 그룹 + K_author 재봉인
  // 층으로 재구현 예정 · 그때는 정상 그룹 endpoint 재사용 (sg_ 접두 라우팅).
  // --- P2-E · 그룹 K_author · Relay-Only (서버 커밋 61dc54b · 2026-08-04) ---
  // 이전 · Step 2 (커밋 26c769e) · PUT/GET · GroupAuthorKey 저장 방식 폐기.
  // 순수 · in-memory relay push 로 전환 · 서버는 · wrap 저장 없이 · WSS push
  // 만 한다. Alice 앱이 · SEAL wrap 을 · 자기 로컬 캐시 (벌트 SQLCipher) · 재
  // 접속 참여자에게 · 재-push 서빙. 3개 endpoint · 모두 · JWT 인증.
  /**
   * 그룹 폭파 — 방장 서명으로 인가. 서버는 방장이 누구인지 모르므로(owner_id 는
   * 봉인 blob 안) `pinned_owner_pub_key` 로 검증하는 서명이 유일한 근거다.
   * 서명 대상은 `binu/group-blast/v1:<gid>` (서버 `group_blast_signed_message`).
   */
  groupBlast: (groupId: string) => `/groups/${groupId}`,
  groupAuthorKeyRelay: (groupId: string) => `/groups/${groupId}/author_key_relay`,
  groupAuthorKeyRevoke: (groupId: string) => `/groups/${groupId}/author_key/revoke`,
  groupGkekWrap: (groupId: string) => `/groups/${groupId}/gkek_wrap`,
  messages: '/messages',
  messageById: (messageId: string) => `/messages/${messageId}`,
  messageRead: (messageId: string) => `/messages/${messageId}/read`,
  signals: '/signals',
  // '작성 중' 표시 (2026-10-30) — 저장 없는 실시간 릴레이. 옛 서버에는 없다(404).
  typing: '/typing',
  // 주변 찾기 임시 코드 (2026-10-30) — 아이폰은 광고에 username 을 다 못 실어 짧은 코드를 알린다.
  nearbyCode: '/nearby/code',
  nearbyResolve: '/nearby/resolve',
  friends: '/friends',
  friendRequests: '/friends/requests',
  // 연락처로 친구 자동 추가 (2026-10-30) — 번호는 서버가 저장하지 않는다.
  friendsContactsSync: '/friends/contacts/sync',
  // 내가 보낸 미수락 요청. 서버에서 `/friends/{friend_id}` 보다 위에 선언돼 있다.
  friendRequestsSent: '/friends/requests/sent',
  friendProfile: (friendId: string) => `/friends/${encodeURIComponent(friendId)}`,
  friendRequestAccept: (requestId: string) =>
    `/friends/requests/${encodeURIComponent(requestId)}/accept`,
  friendRequestReject: (requestId: string) =>
    `/friends/requests/${encodeURIComponent(requestId)}/reject`,
  // 아이디 검색(친구 추가 화면의 실시간 목록). `/friends/search` 가 아니다 — 옛 서버는 그
  // 경로를 `/friends/{friend_id}` 로 받아 "search" 라는 사람을 찾는다. 이 경로는 옛 서버에서
  // 404 라 앱이 "지원 안 함" 으로 읽고 목록을 접는다.
  userSearch: '/users/search',
  // 내 아바타 조합 (2026-11-11) — 올리면 상대 앱이 채팅 모션 · 콕 화면에 그린다. 옛 서버엔 없다(404)
  // — 그러면 상대는 예전처럼 아이디로 만든 기본 아바타를 그린다.
  myPixelRecipe: '/me/pixel-recipe',
  pixelRecipesQuery: '/pixel-recipes/query',
  // CO-SHOW 캐릭터 보관함 (2026-11-12) — CO-SHOW 부스가 내 @아이디 앞으로 보낸 캐릭터. 옛 서버엔 없다(404).
  myCoshowCharacters: '/me/coshow-characters',
  myCoshowCharacter: (id: string) => `/me/coshow-characters/${encodeURIComponent(id)}`,
  // 콕 찌르기 (2026-11-11) — 메모리뿐인 1회성 콕 채팅. 글은 일회용 키로 봉인돼 오간다.
  pokes: '/pokes',
  pokeReact: (pokeId: string) => `/pokes/${encodeURIComponent(pokeId)}/react`,
  pokeDismiss: (pokeId: string) => `/pokes/${encodeURIComponent(pokeId)}/dismiss`,
  pokeRoom: (roomId: string) => `/pokes/rooms/${encodeURIComponent(roomId)}`,
  pokeRoomMessages: (roomId: string) => `/pokes/rooms/${encodeURIComponent(roomId)}/messages`,
  pokeRoomLeave: (roomId: string) => `/pokes/rooms/${encodeURIComponent(roomId)}/leave`,
  // 한쪽 추가 · 차단 (2026-10-27). 역시 `/friends/` 밑이 아니다 — 옛 서버는 `/friends/<단어>` 를
  // 사람 id 로 받아 DELETE 면 그 이름의 친구를 지운다. 새 접두라 옛 서버에서는 깨끗한 404 다.
  // 내 Follow 한 줄만 지운다(추가 취소 · 보낸 요청 취소). 친구 삭제(`friendProfile` DELETE)는 양쪽을 지운다.
  unfollow: (username: string) => `/follows/${encodeURIComponent(username)}`,
  // GET 목록 · POST 차단.
  blocks: '/blocks',
  // 사용자 신고 (2026-12-10). `/me` 의 `features` 에 `user_report` 가 있는 서버만.
  reports: '/reports',
  unblock: (username: string) => `/blocks/${encodeURIComponent(username)}`,
  // --- P4 devices / keys ---
  devicesRegister: '/devices/register',
  deviceKey: (deviceId: string) => `/keys/${deviceId}`,
  deviceKeyByUser: (username: string) => `/keys/by-user/${username}`,
  devicesBinding: '/devices/binding',
  // ⚠️ 아래 5개는 **서버에 존재하지 않는다**(Phase 6 · 2026-08-03 에 라우터
  // `binu_server/api/routers/media.py` 자체가 삭제됐다). 서버 라우트 전수 대조 결과
  // /media 하위에 실제로 있는 것은 uploads · upload_ticket · upload/{id} ·
  // download/{id} · blob/{id} · DELETE /media/{id} 뿐이다. 호출하면 404/405 다.
  //
  // 남겨 둔 이유는 **되살릴 수 있어서가 아니라** 아직 컴파일에 걸려 있어서다:
  // 레거시 스레드 3종(normal-chat-thread · normal-e2e-chat-thread ·
  // secret-chat-thread)과 document-preview-modal · normal-media-content 가 이걸
  // 참조한다. 지금은 플래그(normal-e2ee-flag · secret-chat-option-b-flag)가 켜져
  // 있어 렌더되지 않지만, `as boolean` 이라 dead-code 제거가 안 되고
  // [conversationId].tsx 의 분기도 살아 있다 — **플래그를 되돌리는 순간 이미지
  // 버블 전부가 404 로 멈춘다.** 되돌릴 계획이 있다면 먼저 그 화면들을
  // Signal 봉투 + presigned 경로(normal-media-api.ts)로 옮겨야 한다.
  //
  // --- P4 protected media access (서버 삭제됨 · 죽은 경로) ---
  mediaRequestAccess: (messageId: string) => `/media/${messageId}/request-access`,
  mediaApprove: (messageId: string) => `/media/${messageId}/approve`,
  mediaDeny: (messageId: string) => `/media/${messageId}/deny`,
  // --- 미디어 인라인 업로드/다운로드 (이슈 #10 · 서버 삭제됨 · 죽은 경로) ---
  mediaUpload: '/media',
  mediaDownload: (mediaId: string) => `/media/${mediaId}`,
  // --- 대용량 미디어 presigned 업로드 (비밀채팅 동영상) ---
  mediaUploads: '/media/uploads',
  mediaUploadComplete: (mediaId: string) => `/media/uploads/${mediaId}/complete`,
  mediaUploadDownloadUrl: (mediaId: string) => `/media/uploads/${mediaId}/download-url`,
  // --- 라임이(온디바이스 AI) 모델 파일 — 크기 · md5 와 받을 주소(서버 중계면 Bearer · Range, S3 면 서명 주소) ---
  aiModel: '/ai/model',
  // --- 지금 쓸 AI 모델 — B200 에서 서명한 매니페스트(로그인 필요, 앱이 서명을 확인한다). 옛 서버엔 없다(404) ---
  aiModelCurrent: '/ai/model/current',
  // --- 라임이 제보 — 사용자가 직접 보낸 오류 유형 · 설명 · 최근 대화(학습 데이터). 옛 서버엔 없다(404) ---
  aiReports: '/ai/reports',
  // --- 모듈 고장 기록 — 코드 · 시각 · 오류값뿐. 옛 서버엔 없다(404) ---
  moduleFaults: '/module/faults',
  // --- 프로필 (내 프로필 화면 + 가입 화면 handle 미리보기/중복확인) ---
  me: '/me',
  meHandle: '/me/handle',
  meNickname: '/me/nickname',
  meBio: '/me/bio',
  meProfileImage: '/me/profile-image',
  // 비공개 계정 켜기/끄기 (2026-10-27). 정확히 `/me` 가 아니라서 옛 서버의 404 가 "계정 없음"
  // (`isAccountGone`) 으로 읽히지 않는다.
  mePrivacy: '/me/privacy',
  meModuleSeen: '/me/module-seen',
  // /handle/suggest 와 /username/check 는 public — 가입 화면이 로그인 전에 호출한다.
  handleSuggest: '/handle/suggest',
  usernameCheck: '/username/check',
  // ⚠️ /handle/check 는 **public 이 아니다.** 핸들 공간을 로그인 없이 훑을 수 있으면
  // 그 자체로 사용자 열거 수단이 된다(응답에 소유자 정보를 안 싣는 것과 별개의 방어선).
  handleCheck: '/handle/check',
  // --- FCM 원격 푸시 (Issue #34) ---
  pushRegister: '/push/register',
  pushUnregister: '/push/unregister',
  // 앱 아이콘 숫자 — 앱이 꺼져 있는 동안 서버가 알림에 실을 기준 (2026-10-20).
  pushBadge: '/push/badge',
  // 아이폰 편지 Live Activity(다이내믹 아일랜드) 토큰 · 떠 있는 목록 (2026-10-23).
  pushLiveActivity: '/push/live-activity',
  pushLiveActivitySync: '/push/live-activity/sync',
} as const;

/** Paths that MUST be requested without a Bearer token (`auth: false`). */
export const publicPaths = [
  endpoints.login,
  endpoints.register,
  endpoints.health,
  endpoints.activeNotices,
  endpoints.appVersion,
  endpoints.phoneAuthRequest,
  endpoints.phoneAuthVerify,
  endpoints.phoneAuthSignup,
  endpoints.handleSuggest,
  endpoints.usernameCheck,
] as const;
