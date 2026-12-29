"""요청/응답 Pydantic 스키마 (도메인별 모듈로 분리).

왜: 라우터 핸들러가 받는 입력 검증 모델을 **도메인별 모듈**(auth·sms·devices·
conversations·messaging·media·friends)로 나눠 찾기/리뷰/확장을 쉽게 한다.

호환: 기존 `from binu_server.schemas import X` 가 그대로 동작하도록 모든 심볼을 여기서
re-export 한다. 동작/검증 규칙(Field 제약 등)은 1바이트도 바꾸지 않고 **파일만 이동**했다.
"""

from binu_server.schemas.auth import (
    FindIdRequestReq,
    FindIdVerifyReq,
    LoginReq,
    LoginSmsRequestReq,
    LoginVerifyReq,
    PhoneAuthRequestReq,
    PhoneAuthVerifyReq,
    PhoneSignupReq,
    RegisterReq,
    ResetPasswordConfirmReq,
    ResetPasswordRequestReq,
    ResetPasswordVerifyReq,
    UserInfo,
)
from binu_server.schemas.conversations import (
    AddMembersPayload,
    ConversationPolicyPayload,
    CreateGroupConversationPayload,
    CreateInvitePayload,
    GrantAdminsPayload,
    JoinByInvitePayload,
    TransferOwnerPayload,
    UpdateGroupInfoPayload,
    UpdateGroupSettingsPayload,
    UpdateNoticePayload,
)
from binu_server.schemas.devices import DeviceRegisterReq
from binu_server.schemas.friends import (
    AddFriendRequestPayload,
    BlockUserPayload,
    ContactsSyncReq,
    ReportUserPayload,
)
from binu_server.schemas.media import CreateMediaUploadPayload
from binu_server.schemas.messaging import (
    EditMessagePayload,
    PostSignalPayload,
    ReadReceiptPayload,
    SendMessagePayload,
    TypingPayload,
)
from binu_server.schemas.nearby import NearbyResolveReq
from binu_server.schemas.profile import (
    ChangeBioReq,
    ChangeHandleReq,
    ChangeNicknameReq,
    ChangePrivacyReq,
    ModuleSeenReq,
)
from binu_server.schemas.push import (
    LiveActivitySyncReq,
    LiveActivityTokenReq,
    PushBadgeReq,
    PushTokenRegisterReq,
    PushTokenUnregisterReq,
)
from binu_server.schemas.sms import SmsRequestReq, SmsVerifyReq

__all__ = [
    "AddFriendRequestPayload",
    "AddMembersPayload",
    "BlockUserPayload",
    "ReportUserPayload",
    "ContactsSyncReq",
    "ChangeBioReq",
    "ChangeHandleReq",
    "ChangeNicknameReq",
    "ChangePrivacyReq",
    "ModuleSeenReq",
    "ConversationPolicyPayload",
    "CreateGroupConversationPayload",
    "CreateInvitePayload",
    "CreateMediaUploadPayload",
    "DeviceRegisterReq",
    "EditMessagePayload",
    "FindIdRequestReq",
    "FindIdVerifyReq",
    "GrantAdminsPayload",
    "JoinByInvitePayload",
    "LoginReq",
    "LoginSmsRequestReq",
    "LoginVerifyReq",
    "PhoneAuthRequestReq",
    "PhoneAuthVerifyReq",
    "PhoneSignupReq",
    "NearbyResolveReq",
    "PostSignalPayload",
    "TypingPayload",
    "LiveActivitySyncReq",
    "LiveActivityTokenReq",
    "PushBadgeReq",
    "PushTokenRegisterReq",
    "PushTokenUnregisterReq",
    "ReadReceiptPayload",
    "RegisterReq",
    "ResetPasswordConfirmReq",
    "ResetPasswordRequestReq",
    "ResetPasswordVerifyReq",
    "SendMessagePayload",
    "SmsRequestReq",
    "SmsVerifyReq",
    "TransferOwnerPayload",
    "UpdateGroupInfoPayload",
    "UpdateGroupSettingsPayload",
    "UpdateNoticePayload",
    "UserInfo",
]
