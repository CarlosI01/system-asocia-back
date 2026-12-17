# Smoke test de la API ASOCIA.
# Uso: powershell -ExecutionPolicy Bypass -File scripts/smoke-test.ps1
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$base = 'http://127.0.0.1:4000/api/v1'
$logOut = Join-Path $env:TEMP 'asocia-api-smoke.out.log'
$logErr = Join-Path $env:TEMP 'asocia-api-smoke.err.log'

$server = Start-Process -FilePath 'node' `
  -ArgumentList @('node_modules/tsx/dist/cli.mjs', 'src/main.ts') `
  -WorkingDirectory $root `
  -RedirectStandardOutput $logOut `
  -RedirectStandardError $logErr `
  -PassThru

function Wait-Api {
  for ($i = 0; $i -lt 40; $i++) {
    try {
      $health = Invoke-RestMethod -Uri "$base/health" -Method Get -TimeoutSec 2
      if ($health.status -eq 'ok' -or $health.status -eq 'degraded') { return $health }
    } catch {
      Start-Sleep -Milliseconds 500
    }
  }
  throw "La API no respondió. Ver $logOut / $logErr"
}

function Invoke-Api {
  param(
    [string]$Method,
    [string]$Path,
    [hashtable]$Body,
    [string]$Token
  )

  $headers = @{ Accept = 'application/json' }
  if ($Token) { $headers.Authorization = "Bearer $Token" }

  $params = @{
    Uri = "$base$Path"
    Method = $Method
    Headers = $headers
    TimeoutSec = 15
  }
  if ($Body) {
    $params.Body = ($Body | ConvertTo-Json -Compress)
    $params.ContentType = 'application/json'
  }

  try {
    $response = Invoke-WebRequest @params
    return [pscustomobject]@{ Status = [int]$response.StatusCode; Body = $response.Content }
  } catch [Microsoft.PowerShell.Commands.HttpResponseException] {
    return [pscustomobject]@{
      Status = [int]$_.Exception.Response.StatusCode
      Body = $_.ErrorDetails.Message
    }
  }
}

function Assert-Equal {
  param($Actual, $Expected, [string]$Label)
  if ($Actual -ne $Expected) {
    throw "$Label => esperado '$Expected', recibido '$Actual'"
  }
  Write-Output "  OK  $Label ($Actual)"
}

try {
  Write-Output '== Health =='
  $health = Wait-Api
  Assert-Equal $health.status 'ok' 'health.status'

  Write-Output '== Login admin =='
  $login = Invoke-Api -Method Post -Path '/auth/login' -Body @{
    email = 'admin@asocia.local'; password = 'Admin1234'
  }
  Assert-Equal $login.Status 200 'login.status'
  $session = $login.Body | ConvertFrom-Json
  if (-not $session.accessToken) { throw 'login no devolvió accessToken' }
  Assert-Equal $session.user.email 'admin@asocia.local' 'login.user.email'
  Assert-Equal ($session.user.roles -contains 'admin') $true 'login.user.roles incluye admin'

  Write-Output '== Login inválido =='
  $bad = Invoke-Api -Method Post -Path '/auth/login' -Body @{
    email = 'admin@asocia.local'; password = 'ClaveIncorrecta1'
  }
  Assert-Equal $bad.Status 401 'login.invalido.status'

  Write-Output '== GET /auth/me =='
  $me = Invoke-Api -Method Get -Path '/auth/me' -Token $session.accessToken
  Assert-Equal $me.Status 200 'me.status'
  $meBody = $me.Body | ConvertFrom-Json
  Assert-Equal $meBody.user.email 'admin@asocia.local' 'me.user.email'

  Write-Output '== Forgot password =='
  $forgot = Invoke-Api -Method Post -Path '/auth/forgot-password' -Body @{
    email = 'admin@asocia.local'
  }
  Assert-Equal $forgot.Status 204 'forgot.status'

  Write-Output '== Registro =='
  $newEmail = "smoke-$([DateTimeOffset]::UtcNow.ToUnixTimeSeconds())@asocia.demo.ec"
  $register = Invoke-Api -Method Post -Path '/auth/register' -Body @{
    name = 'Socio Smoke Test'; email = $newEmail; password = 'Asocia2026'
  }
  Assert-Equal $register.Status 201 'register.status'
  $newSession = $register.Body | ConvertFrom-Json
  if (-not $newSession.accessToken) { throw 'register no devolvió accessToken' }
  Assert-Equal $newSession.user.email $newEmail 'register.user.email'

  Write-Output '== Registro duplicado =='
  $duplicate = Invoke-Api -Method Post -Path '/auth/register' -Body @{
    name = 'Socio Smoke Test'; email = $newEmail; password = 'Asocia2026'
  }
  Assert-Equal $duplicate.Status 409 'register.duplicado.status'

  Write-Output '== Logout revoca la sesión =='
  $logout = Invoke-Api -Method Post -Path '/auth/logout' -Token $newSession.accessToken
  Assert-Equal $logout.Status 204 'logout.status'
  $afterLogout = Invoke-Api -Method Get -Path '/auth/me' -Token $newSession.accessToken
  Assert-Equal $afterLogout.Status 401 'me.tras.logout.status'

  Write-Output ''
  Write-Output 'SMOKE TEST OK'
} finally {
  if ($server -and -not $server.HasExited) {
    Stop-Process -Id $server.Id -Force -ErrorAction SilentlyContinue
  }
}
