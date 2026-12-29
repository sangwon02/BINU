$ErrorActionPreference = "Stop"

function Resolve-NcsToolchainDir {
  param(
    [string]$NcsRoot = "C:\ncs",
    [string]$NcsVersion = "v3.2.4"
  )

  $toolchainsJson = Join-Path $NcsRoot "toolchains\toolchains.json"
  if (Test-Path $toolchainsJson) {
    try {
      $data = Get-Content -Raw $toolchainsJson | ConvertFrom-Json
      foreach ($entry in $data) {
        foreach ($tc in $entry.toolchains) {
          if ($tc.ncs_versions -contains $NcsVersion) {
            $bundleId = $tc.identifier.bundle_id
            if ($bundleId) {
              $dir = Join-Path $NcsRoot ("toolchains\" + $bundleId)
              if (Test-Path $dir) { return $dir }
            }
          }
        }
      }
    } catch {
      # Fall through to directory scan below
    }
  }

  $fallback = Get-ChildItem -Path (Join-Path $NcsRoot "toolchains") -Directory -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -match "^[0-9a-f]{10}$" } |
    Select-Object -First 1

  if ($fallback) { return $fallback.FullName }
  throw "Could not resolve NCS toolchain directory under '$NcsRoot\toolchains'."
}

function Prepend-Path {
  param([Parameter(Mandatory=$true)][string]$PathToAdd)
  if (-not (Test-Path $PathToAdd)) { return }
  $parts = $env:Path -split ";"
  if ($parts -contains $PathToAdd) { return }
  $env:Path = "$PathToAdd;$env:Path"
}

function Append-Path {
  param([Parameter(Mandatory=$true)][string]$PathToAdd)
  if (-not (Test-Path $PathToAdd)) { return }
  $parts = $env:Path -split ";"
  if ($parts -contains $PathToAdd) { return }
  $env:Path = "$env:Path;$PathToAdd"
}

$NcsRoot = "C:\ncs"
$NcsVersion = "v3.2.4"
$NcsVersionDir = Join-Path $NcsRoot $NcsVersion
if (-not (Test-Path $NcsVersionDir)) {
  throw "NCS version directory not found: $NcsVersionDir"
}

$ToolchainDir = Resolve-NcsToolchainDir -NcsRoot $NcsRoot -NcsVersion $NcsVersion

$env:ZEPHYR_BASE = Join-Path $NcsVersionDir "zephyr"
if (-not (Test-Path $env:ZEPHYR_BASE)) {
  throw "ZEPHYR_BASE not found: $env:ZEPHYR_BASE"
}

$env:ZEPHYR_TOOLCHAIN_VARIANT = "zephyr"
$env:ZEPHYR_SDK_INSTALL_DIR = Join-Path $ToolchainDir "opt\zephyr-sdk"

# Pin the bundled interpreter's home to the toolchain's own python. Without this,
# a system-wide Python 3.12 install injects its Lib/DLLs into sys.path via the
# registry PythonPath, so the toolchain python loads a mismatched _ctypes.pyd and
# every `west` invocation dies with "class must define a '_type_' attribute".
$env:PYTHONHOME = Join-Path $ToolchainDir "opt\bin"

# Ensure Python emits UTF-8 paths/content (important on Windows when paths contain non-ASCII).
$env:PYTHONUTF8 = "1"
$env:PYTHONIOENCODING = "utf-8"

Prepend-Path (Join-Path $ToolchainDir "opt\bin")
Prepend-Path (Join-Path $ToolchainDir "opt\bin\Scripts")
Prepend-Path (Join-Path $ToolchainDir "nrfutil\bin")

# 툴체인 번들 git + unix 유틸.  west 는 확장 명령(build/flash/sign 등)을 매니페스트
# 에서 읽어오는데, 그 전에 각 프로젝트가 클론돼 있는지 `git rev-parse --show-cdup`
# 으로 확인한다.  git 이 PATH 에 없으면 이 확인이 실패해 zephyr 프로젝트를 "미클론"
# 으로 보고 확장 명령을 통째로 건너뛴다.  증상은 엉뚱하게도
#   west: unknown command "build"; workspace C:\ncs\v3.2.4 does not define
#         this extension command
# 로 나와서 워크스페이스가 깨진 것처럼 보인다.  실제로는 git 이 없을 뿐이다.
#
# git 하나만, 그것도 PATH 맨 뒤에 붙인다.  번들 git 은 Git for Windows 라 usr\bin ·
# mingw64\bin 에 sh/perl/python 및 zlib 같은 공용 DLL 이 잔뜩 들어 있는데, 그것들까지
# PATH 에 넣으면 CMake 의 host-tool 탐색이 그쪽을 집어 설정 단계에서 프로세스가
# 통째로 죽는다 (0xC0000409 fast-fail).  west 가 필요로 하는 건 git.exe 뿐이다.
Append-Path (Join-Path $ToolchainDir "cmd")

Write-Host "NCS env loaded:"
Write-Host "  NCS_ROOT=$NcsRoot"
Write-Host "  NCS_VERSION=$NcsVersion"
Write-Host "  TOOLCHAIN_DIR=$ToolchainDir"
Write-Host "  ZEPHYR_BASE=$env:ZEPHYR_BASE"
Write-Host "  ZEPHYR_SDK_INSTALL_DIR=$env:ZEPHYR_SDK_INSTALL_DIR"
Write-Host ""
Write-Host "Sanity checks:"
# git 은 west 확장 명령 등록의 전제 조건이라 여기서 반드시 확인한다 (위 주석 참조).
$gitCmd = Get-Command git -ErrorAction SilentlyContinue
if ($gitCmd) {
  & $gitCmd.Source --version
} else {
  throw "git not found on PATH — west 가 'build'/'flash' 확장 명령을 등록하지 못한다."
}
& (Join-Path $ToolchainDir "opt\bin\Scripts\west.exe") --version
& (Join-Path $ToolchainDir "opt\bin\cmake.exe") --version | Select-Object -First 1
& (Join-Path $ToolchainDir "opt\bin\ninja.exe") --version
& (Join-Path $ToolchainDir "opt\zephyr-sdk\arm-zephyr-eabi\bin\arm-zephyr-eabi-gcc.exe") --version | Select-Object -First 1

