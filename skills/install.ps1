# TaiiNet Agent Skills Installer (Windows PowerShell)
# Usage:
#   irm https://raw.githubusercontent.com/Taiiwo/TaiiNet/master/skills/install.ps1 | iex
param(
  [ValidateSet("all", "claude", "cursor", "antigravity", "codex", "local")]
  [string]$Target = "all"
)

$ErrorActionPreference = "Stop"
$baseUrl = "https://raw.githubusercontent.com/Taiiwo/TaiiNet/master/skills"
$skills = @(
  "taiinet-build-app",
  "taiinet-replace-persistence",
  "taiinet-p2p-asset-distribution",
  "taiinet-security-and-validation",
  "taiinet-deploy-and-seeders"
)

function Install-SkillsTo([string]$destRoot) {
  Write-Host "[taiinet-skills] Installing 5 skills into $destRoot"
  foreach ($skill in $skills) {
    $dir = Join-Path $destRoot $skill
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    Invoke-WebRequest -Uri "$baseUrl/$skill/SKILL.md" -OutFile (Join-Path $dir "SKILL.md") -UseBasicParsing
  }
}

$homeDir = $HOME
switch ($Target) {
  "claude"      { Install-SkillsTo (Join-Path $homeDir ".claude\skills") }
  "cursor"      { Install-SkillsTo (Join-Path $homeDir ".cursor\skills") }
  "antigravity" { Install-SkillsTo (Join-Path $homeDir ".gemini\config\skills") }
  "codex"       { Install-SkillsTo (Join-Path $homeDir ".codex\skills") }
  "local"       { Install-SkillsTo (Join-Path (Get-Location) ".agents\skills") }
  "all" {
    Install-SkillsTo (Join-Path $homeDir ".agents\skills")
    Install-SkillsTo (Join-Path $homeDir ".claude\skills")
    Install-SkillsTo (Join-Path $homeDir ".cursor\skills")
    Install-SkillsTo (Join-Path $homeDir ".gemini\config\skills")
  }
}

Write-Host "[taiinet-skills] Done! Reload your coding agent to activate TaiiNet skills."
