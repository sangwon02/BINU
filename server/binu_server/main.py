"""binu_server.main — FastAPI 앱 팩토리.

`create_app()` 이 도메인별 APIRouter 를 조립하고 startup/shutdown 훅을 붙인 FastAPI
인스턴스를 만든다. `app = create_app()` 으로 `uvicorn binu_server:app` 가 동작한다.
serverPostgres.py 에 흩어져 있던 라우트/라이프사이클을 동작 보존한 채로 옮겼다.
"""

import asyncio
import os
from datetime import timedelta
from pathlib import Path

from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles
from sqlalchemy import delete, select

from binu_server.api.routers import (
    ai_models,
    ai_reports,
    app_version,
    auth,
    conversations,
    coshow_characters,
    devices_keys,
    drm,
    epoch_messages,
    epoch_prekeys,
    friends,
    group_conversations,
    me,
    media_uploads,
    messaging,
    nearby,
    normal_device_mailbox,
    normal_devices,
    notices,
    pc,
    pixel_recipes,
    poke,
    push,
    sms_auth,
    ws,
)
from binu_server.api.routers import (
    groups as sealed_groups,
)
from binu_server.api.routers.normal_e2ee import (
    delivery_tokens as normal_delivery_tokens,
)
from binu_server.api.routers.normal_e2ee import groups as normal_groups
from binu_server.api.routers.normal_e2ee import identity as normal_identity
from binu_server.api.routers.normal_e2ee import kauthor as normal_kauthor
from binu_server.api.routers.normal_e2ee import media as normal_media
from binu_server.api.routers.normal_e2ee import messages as normal_messages
from binu_server.api.routers.normal_e2ee import (
    module_identity as normal_module_identity,
)
from binu_server.api.routers.normal_e2ee import prekeys as normal_prekeys
from binu_server.db import normal_devices as _normal_devices_models  # noqa: F401 — metadata 등록
from binu_server.db import normal_e2ee as _normal_e2ee_models  # noqa: F401 — metadata 등록
from binu_server.db.models import MediaUpload, OutboundMessage
from binu_server.db.normal_devices import PcPairing
from binu_server.db.normal_e2ee import MessageQueue
from binu_server.db.schema_tools import ensure_binu3_lite_v2_baseline
from binu_server.db.session import close_db, get_db, init_db
from binu_server.helpers import now_utc
from binu_server.services.sms import assert_sms_config_is_deployable
from binu_server.storage import get_large_media_storage

# 대용량 미디어 행 TTL — OutboundMessage 만료(30일)보다 하루 여유를 둔다.
# blob 자체는 S3 버킷 라이프사이클(media-large/ 프리픽스 30일)이 지운다; 여기서는
# 로컬 백엔드 blob 만 best-effort 로 함께 지운다.
_MEDIA_UPLOAD_TTL = timedelta(days=31)


async def _purge_expired_outbound():
    while True:
        await asyncio.sleep(3600)
        try:
            async with get_db() as db:
                result = await db.execute(
                    delete(OutboundMessage).where(OutboundMessage.expires_at < now_utc())
                )
                await db.commit()
                count = result.rowcount if hasattr(result, "rowcount") else "?"
                # 일반 메시지 큐는 받는 사람이 접속할 때 만료(7일)를 치운다 — 다시 안 오는 사람 것은 여기서 30일에.
                await db.execute(
                    delete(MessageQueue).where(MessageQueue.queued_at < now_utc() - timedelta(days=30))
                )
                await db.commit()
                if count:
                    print(f"[INFO] Purged {count} expired outbound messages")
        except Exception as exc:
            print(f"[WARN] Outbound message purge failed: {exc}")
        try:
            # PC 비누 QR 연결 기록 — 2분짜리라 하루 지난 것은 지운다(승인 · 연결 결과는 normal_devices 에 있다).
            async with get_db() as db:
                await db.execute(
                    delete(PcPairing).where(PcPairing.expires_at < now_utc() - timedelta(days=1))
                )
                await db.commit()
            await normal_device_mailbox.purge_device_queue()
        except Exception as exc:
            print(f"[WARN] PC pairing purge failed: {exc}")
        try:
            cutoff = now_utc() - _MEDIA_UPLOAD_TTL
            async with get_db() as db:
                expired_ids = (
                    (
                        await db.execute(
                            select(MediaUpload.media_id).where(MediaUpload.created_at < cutoff)
                        )
                    )
                    .scalars()
                    .all()
                )
                if expired_ids:
                    await db.execute(
                        delete(MediaUpload).where(MediaUpload.media_id.in_(expired_ids))
                    )
                    await db.commit()
            if expired_ids:
                storage = get_large_media_storage()
                for media_id in expired_ids:
                    await storage.delete(media_id)  # best-effort (S3 는 멱등)
                print(f"[INFO] Purged {len(expired_ids)} expired media uploads")
        except Exception as exc:
            print(f"[WARN] Media upload purge failed: {exc}")


# Swagger(/docs) 태그 — 프론트가 도메인별로 한눈에 보도록 그룹핑·설명·순서를 정의한다.
# 각 라우터 모듈은 아래 태그 하나에 매핑된다(auth 는 /health 만 "시스템"으로 분리).
_TAGS_METADATA = [
    {"name": "인증 (Auth)", "description": "로그인 · 회원가입(휴대폰 인증 필수)."},
    {"name": "SMS 본인인증 (SMS)", "description": "회원가입용 휴대폰 SMS 인증 요청/확인 (Issue #114)."},
    {"name": "디바이스·키 (Devices & Keys)", "description": "디바이스/모듈 키 등록 · 공개키 조회 · 바인딩 해제."},
    {"name": "친구 (Friends)", "description": "친구 목록 · 요청 조회/생성 · 수락 · 거절."},
    {"name": "프로필 (Profile)", "description": "내 프로필 조회/수정(handle·nickname·bio) · 프로필 사진 업로드/삭제 · username 중복확인."},
    {
        "name": "대화·방 (Conversations)",
        "description": "대화 목록/생성(DM) · 대화 정책(사라지는 메시지) · 비밀방 키 메타 · "
        "송신자별 wrap 키 · 방 폭파.",
    },
    {
        "name": "단톡방 (Group Chat)",
        "description": "그룹 대화 생성/검색/참여 · 멤버·방장·부방장 관리 · 공지/정보/설정 · 초대 링크.",
    },
    {
        "name": "봉인 그룹 (Sealed Groups)",
        "description": "P2-B · 그룹 owner/멤버/이름/description 을 서버 평문 저장 폐기. "
        "앱이 그룹 마스터 키로 봉인한 blob 만 서버에 저장 · 서버는 pinned Ed25519 "
        "pub 로 signature 검증만 수행. 정상 · 비밀 그룹 공통.",
    },
    {
        "name": "메시지 (Messages)",
        "description": "메시지 조회/전송/수정/삭제 · 읽음 영수증 · 시그널 · 오프라인 pending 큐.",
    },
    {
        "name": "미디어 (Media)",
        "description": (
            "미디어 첨부 CDN 티켓 발급 · presigned upload/download · 대용량 blob presigned "
            "업로드. 서버는 봉인된 opaque 암호문만 저장 · MIME/원본크기/썸네일/승인 상태 "
            "일체 미보유 (Phase 6). 문서 미리보기·인라인 업로드·승인 워크플로우는 폐기."
        ),
    },
    {"name": "실시간 (WebSocket)", "description": "실시간 메시지/이벤트 스트림 (`/ws`)."},
    {
        "name": "푸시 (Push)",
        "description": "FCM 디바이스 토큰 등록/해제. 오프라인 수신자에게 일반채팅 새 메시지 알림 "
        "(비밀채팅은 발송하지 않는다).",
    },
    {
        "name": "콕 찌르기 (Poke)",
        "description": "친구 콕 찌르기 · 반응하면 열리는 1회성 콕 채팅(메모리뿐 · 봉인된 글만 중계).",
    },
    {
        "name": "정상채팅 Signal (Normal E2EE)",
        "description": "Phase 1 M8 — X3DH · Double Ratchet · Sealed Sender · Sender Keys. "
        "서버는 identity/prekey 공개키와 opaque OuterEnvelope 만 저장/라우팅한다.",
    },
    {"name": "시스템 (System)", "description": "헬스체크 등 운영용 엔드포인트."},
]

# 라우터 모듈 → Swagger 태그. auth 는 /login·/register·/health 가 섞여 있어 라우터 파일에서
# 라우트별 태그를 직접 지정하므로 여기서 제외한다.
_ROUTER_TAGS = {
    sms_auth: "SMS 본인인증 (SMS)",
    devices_keys: "디바이스·키 (Devices & Keys)",
    friends: "친구 (Friends)",
    me: "프로필 (Profile)",
    conversations: "대화·방 (Conversations)",
    group_conversations: "단톡방 (Group Chat)",
    sealed_groups: "봉인 그룹 (Sealed Groups)",
    messaging: "메시지 (Messages)",
    media_uploads: "미디어 (Media)",
    ai_models: "AI 모델 (AI Models)",
    ai_reports: "AI 제보 (AI Reports)",
    push: "푸시 (Push)",
    poke: "콕 찌르기 (Poke)",
    pixel_recipes: "프로필 (Profile)",
    coshow_characters: "프로필 (Profile)",
    nearby: "주변 찾기 (Nearby)",
    notices: "시스템 (System)",
    app_version: "시스템 (System)",
    ws: "실시간 (WebSocket)",
    normal_identity: "정상채팅 Signal (Normal E2EE)",
    normal_prekeys: "정상채팅 Signal (Normal E2EE)",
    epoch_prekeys: "비밀채팅 Epoch",
    epoch_messages: "비밀채팅 Epoch",
    normal_messages: "정상채팅 Signal (Normal E2EE)",
    normal_groups: "정상채팅 Signal (Normal E2EE)",
    normal_delivery_tokens: "정상채팅 Signal (Normal E2EE)",
    normal_media: "정상채팅 Signal (Normal E2EE)",
    normal_kauthor: "정상채팅 Signal (Normal E2EE)",
    normal_module_identity: "정상채팅 Signal (Normal E2EE)",
    normal_devices: "정상채팅 Signal (Normal E2EE)",  # PC 비누 · BINU_PC_ENABLED=1 일 때만 동작
    pc: "디바이스·키 (Devices & Keys)",  # PC 비누 QR 연결 · 같은 플래그
    normal_device_mailbox: "정상채팅 Signal (Normal E2EE)",  # PC 비누 기기별 메시지함 · 같은 플래그
}


def _docs_enabled() -> bool:
    return os.getenv("BINU_ENV", "").strip().lower() == "development"


def create_app() -> FastAPI:
    app = FastAPI(
        title="BINU API",
        version="0.1.0",
        description="BINU — 하드웨어 모듈 기반 E2EE 메신저 백엔드 (FastAPI). "
        "엔드포인트는 아래 도메인 태그로 분류돼 있다.",
        openapi_tags=_TAGS_METADATA,
        # API 문서(/openapi.json · /docs · /redoc)는 dev(BINU_ENV=development)에서만 연다.
        # 운영 .env 엔 값이 없어 닫힌다. openapi_url 이 없으면 /docs · /redoc 도 안 생긴다.
        openapi_url="/openapi.json" if _docs_enabled() else None,
    )

    # 프로필 사진을 비롯한 정적 파일 — server/uploads/ 를 /static/ 으로 노출.
    # 디렉토리가 없으면 만들어 둔다(첫 부팅).
    uploads_dir = Path(__file__).resolve().parent.parent / "uploads"
    (uploads_dir / "profiles").mkdir(parents=True, exist_ok=True)
    app.mount("/static", StaticFiles(directory=str(uploads_dir)), name="static")

    # auth 는 라우트별 태그(인증/시스템)를 파일에서 직접 지정.
    app.include_router(auth.router)
    app.include_router(drm.router)
    for module, tag in _ROUTER_TAGS.items():
        app.include_router(module.router, tags=[tag])

    @app.on_event("startup")
    async def _on_startup():
        # SMS 설정 검사가 먼저 — 위험한 조합이면 DB 를 건드리기 전에 부팅을 거부한다.
        assert_sms_config_is_deployable()
        await init_db()
        created = await ensure_binu3_lite_v2_baseline()
        print(f"[INFO] Database initialized, baseline policies created={created}")
        asyncio.create_task(_purge_expired_outbound())

    @app.on_event("shutdown")
    async def _on_shutdown():
        await epoch_messages.close_connections()
        await close_db()
        print("[INFO] Database connection closed")

    return app


app = create_app()
