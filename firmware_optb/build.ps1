param(
    # BT840F PCB (OOB PoC · Ø40mm) 타깃 빌드.
    #
    # ⚠️ PCB 에 구울 거면 이 스위치가 필수다.  없이 빌드하면 west 가 보드 이름으로
    # nrf52840dk_nrf52840.overlay 를 자동으로 집어가고, 그 오버레이는
    #   - 홀센서를 P0.3 (이 PCB 에서는 NC) 으로 잡고
    #   - led0 alias 가 DK 정의 그대로 P0.13 = 이 PCB 의 HALL_IN 을 가리켜
    #     led_indicator.c 가 홀센서 출력핀을 GPIO_OUTPUT 으로 구동한다
    # 결과: 부팅 즉시 "자석 없음" 판정 → sys_poweroff() → 벽돌처럼 보인다.
    [switch]$Pcb,

    # nRF52840 DK 인데 홀센서를 P0.13 (= PCB 와 같은 핀) 에 배선한 브링업 보드.
    # nrf52840dk_hall13.overlay 가 P0.13 을 홀 입력으로 잡고, 같은 핀에 물린
    # DK 의 LED1 노드를 죽이며, 상태 LED 를 LED2/LED3 으로 옮긴다.
    # UART 는 그대로 살려 둔다 (DK 는 VCOM 이 있으므로).
    [switch]$DkHall13,

    # 홀센서 게이팅 우회 (dev 전용).  자석/센서 없이 DK 로 BLE 만 확인할 때.
    # CMake 가 hall_sensor.c 를 소스에서 아예 빼므로 System OFF 경로가 사라진다.
    [switch]$SkipHallGate,

    # 모듈 키 재료 A/B.  실기기 두 대를 서로 다른 모듈로 띄울 때 한쪽에 B 를 준다.
    [ValidateSet("A", "B")]
    [string]$Board = "A",

    # 설정 캐시를 버리고 처음부터 빌드.
    [switch]$Pristine
)

$ErrorActionPreference = "Stop"

$here = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $here

. .\ncs-env.ps1

# ───────────────────────────────────────────────────────────────────────────
# 빌드 경로 정규화 — 이 저장소는 OneDrive 아래 '바탕 화면\oob\BINU-main (1)\...'
# 에 있는데, 그 경로로는 Zephyr 빌드가 성립하지 않는다.  west 가 부르는 cmake 가
# 보드 해석 직후 0xC0000409(STATUS_STACK_BUFFER_OVERRUN) 로 프로세스째 죽는다.
# 에러 메시지가 전혀 없어 원인을 찾기 어렵지만, 같은 명령을 ASCII 경로에서
# 돌리면 그대로 통과한다.  범인은 경로에 섞인 한글 · 공백 · 괄호다.
#
# 그래서 저장소 루트를 가리키는 짧은 ASCII 정션을 만들어 두고 west 에는 항상 그
# 경로를 넘긴다.  정션은 관리자 권한 없이 만들 수 있고 원본과 같은 파일을 보므로
# 소스 사본이 늘어나지 않는다 — 편집은 계속 원래 위치에서 하면 된다.
#
# 빌드 산출물은 OneDrive 바깥(binu-build)에 둔다.  동기화 대상 폴더 안에서
# 빌드하면 OneDrive 가 .obj 수만 개를 붙잡고 올려대다 파일 잠금으로 링크가 깨진다.
# ───────────────────────────────────────────────────────────────────────────

$repoRoot  = Split-Path -Parent $here          # ...\BINU-main
$leafName  = Split-Path -Leaf $here            # firmware_optb
$srcLink   = Join-Path $env:USERPROFILE "binu"
$buildRoot = Join-Path $env:USERPROFILE "binu-build"

function Resolve-JunctionTarget {
    param([string]$LinkPath)
    if (-not (Test-Path $LinkPath)) { return $null }
    $item = Get-Item $LinkPath -Force
    if ($item.LinkType -ne "Junction") { return $null }
    # PowerShell 5.1 의 .Target 은 배열로 나온다.
    return ($item.Target | Select-Object -First 1)
}

$currentTarget = Resolve-JunctionTarget -LinkPath $srcLink
if ($currentTarget -and ($currentTarget.TrimEnd('\') -ieq $repoRoot.TrimEnd('\'))) {
    # 이미 이 저장소를 가리키는 정션 — 그대로 쓴다.
} else {
    if (Test-Path $srcLink) {
        # 다른 체크아웃(예: 'CES 관련' 쪽 사본)을 가리키고 있으면 조용히 엉뚱한
        # 트리를 빌드하게 된다.  정션만 지운다 — 대상 파일은 건드리지 않는다.
        $item = Get-Item $srcLink -Force
        if ($item.LinkType -ne "Junction") {
            throw "$srcLink 이 정션이 아닌 실제 폴더다. 옮기거나 지운 뒤 다시 실행할 것."
        }
        Write-Host "기존 정션이 다른 저장소를 가리켜 다시 만든다: $currentTarget" -ForegroundColor Yellow
        [System.IO.Directory]::Delete($srcLink)
    }
    New-Item -ItemType Junction -Path $srcLink -Target $repoRoot | Out-Null
    Write-Host "ASCII 빌드 경로 정션 생성: $srcLink -> $repoRoot" -ForegroundColor DarkGray
}

$srcDir = Join-Path $srcLink $leafName

$env:BINU_OB_MODULE_BOARD = $Board
if ($SkipHallGate) {
    $env:BINU_OB_SKIP_HALL_GATE = "1"
} else {
    # 이전 셸에서 켜 둔 값이 남아 조용히 우회 빌드가 나가는 사고 방지.
    Remove-Item Env:\BINU_OB_SKIP_HALL_GATE -ErrorAction SilentlyContinue
}

$pristineMode = if ($Pristine) { "always" } else { "auto" }

# PCB 와 DK 는 devicetree · Kconfig 가 모두 달라 빌드 디렉터리를 반드시 나눈다.
# 한 디렉터리를 오가며 쓰면 -p auto 가 오버레이 교체를 놓쳐 이전 핀 배치가 남는다.
if ($Pcb) {
    $buildDir = Join-Path $buildRoot "$leafName`_pcb"
    Write-Host ""
    Write-Host "타깃 : BT840F PCB   hall=P0.13 · UART 배선 없음 · 로그는 RTT" -ForegroundColor Cyan
} elseif ($DkHall13) {
    $buildDir = Join-Path $buildRoot "$leafName`_dk13"
    Write-Host ""
    Write-Host "타깃 : nRF52840 DK  hall=P0.13 (PCB 와 동일 핀) · UART + RTT" -ForegroundColor Cyan
    Write-Host "       상태 LED 는 LED2(광고)/LED3(연결).  LED1 은 홀센서가 직접 켠다." -ForegroundColor DarkGray
} else {
    $buildDir = Join-Path $buildRoot "$leafName`_dk"
    Write-Host ""
    Write-Host "타깃 : nRF52840 DK  hall=P0.3 · UART 콘솔" -ForegroundColor Cyan
    if (-not $SkipHallGate) {
        Write-Host "경고 : 홀센서 게이트 ON — DK 의 P0.3 에 DRV5032 를 안 달았으면" -ForegroundColor Yellow
        Write-Host "       부팅 즉시 System OFF 된다.  -SkipHallGate 를 쓸 것." -ForegroundColor Yellow
    }
}
Write-Host "소스 : $srcDir" -ForegroundColor DarkGray
Write-Host "빌드 : $buildDir" -ForegroundColor DarkGray
Write-Host "키재료: BOARD $Board" -ForegroundColor Cyan
Write-Host ""

# 추가 인자는 통째로 따옴표로 묶는다 — 없이 보내면 PowerShell 이 네이티브 명령줄을
# 만들 때 '-DEXTRA_CONF_FILE=pcb.conf' 를 쪼개 cmake 가 설정 단계에서 죽는다.
if ($Pcb) {
    west build --no-sysbuild -b nrf52840dk/nrf52840 -d $buildDir -p $pristineMode $srcDir -- `
        "-DDTC_OVERLAY_FILE=binu_pcb.overlay" "-DEXTRA_CONF_FILE=pcb.conf"
} elseif ($DkHall13) {
    west build --no-sysbuild -b nrf52840dk/nrf52840 -d $buildDir -p $pristineMode $srcDir -- `
        "-DDTC_OVERLAY_FILE=nrf52840dk_hall13.overlay"
} else {
    west build --no-sysbuild -b nrf52840dk/nrf52840 -d $buildDir -p $pristineMode $srcDir
}

# 오버레이를 빠뜨린 빌드를 플래시하기 전에 여기서 걸러낸다 — 산출된 devicetree 에서
# 홀센서가 실제로 몇 번 핀에 붙었는지 되짚어 보여준다. 0xd=P0.13, 0x3=P0.3.
$dtsOut = Join-Path $buildDir "zephyr\zephyr.dts"
if (Test-Path $dtsOut) {
    $hall = Select-String -Path $dtsOut -Pattern "hall_input: hall_input" -Context 0, 2 |
        Select-Object -First 1
    Write-Host ""
    Write-Host "=== 산출 devicetree 의 홀센서 핀 ===" -ForegroundColor Green
    if ($hall) {
        ($hall.Line, $hall.Context.PostContext) | ForEach-Object { $_ } |
            ForEach-Object { Write-Host "  $($_.Trim())" }
    }
    Write-Host "  (gpio0 0xd = P0.13 = PCB / gpio0 0x3 = P0.3 = DK)" -ForegroundColor DarkGray
}

Write-Host ""
Write-Host "플래시:  .\flash.ps1 $(if ($Pcb) { '-Pcb' } elseif ($DkHall13) { '-DkHall13' })" -ForegroundColor Green
