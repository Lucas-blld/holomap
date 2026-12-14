# Ouvre un lien public vers HOLOMAP (Cloudflare Tunnel, gratuit, sans compte).
# Prérequis : HOLOMAP lancé en production (npm run prod) sur le port 8787.
# Le lien reste valable tant que cette fenêtre est ouverte ; il change à chaque relance.
$exe = Join-Path $PSScriptRoot "..\tools\cloudflared\cloudflared.exe"
if (-not (Test-Path $exe)) {
  Write-Host "cloudflared introuvable : téléchargez-le depuis https://github.com/cloudflare/cloudflared/releases dans tools\cloudflared\"
  exit 1
}
try { Invoke-WebRequest -Uri "http://127.0.0.1:8787/api/health" -UseBasicParsing -TimeoutSec 5 | Out-Null }
catch { Write-Host "HOLOMAP ne répond pas sur le port 8787 : lancez d'abord  npm run prod"; exit 1 }
Write-Host "Ouverture du tunnel... le lien https://....trycloudflare.com s'affiche ci-dessous. Ctrl+C pour arrêter le partage."
# Le flux en direct (SSE) ne traverse pas ce tunnel : la page le détecte et relève les nouveautés toutes les 30 s.
& $exe tunnel --no-autoupdate --url http://127.0.0.1:8787
