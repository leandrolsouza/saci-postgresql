$ErrorActionPreference = 'Stop'
Import-Module "$PSHOME\Modules\Microsoft.PowerShell.Utility"
Set-Location (Join-Path $PSScriptRoot '..')

$archive = 'postgresql-19.0-4-windows-x64-binaries.zip'
$sha256 = 'f46b3a4e94a932a3627e0ebc88935a13ed61cee9f6c476b6860635a76eb37e80'
$zip = "target/$archive"
New-Item -ItemType Directory -Force target | Out-Null
if (!(Test-Path -LiteralPath $zip)) {
    curl.exe --fail --location --silent --show-error --retry 3 "https://get.enterprisedb.com/postgresql/$archive" -o "$zip.part"
    if ($LASTEXITCODE) { throw "Could not download $archive" }
    if ((Get-FileHash "$zip.part").Hash -ne $sha256) { throw "Invalid SHA-256 for $archive" }
    Move-Item "$zip.part" $zip
} elseif ((Get-FileHash $zip).Hash -ne $sha256) {
    throw "Invalid SHA-256. Remove $zip and retry."
}

# Only ship the two clients, their dependencies and the accompanying notices.
$files = @(
    'pgsql/bin/pg_dump.exe', 'pgsql/bin/pg_restore.exe', 'pgsql/bin/libpq.dll',
    'pgsql/bin/libcrypto-3-x64.dll', 'pgsql/bin/libssl-3-x64.dll',
    'pgsql/bin/libintl-8.dll', 'pgsql/bin/libiconv-2.dll',
    'pgsql/bin/liblz4.dll', 'pgsql/bin/libzstd.dll',
    'pgsql/server_license.txt', 'pgsql/commandlinetools_3rd_party_licenses.txt'
)
$dest = 'src-tauri/pg-tools'
tar.exe -xf $zip -C $dest --strip-components 2 @($files -like 'pgsql/bin/*')
if ($LASTEXITCODE) { throw 'Could not extract PostgreSQL clients' }
tar.exe -xf $zip -C $dest --strip-components 1 @($files -notlike 'pgsql/bin/*')
if ($LASTEXITCODE) { throw 'Could not extract PostgreSQL notices' }

$vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
$runtime = & $vswhere -products '*' -find 'VC\Redist\MSVC\*\x64\Microsoft.VC*.CRT\vcruntime140.dll' |
    Select-Object -First 1
if (!$runtime) { throw 'Install the Visual Studio x64 C++ redistributable files.' }
Copy-Item -LiteralPath $runtime -Destination $dest -Force

foreach ($tool in 'pg_dump', 'pg_restore') {
    $version = & "$dest/$tool.exe" --version
    if ($LASTEXITCODE -or $version -ne "$tool (PostgreSQL) 19.0") { throw "Invalid $tool" }
    Write-Output $version
}
