# Copie les clés de .env dans les secrets GitHub du dépôt, sans jamais les afficher.
# À lancer vous-même, dans le dossier du projet, après « gh auth login » :
#   powershell -ExecutionPolicy Bypass -File scripts/github-secrets.ps1
$names = "GEMINI_API_KEY", "GROQ_API_KEY", "ANTHROPIC_API_KEY", "NEWSAPI_KEY", "YOUTUBE_API_KEY", "NOMINATIM_USER_AGENT"
$gh = (Get-Command gh -ErrorAction SilentlyContinue).Source
if (-not $gh) { $gh = "C:\Program Files\GitHub CLI\gh.exe" }  # terminal ouvert avant l'installation de GitHub CLI
$envFile = Join-Path $PSScriptRoot "..\.env"
if (-not (Test-Path $envFile)) { Write-Host ".env introuvable"; exit 1 }

$values = @{}
foreach ($line in Get-Content $envFile -Encoding UTF8) {
  if ($line -match '^\s*([A-Z0-9_]+)\s*=\s*(.*)$') { $values[$Matches[1]] = $Matches[2].Trim().Trim('"') }
}
foreach ($n in $names) {
  $v = $values[$n]
  if ([string]::IsNullOrWhiteSpace($v)) { Write-Host "$n : vide dans .env, ignorée"; continue }
  # La valeur passe par l'entrée standard : elle n'apparaît ni à l'écran ni dans l'historique.
  $v | & $gh secret set $n --repo Lucas-blld/holomap
  if ($LASTEXITCODE -eq 0) { Write-Host "$n : enregistrée ($($v.Length) caractères)" } else { Write-Host "$n : ÉCHEC" }
}
