$ErrorActionPreference = 'Stop'
if (Get-Command py -ErrorAction SilentlyContinue) {
    & py -3 "$PSScriptRoot/convert.py" @args
} else {
    & python "$PSScriptRoot/convert.py" @args
}
exit $LASTEXITCODE
