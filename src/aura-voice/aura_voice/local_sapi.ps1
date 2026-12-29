param(
    [Parameter(Mandatory = $true)][string]$RequestFile
)

$ErrorActionPreference = 'Stop'

function Write-Result($value) {
    $value | ConvertTo-Json -Compress -Depth 4 | Write-Output
}

try {
    $raw = Get-Content -LiteralPath $RequestFile -Raw -Encoding UTF8
    $req = $raw | ConvertFrom-Json
    $mode = [string]$req.mode
    Add-Type -AssemblyName System.Speech

    if ($mode -eq 'synthesize') {
        $synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
        try {
            $installed = @($synth.GetInstalledVoices() | Where-Object { $_.Enabled })
            $pick = $null
            foreach ($name in @($req.voiceCandidates)) {
                $match = $installed | Where-Object { $_.VoiceInfo.Name -ieq [string]$name } | Select-Object -First 1
                if ($match) { $pick = $match; break }
            }
            if (-not $pick -and $req.gender) {
                $pick = $installed | Where-Object { [string]$_.VoiceInfo.Gender -ieq [string]$req.gender } | Select-Object -First 1
            }
            if (-not $pick) { $pick = $installed | Select-Object -First 1 }
            if (-not $pick) { throw 'No enabled SAPI voice is installed on this PC.' }

            $synth.SelectVoice($pick.VoiceInfo.Name)
            $rate = [int]$req.rate
            if ($rate -lt -10) { $rate = -10 }
            if ($rate -gt 10) { $rate = 10 }
            $synth.Rate = $rate

            $format = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(
                24000,
                [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen,
                [System.Speech.AudioFormat.AudioChannel]::Mono
            )
            $outPath = [string]$req.out
            $synth.SetOutputToWaveFile($outPath, $format)

            $text = [string]$req.text
            $pitch = [string]$req.pitch
            if (-not $pitch) { $pitch = '0%' }
            $ratePercent = [string]$req.ratePercent
            if (-not $ratePercent) { $ratePercent = '0%' }
            $lang = [string]$req.lang
            if (-not $lang) { $lang = 'en-US' }

            $escaped = [System.Security.SecurityElement]::Escape($text)
            $ssml = '<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="' +
                $lang + '"><prosody rate="' + $ratePercent + '%" pitch="' + $pitch + '">' +
                $escaped + '</prosody></speak>'
            try {
                $synth.SpeakSsml($ssml)
            } catch {
                $synth.Speak($text)
            }
            Write-Result @{
                ok = $true
                voice = $pick.VoiceInfo.Name
                gender = [string]$pick.VoiceInfo.Gender
                lang = $pick.VoiceInfo.Culture.Name
            }
        } finally {
            $synth.Dispose()
        }
        exit 0
    }

    if ($mode -eq 'recognize') {
        $engine = $null
        $used = 'default'
        foreach ($lang in @($req.languages)) {
            try {
                $culture = [System.Globalization.CultureInfo]::new([string]$lang)
                $engine = New-Object System.Speech.Recognition.SpeechRecognitionEngine($culture)
                $used = [string]$lang
                break
            } catch {
                $engine = $null
            }
        }
        if (-not $engine) {
            $engine = New-Object System.Speech.Recognition.SpeechRecognitionEngine
            $used = 'default'
        }
        $texts = New-Object System.Collections.Generic.List[string]
        try {
            $engine.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar))
            $engine.SetInputToWaveFile([string]$req.wav)
            for ($i = 0; $i -lt 40; $i++) {
                try {
                    $result = $engine.Recognize()
                } catch {
                    break
                }
                if ($null -eq $result) { break }
                if ($result.Text -and $result.Text.Trim()) {
                    $texts.Add($result.Text.Trim())
                }
            }
        } finally {
            $engine.Dispose()
        }
        Write-Result @{ ok = $true; text = ($texts -join ' '); lang = $used }
        exit 0
    }

    if ($mode -eq 'voices') {
        $synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
        try {
            $voices = @($synth.GetInstalledVoices() | Where-Object { $_.Enabled } | ForEach-Object {
                @{
                    name = $_.VoiceInfo.Name
                    gender = [string]$_.VoiceInfo.Gender
                    lang = $_.VoiceInfo.Culture.Name
                }
            })
            Write-Result @{ ok = $true; voices = $voices }
        } finally {
            $synth.Dispose()
        }
        exit 0
    }

    throw "Unknown mode: $mode"
} catch {
    Write-Result @{ ok = $false; error = $_.Exception.Message }
    exit 0
}
