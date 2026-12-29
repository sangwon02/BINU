import type { AppLanguage } from '@/features/i18n/language-store';

/**
 * 개인정보 처리방침 본문 — 설정 › 개인정보 › "개인정보 처리방침" 이 연다 (2026-11-09).
 *
 * ⚠️ **초안이다 — 출시 전 법무 검토 필수.** 앱 · 서버 코드가 실제로 모으는 것(2026-11-09 기준)을 보고
 * 썼다: 전화번호(SOLAPI · 미국 번호는 Twilio 문자 인증) · 이름 · @아이디 · 상태 메시지 · 프로필 사진 · 기기 ID · 기기 공개키 ·
 * 모듈 식별자/공개키 지문 · 푸시 토큰(Firebase) · Live Activity 토큰 · 연락처 번호(자동 추가를 켠 경우,
 * 맞춘 뒤 저장하지 않음) · 암호화된 메시지 · 미디어(AWS S3) · 친구 · 차단 관계 · 라임이 제보.
 * 코드로 알 수 없는 값은 `[ ]` 로 남겼다 — 보호책임자 · 연락처 · 시행일 · 보관 기간 · 국외 이전.
 *
 * 2026-12-10: 회원 탈퇴(`DELETE /me`) · 사용자 신고(`POST /reports`)가 생겨 1 · 2 · 4 · 7 조를 코드에 맞췄다.
 * 탈퇴 뒤 서버에 남는 것: 내부 식별자 · 공개키(`retired_usernames`), 보낸 미디어의 암호문, 남이 낸 신고(`user_reports`), 단톡의
 * "나갔습니다" 줄. 일반 채팅 미디어는 자동으로 지우는 기능이 없어 보관 기간을 `[ ]` 로 둔다.
 * 2026-12-17: 미국 번호 가입이 생겨 6 조에 Twilio 를 더했다.
 * 본문을 바꾸면 `PRIVACY_POLICY_VERSION` 도 올린다.
 *
 * 2026-11-09 사용자 결정: 가입 흐름(약관 동의 화면)에서는 본문을 열지 않는다 — 설정에서만 본다.
 */

export const PRIVACY_POLICY_VERSION = '2026-12-17-draft';

export interface PolicySection {
  heading: string;
  body: string;
}

export interface PolicyDocument {
  title: string;
  sections: PolicySection[];
}

const KO: PolicyDocument = {
  title: '개인정보 처리방침',
  sections: [
    {
      heading: '들어가며',
      body: '[운영자명](이하 "회사")은 BINU 이용자의 개인정보를 개인정보 보호법 등 관련 법령에 따라 처리하며, 어떤 정보를 왜 · 얼마나 처리하는지 아래와 같이 알려 드립니다.',
    },
    {
      heading: '1. 처리하는 개인정보',
      body: '[필수]\n· 휴대폰 번호 — 본인 확인 · 로그인 · 중복 가입 방지\n· 이름(닉네임), @아이디, 서버가 만든 내부 식별자\n· 기기 정보 — 기기 ID, 기기 이름, 암호화용 공개키\n· 알림용 토큰 — 푸시 토큰, (아이폰) Live Activity 토큰\n· 서비스 이용 기록 — 접속 · 로그인 시각, 친구 · 차단 관계, 읽음 표시\n\n[선택 · 기능을 쓸 때만]\n· 상태 메시지, 프로필 사진\n· BINU 보안 모듈 식별자와 공개키 지문 — 모듈 등록 시\n· 연락처의 전화번호 — "연락처로 친구 자동 추가"를 켠 경우, BINU 가입자를 찾는 데만 쓰고 저장하지 않습니다(이미 추가한 사람의 계정만 기록)\n· 연결한 PC의 이름과 암호화용 공개키 — PC 비누를 쓰는 경우\n· 라임이 제보 — 직접 보낸 오류 유형 · 설명과, 보내기 전에 화면에 보여 드린 최근 대화(최대 10개)\n· 사용자 신고 — 신고한 사람과 신고 대상, 이유, 설명(대화 내용은 받지 않습니다)',
    },
    {
      heading: '2. 메시지와 미디어',
      body: '채팅 메시지와 사진 · 파일은 이용자 기기에서 암호화된 뒤 전송 · 저장됩니다. 회사는 암호화된 데이터를 전달 · 보관할 뿐 내용을 볼 수 없습니다. 다만 이용자가 라임이 제보로 직접 보낸 대화는 암호화하지 않은 상태로 저장하며, 라임이를 개선(학습)하는 데 씁니다. 사라지는 메시지는 정한 시간이 지나면 앱에서 지워집니다. 비밀 채팅에서는 알림에도 내용이 표시되지 않습니다.',
    },
    {
      heading: '3. 이용 목적',
      body: '· 회원 식별, 가입 · 로그인, 부정 이용 방지\n· 메시지 전달, 친구 찾기 · 추가, 알림 발송\n· 보안 모듈 등록과 비밀 채팅 제공\n· 문의 응대, 신고 처리, 서비스 오류와 라임이 개선',
    },
    {
      heading: '4. 보관 기간과 파기',
      body: '· 회원 정보: 탈퇴할 때까지. 탈퇴하면 지체 없이 파기합니다. 다만 같은 계정이 다시 만들어지지 않게 내부 식별자와 그 공개키는 남기고, 다른 이용자가 낸 신고 기록과 단체 채팅방의 입장 · 퇴장 안내에 적힌 이름은 남습니다. 이미 보낸 메시지와 암호화된 사진 · 파일은 상대방이 계속 볼 수 있습니다.\n· 휴대폰 인증 기록: 인증 후 [기간] 보관 뒤 파기합니다. 인증만 하고 가입을 마치지 않은 번호도 같습니다.\n· 암호화된 메시지: 상대가 받으면 삭제합니다. 받지 않으면 최대 30일까지 전달을 기다린 뒤 삭제합니다.\n· 암호화된 사진 · 파일: [기간] 보관 뒤 삭제합니다.\n· 라임이 제보 · 사용자 신고: 보낸 사람이 탈퇴하면 함께 삭제합니다.\n· 법령에 따라 보관해야 하는 정보는 그 기간 동안 따로 보관합니다(예: 통신비밀보호법상 접속 기록 3개월).\n전자 파일은 복구할 수 없는 방법으로 지웁니다.',
    },
    {
      heading: '5. 제3자 제공',
      body: '회사는 이용자의 동의나 법령에 근거가 있는 경우가 아니면 개인정보를 다른 곳에 제공하지 않습니다.',
    },
    {
      heading: '6. 처리 위탁',
      body: '· SOLAPI(누리고) — 인증 문자 발송(한국 번호)\n· Twilio(미국) — 인증 문자 발송(미국 번호)\n· Amazon Web Services — 서버 운영, 암호화된 미디어 저장\n· Google Firebase — 앱 푸시 알림 발송\n· Apple — 아이폰 알림 · Live Activity 전달\n위탁받은 곳이 개인정보를 안전하게 처리하도록 계약으로 관리합니다. 일부는 국외(미국 등)에 저장될 수 있습니다: [국외 이전 항목 · 국가 · 일시 · 방법 기재].',
    },
    {
      heading: '7. 이용자의 권리',
      body: '이용자는 언제든지 자신의 개인정보를 조회 · 수정 · 삭제하거나 처리 정지를 요청할 수 있습니다. 앱의 설정 · 프로필에서 직접 바꾸거나, 아래 연락처로 요청하면 지체 없이 처리합니다. 탈퇴는 설정 › 개인정보 › 회원 탈퇴에서 바로 할 수 있습니다. 선택 항목 동의는 언제든 거둘 수 있습니다.',
    },
    {
      heading: '8. 안전성 확보 조치',
      body: '메시지 종단간 암호화, 전송 구간 암호화(HTTPS), 비밀 채팅의 보안 모듈 잠금, 접근 권한 최소화, 접속 기록 보관 등 조치를 합니다.',
    },
    {
      heading: '9. 만 14세 미만',
      body: '회사는 만 14세 미만 아동의 가입을 받지 않습니다.',
    },
    {
      heading: '10. 개인정보 보호책임자',
      body: '· 책임자: [이름 · 직책]\n· 연락처: [이메일]\n개인정보 침해 신고 · 상담은 개인정보침해신고센터(국번 없이 118), 개인정보분쟁조정위원회(1833-6972)에도 할 수 있습니다.',
    },
    {
      heading: '11. 변경',
      body: '이 방침을 바꾸면 시행 7일 전부터 앱 안에서 알립니다.\n시행일: [시행일]',
    },
  ],
};

const EN: PolicyDocument = {
  title: 'Privacy Policy',
  sections: [
    {
      heading: 'Introduction',
      body: '[Operator] (the "Company") processes the personal data of BINU users under the Personal Information Protection Act and other applicable laws. This policy explains what we process, why, and for how long.',
    },
    {
      heading: '1. What we collect',
      body: '[Required]\n· Phone number — identity check, sign-in, preventing duplicate accounts\n· Name (nickname), @handle and an internal ID created by the server\n· Device info — device ID, device name, public keys for encryption\n· Notification tokens — push token, Live Activity token (iPhone)\n· Usage records — sign-in times, friends and blocks, read receipts\n\n[Optional — only when you use the feature]\n· Status message, profile photo\n· BINU security module ID and public key fingerprint — when you register a module\n· Phone numbers in your contacts — only if "Add Friends from Contacts" is on; used only to find BINU users and not stored (we keep only which accounts were added)\n· Name and encryption public key of a linked PC — if you use BINU PC\n· Lime reports — the error type and details you send, plus the recent messages shown to you before sending (up to 10)\n· User reports — who reported whom, the reason and details (no chat contents)',
    },
    {
      heading: '2. Messages and media',
      body: 'Messages, photos and files are encrypted on your device before they are sent and stored. The Company only relays and stores encrypted data and cannot see the contents. The exception is messages you choose to send in a Lime report: they are stored unencrypted and used to improve (train) Lime. Disappearing messages are deleted from the app once their time runs out. Secret chat notifications never show message contents.',
    },
    {
      heading: '3. Why we use it',
      body: '· Identifying members, sign-up and sign-in, preventing abuse\n· Delivering messages, finding and adding friends, sending notifications\n· Registering security modules and providing secret chats\n· Answering enquiries, handling reports, fixing errors and improving Lime',
    },
    {
      heading: '4. Retention and deletion',
      body: '· Account data: until you delete your account, then destroyed without delay. We keep the internal ID and its public key so the same account can’t be created again. Reports other users made and your name in group join/leave notices also remain. People you messaged can still see the messages and encrypted photos and files you sent.\n· Phone verification records: kept for [period] after verification, including numbers that never finished sign-up.\n· Encrypted messages: deleted once delivered, or after waiting up to 30 days for delivery.\n· Encrypted photos and files: deleted after [period].\n· Lime reports and user reports: deleted when the sender deletes their account.\n· Data the law requires us to keep is stored separately for that period (e.g. access logs for 3 months under the Protection of Communications Secrets Act).\nElectronic files are erased so they cannot be recovered.',
    },
    {
      heading: '5. Sharing with third parties',
      body: 'We do not share personal data with others unless you agree or the law requires it.',
    },
    {
      heading: '6. Processors',
      body: '· SOLAPI — sending verification texts (Korean numbers)\n· Twilio (US) — sending verification texts (US numbers)\n· Amazon Web Services — servers and encrypted media storage\n· Google Firebase — push notifications\n· Apple — iPhone notifications and Live Activities\nWe bind processors by contract to handle data safely. Some data may be stored abroad (e.g. the US): [items · country · timing · method].',
    },
    {
      heading: '7. Your rights',
      body: 'You may view, correct or delete your data or ask us to stop processing it at any time — in the app’s settings and profile, or by contacting us below. You can delete your account in Settings › Privacy › Delete Account. You may withdraw optional consents at any time.',
    },
    {
      heading: '8. Security',
      body: 'End-to-end message encryption, encryption in transit (HTTPS), module locking for secret chats, least-privilege access and access logging.',
    },
    {
      heading: '9. Children',
      body: 'We do not accept sign-ups from children under 14.',
    },
    {
      heading: '10. Privacy officer',
      body: '· Officer: [name · title]\n· Contact: [email]\nYou may also contact the Personal Information Infringement Report Center (118) or the Personal Information Dispute Mediation Committee (1833-6972).',
    },
    {
      heading: '11. Changes',
      body: 'We give in-app notice 7 days before changes take effect.\nEffective date: [date]',
    },
  ],
};

/** 앱 언어에 맞는 처리방침. 한국어가 원문이다. */
export function privacyPolicy(language: AppLanguage): PolicyDocument {
  return language === 'ko' ? KO : EN;
}
