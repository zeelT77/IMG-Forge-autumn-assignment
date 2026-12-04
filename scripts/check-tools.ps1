# Run in PowerShell from the repo root:  powershell -ExecutionPolicy Bypass -File scripts\check-tools.ps1
# Lists which IMG Forge tools are installed on this Windows machine.

$tools = @(
  @{ Name = "git";    Cmd = "git --version";            Need = "required" },
  @{ Name = "docker"; Cmd = "docker --version";         Need = "required (Docker Desktop)" },
  @{ Name = "compose";Cmd = "docker compose version";   Need = "required (Docker Desktop)" },
  @{ Name = "node";   Cmd = "node --version";           Need = "required for Claude Code + local gateway dev" },
  @{ Name = "claude"; Cmd = "claude --version";         Need = "required for the MCP demo" },
  @{ Name = "go";     Cmd = "go version";               Need = "optional (only for local Tracker dev)" },
  @{ Name = "cargo";  Cmd = "cargo --version";          Need = "optional (only for local Identity dev)" },
  @{ Name = "python"; Cmd = "python --version";         Need = "optional (only for local AI dev)" }
)

foreach ($t in $tools) {
  $out = try { Invoke-Expression $t.Cmd 2>$null | Select-Object -First 1 } catch { $null }
  if ($out) { Write-Host ("[ok]      {0,-8} {1}" -f $t.Name, $out) -ForegroundColor Green }
  else      { Write-Host ("[missing] {0,-8} {1}" -f $t.Name, $t.Need) -ForegroundColor Yellow }
}
