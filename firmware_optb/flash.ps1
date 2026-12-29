param(
    # build.ps1 -Pcb 로 만든 PCB 이미지를 플래시.
    [switch]$Pcb,

    # build.ps1 -DkHall13 으로 만든 'DK + 홀센서 P0.13' 브링업 이미지를 플래시.
    [switch]$DkHall13,

    # 러너.  이 PC 에는 nRF Command Line Tools(nrfjprog)가 없고 SEGGER J-Link
    # V818 만 설치돼 있어 jlink 가 기본값이다.  nrfutil device 로 굽고 싶으면
    # -Runner nrfutil.
    [ValidateSet("jlink", "nrfutil", "nrfjprog")]
    [string]$Runner = "jlink",

    # 전체 소거 후 플래시.  ⚠️ NVS 가 함께 날아간다 — 모듈 identity_priv · K_seal ·
    # 방별 키 · 폰 바인딩이 전부 소멸하고 앱에서 재페어링이 필요하다.  평소 플래시는
    # NVS 를 보존하므로 이 스위치 없이 쓸 것.
    [switch]$EraseAll,

    # 플래시 전에 CTRL-AP 로 칩을 복구한다.
    #
    # 홀센서 펌웨어는 자석이 없다고 판단하면 부팅 몇 ms 만에 sys_poweroff() 로
    # System OFF(~0.4µA)에 들어간다.  이 상태에서는 디버그 전원 도메인이 내려가
    # SWD 가 아예 응답하지 않는다 — "굽고 나니 보드를 못 찾는다" 의 정체다.
    # (디버거가 붙어 있는 채로 진입하면 emulated System OFF 라 붙어 있지만,
    #  전원을 뺐다 꽂으면 진짜 System OFF 라 안 붙는다.)
    #
    # recover 는 코어가 응답하지 않아도 되는 CTRL-AP ERASEALL 경로를 쓰므로 이
    # 상태에서도 통한다.  단 칩 전체가 지워지므로 NVS 도 함께 날아간다.
    [switch]$Recover
)

$ErrorActionPreference = "Stop"

$here = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $here

. .\ncs-env.ps1

# build.ps1 과 같은 규칙으로 빌드 디렉터리를 찾는다 (OneDrive 바깥 · ASCII 경로).
$leafName  = Split-Path -Leaf $here
$buildRoot = Join-Path $env:USERPROFILE "binu-build"
$buildDir  = if ($Pcb) { Join-Path $buildRoot "$leafName`_pcb" }
             elseif ($DkHall13) { Join-Path $buildRoot "$leafName`_dk13" }
             else { Join-Path $buildRoot "$leafName`_dk" }

$hex = Join-Path $buildDir "zephyr\zephyr.hex"
if (-not (Test-Path $hex)) {
    $sw = if ($Pcb) { "-Pcb" } elseif ($DkHall13) { "-DkHall13" } else { "" }
    throw "빌드 산출물이 없다: $hex`n먼저 .\build.ps1 $sw 를 실행할 것."
}

# 오버레이를 빠뜨린 이미지를 PCB 에 굽는 사고를 막는다.  PCB 빌드인데 홀센서가
# P0.3 에 붙어 있으면 부팅 즉시 System OFF 로 벽돌처럼 보이므로 여기서 세운다.
$dts = Join-Path $buildDir "zephyr\zephyr.dts"
if (($Pcb -or $DkHall13) -and (Test-Path $dts)) {
    $hallCtx = Select-String -Path $dts -Pattern "hall_input: hall_input" -Context 0, 2 |
        Select-Object -First 1
    $hallPin = if ($hallCtx) { ($hallCtx.Context.PostContext -join " ") } else { "" }
    if ($hallPin -notmatch "gpio0 0xd") {
        $sw = if ($Pcb) { "-Pcb" } else { "-DkHall13" }
        throw "P0.13 빌드여야 하는데 홀센서가 그 핀이 아니다 — 오버레이가 안 먹은 이미지다.`n.\build.ps1 $sw -Pristine 로 다시 빌드할 것."
    }
}

Write-Host ""
Write-Host "플래시 : $buildDir" -ForegroundColor Cyan
Write-Host "러너   : $Runner" -ForegroundColor Cyan
if ($EraseAll) {
    Write-Host "경고   : ERASEALL — NVS(모듈 키 · 바인딩) 전부 소멸. 앱 재페어링 필요." -ForegroundColor Yellow
}
Write-Host ""

if ($Recover) {
    $nrfutil = Join-Path (Split-Path -Parent (Split-Path -Parent (Get-Command west).Source)) "..\nrfutil\bin\nrfutil.exe"
    if (-not (Test-Path $nrfutil)) {
        $nrfutil = "C:\ncs\toolchains\fd21892d0f\nrfutil\bin\nrfutil.exe"
    }
    Write-Host "CTRL-AP recover 중 (칩 전체 소거)..." -ForegroundColor Yellow
    & $nrfutil device recover
    if ($LASTEXITCODE -ne 0) { throw "recover 실패 — 배선/전원을 확인할 것." }
    Write-Host "recover 완료." -ForegroundColor Green
    Write-Host ""
}

$flashArgs = @("flash", "-d", $buildDir, "--runner", $Runner)
if ($EraseAll) { $flashArgs += @("--", "--erase") }

west @flashArgs

Write-Host ""
Write-Host "RTT 로그 보기:" -ForegroundColor Green
Write-Host "  & 'C:\Program Files\SEGGER\JLink_V818\JLinkRTTViewer.exe'" -ForegroundColor DarkGray
Write-Host "  (Target: nRF52840_xxAA / Interface: SWD / Speed: 4000 kHz)" -ForegroundColor DarkGray
Write-Host "  부팅 로그의 'Hall diag: pin=P0.13 ...' 줄로 배선을 확인할 것." -ForegroundColor DarkGray
