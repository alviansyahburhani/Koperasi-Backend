$outputFile = "KOPMERAHPUTIH_FULL_CODE.txt"
$excludeList = @("node_modules", ".git", ".next", "dist", "build", "package-lock.json", "yarn.lock", "bin", "obj")
$excludeExtensions = @(".pdf", ".png", ".jpg", ".jpeg", ".gif", ".ico", ".zip", ".exe", ".txt")

if (Test-Path $outputFile) { Remove-Item $outputFile }

Get-ChildItem -Recurse -File | Where-Object { 
    $file = $_
    $filePath = $file.FullName
    $extension = $file.Extension.ToLower()
    
    $exclude = $false
    foreach ($item in $excludeList) { 
        if ($filePath -like "*\$item\*") { $exclude = $true; break } 
    }
    
    if ($excludeExtensions -contains $extension) { $exclude = $true }
    if ($file.Name -eq $outputFile) { $exclude = $true }

    $exclude -eq $false
} | ForEach-Object {
    $relativePath = $_.FullName.Replace((Get-Location).Path, '')
    "FILE: $relativePath" | Out-File -FilePath $outputFile -Append
    "--------------------------------------------------" | Out-File -FilePath $outputFile -Append
    
    try {
        Get-Content -LiteralPath $_.FullName -ErrorAction Stop | Out-File -FilePath $outputFile -Append
    } catch {
        "// Error membaca file ini: $($_.Exception.Message)" | Out-File -FilePath $outputFile -Append
    }
    
    "`n`n" | Out-File -FilePath $outputFile -Append
}

Write-Host "Selesai! File bersih berhasil dibuat: $outputFile" -ForegroundColor Green