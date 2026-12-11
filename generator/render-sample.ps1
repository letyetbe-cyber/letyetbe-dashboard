param(
  [Parameter(Mandatory = $true)][string]$OutputDir,
  [Parameter(Mandatory = $true)][string]$LogoFile,
  [Parameter(Mandatory = $true)][string]$Website,
  [ValidateSet('All', 'Video', 'Image', 'Story')][string]$Mode = 'All',
  [string]$CopyFile
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

function Color([string]$hex) {
  [System.Drawing.ColorTranslator]::FromHtml($hex)
}

function Fill($graphics, [string]$hex, [int]$x, [int]$y, [int]$width, [int]$height) {
  $brush = [System.Drawing.SolidBrush]::new((Color $hex))
  try { $graphics.FillRectangle($brush, $x, $y, $width, $height) }
  finally { $brush.Dispose() }
}

function Text($graphics, [string]$value, [string]$family, [int]$size, [string]$hex, [int]$x, [int]$y, [switch]$Bold) {
  $style = if ($Bold) { [System.Drawing.FontStyle]::Bold } else { [System.Drawing.FontStyle]::Regular }
  $font = [System.Drawing.Font]::new($family, $size, $style, [System.Drawing.GraphicsUnit]::Pixel)
  $brush = [System.Drawing.SolidBrush]::new((Color $hex))
  try { $graphics.DrawString($value, $font, $brush, [single]$x, [single]$y, [System.Drawing.StringFormat]::GenericTypographic) }
  finally { $font.Dispose(); $brush.Dispose() }
}

function FitText($graphics, [string]$value, [string]$family, [int]$size, [string]$hex, [int]$x, [int]$y, [switch]$Bold) {
  $style = if ($Bold) { [System.Drawing.FontStyle]::Bold } else { [System.Drawing.FontStyle]::Regular }
  $font = [System.Drawing.Font]::new($family, $size, $style, [System.Drawing.GraphicsUnit]::Pixel)
  try { $width = $graphics.MeasureString($value, $font).Width }
  finally { $font.Dispose() }
  $fitSize = [int][Math]::Floor($size * [Math]::Min(1.0, 900.0 / [Math]::Max(1.0, [double]$width)))
  Text $graphics $value $family $fitSize $hex $x $y -Bold:$Bold
}

function Circle($graphics, [string]$hex, [int]$x, [int]$y, [int]$size, [int]$stroke = 0) {
  if ($stroke -gt 0) {
    $pen = [System.Drawing.Pen]::new((Color $hex), $stroke)
    try { $graphics.DrawEllipse($pen, $x, $y, $size, $size) }
    finally { $pen.Dispose() }
  } else {
    $brush = [System.Drawing.SolidBrush]::new((Color $hex))
    try { $graphics.FillEllipse($brush, $x, $y, $size, $size) }
    finally { $brush.Dispose() }
  }
}

function Gradient($graphics, [int]$height, [string]$first, [string]$last) {
  $area = [System.Drawing.Rectangle]::new(0, 0, 1080, $height)
  $brush = [System.Drawing.Drawing2D.LinearGradientBrush]::new($area, (Color $first), (Color $last), 55.0)
  try { $graphics.FillRectangle($brush, $area) }
  finally { $brush.Dispose() }
}

# The logo with the brand name beside it. Without a name (Custom, left empty) only the logo is drawn.
function Signature($graphics, $logo, [int]$y, [string]$hex) {
  $graphics.DrawImage($logo, 89, $y, 66, 66)
  if ($brand) { Text $graphics $brand $smallFamily 41 $hex 173 ($y + 6) -Bold }
}

function Render([string]$name, [int]$height, [scriptblock]$paint) {
  $bitmap = [System.Drawing.Bitmap]::new(1080, $height)
  $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
  $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $graphics.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
  try {
    & $paint $graphics
    $destination = Join-Path $OutputDir $name
    if ($name.EndsWith('.jpg')) {
      $encoder = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object MimeType -eq 'image/jpeg'
      $quality = [System.Drawing.Imaging.EncoderParameters]::new(1)
      $quality.Param[0] = [System.Drawing.Imaging.EncoderParameter]::new([System.Drawing.Imaging.Encoder]::Quality, [long]93)
      try { $bitmap.Save($destination, $encoder, $quality) }
      finally { $quality.Dispose() }
    } else {
      $bitmap.Save($destination, [System.Drawing.Imaging.ImageFormat]::Png)
    }
  } finally {
    $graphics.Dispose()
    $bitmap.Dispose()
  }
}

# The original look. A Custom style (in the copy file) changes these.
$bigFamily = 'Georgia'
$bigBold = $false
$smallFamily = 'Segoe UI'
$brand = 'letyetbe'
$decorations = $true

$logo = [System.Drawing.Image]::FromFile($LogoFile)
try {
  if ($CopyFile) {
    $copy = Get-Content -LiteralPath $CopyFile -Raw -Encoding UTF8 | ConvertFrom-Json
    # Without a style (Auto) the colours take turns as always. A style (Custom, from generator/system-design.mjs)
    # brings one theme's colours, the fonts, the brand name and whether to draw the circles.
    $style = $copy.style
    if ($style) {
      $colors = @{ First = $style.first; Last = $style.last; Text = $style.text; Accent = $style.accent; Line = $style.line }
      $bigFamily = [string]$style.font
      $bigBold = [bool]$style.bold
      $smallFamily = [string]$style.smallFont
      $brand = [string]$style.brand
      $decorations = [bool]$style.decorations
    } else {
      $palette = @(
        @{ First = '#513487'; Last = '#21143C'; Text = '#FFF7F8'; Accent = '#F7BED3'; Line = '#9F76C5' },
        @{ First = '#FCEDEB'; Last = '#EBDDFB'; Text = '#361D52'; Accent = '#714088'; Line = '#C99ADD' },
        @{ First = '#3C3579'; Last = '#191C42'; Text = '#FFF7F8'; Accent = '#C9BEFF'; Line = '#827CD0' },
        @{ First = '#F6E9F7'; Last = '#FBE0D9'; Text = '#4C234B'; Accent = '#874C78'; Line = '#C981A6' }
      )
      $colors = $palette[([Math]::Abs([int]$copy.variant) % $palette.Length)]
    }
    if ($Mode -eq 'Image') {
      Render 'included.jpg' 1350 {
        param($g)
        Gradient $g 1350 $colors.First $colors.Last
        if ($decorations) {
          Circle $g $colors.Line 570 -86 605 3
          Circle $g $colors.Line 621 -31 499 2
          Circle $g $colors.Accent 918 339 20
        }
        Signature $g $logo 100 $colors.Text
        FitText $g $copy.lines[0] $bigFamily 91 $colors.Text 86 448 -Bold:$bigBold
        FitText $g $copy.lines[1] $bigFamily 91 $colors.Accent 86 561 -Bold:$bigBold
        Fill $g $colors.Line 89 1042 900 2
        if ($copy.hook) { FitText $g $copy.hook $smallFamily 41 $colors.Text 88 1101 }
      }
    } elseif ($Mode -eq 'Story') {
      # A Story in the big text design (Custom): the Reel's main screen, with the hook below.
      Render 'story.jpg' 1920 {
        param($g)
        Gradient $g 1920 $colors.First $colors.Last
        if ($decorations) {
          Circle $g $colors.Line 512 243 740 3
          Circle $g $colors.Accent 842 974 20
        }
        Signature $g $logo 204 $colors.Text
        FitText $g $copy.lines[0] $bigFamily 91 $colors.Text 86 716 -Bold:$bigBold
        FitText $g $copy.lines[1] $bigFamily 91 $colors.Accent 86 829 -Bold:$bigBold
        Fill $g $colors.Line 91 1028 166 4
        if ($copy.hook) { FitText $g $copy.hook $smallFamily 44 $colors.Text 88 1100 }
      }
    } else {
      Render 'scene-1.png' 1920 {
        param($g)
        Gradient $g 1920 $colors.First $colors.Last
        if ($decorations) {
          Circle $g $colors.Line 386 133 854 3
          Circle $g $colors.Accent 842 923 24
        }
        Signature $g $logo 204 $colors.Text
        $opening = @(if ($copy.opening) { $copy.opening } else { $copy.lines })
        for ($index = 0; $index -lt $opening.Count; $index++) {
          FitText $g $opening[$index] $bigFamily 90 $colors.Text 89 (726 + $index * 111) -Bold:$bigBold
        }
      }
      # One screen for each extra line, shown between the opening line and the two main lines.
      $moreIndex = 0
      foreach ($item in @($copy.more)) {
        if ($null -eq $item) { continue }
        $moreIndex++
        $moreLines = @($item)
        Render "more-$moreIndex.png" 1920 {
          param($g)
          Gradient $g 1920 $colors.First $colors.Last
          if ($decorations) {
            Circle $g $colors.Line (330 + 45 * ($moreIndex % 3)) (150 + 30 * ($moreIndex % 2)) 830 3
            Circle $g $colors.Accent 842 (900 + 40 * ($moreIndex % 2)) 22
          }
          Signature $g $logo 204 $colors.Text
          for ($index = 0; $index -lt $moreLines.Count; $index++) {
            FitText $g ([string]$moreLines[$index]) $bigFamily 90 $colors.Text 89 (726 + $index * 111) -Bold:$bigBold
          }
        }
      }
      Render 'scene-2.png' 1920 {
        param($g)
        Gradient $g 1920 $colors.First $colors.Last
        if ($decorations) {
          Circle $g $colors.Line 512 243 740 3
          Circle $g $colors.Accent 842 974 20
        }
        Signature $g $logo 204 $colors.Text
        FitText $g $copy.lines[0] $bigFamily 91 $colors.Text 86 716 -Bold:$bigBold
        FitText $g $copy.lines[1] $bigFamily 91 $colors.Accent 86 829 -Bold:$bigBold
        Fill $g $colors.Line 91 1028 166 4
      }
      Render 'scene-3.png' 1920 {
        param($g)
        Gradient $g 1920 $colors.First $colors.Last
        if ($decorations) { Circle $g $colors.Line 445 231 822 3 }
        Signature $g $logo 204 $colors.Text
        if ($brand) { FitText $g $brand $bigFamily 115 $colors.Text 87 790 -Bold:$bigBold }
        $labelSize = [Math]::Min(55, [Math]::Floor(1300 / [Math]::Max(1, $Website.Length)))
        Text $g $Website $smallFamily ([int]$labelSize) $colors.Text 92 1045 -Bold
      }
    }
    return
  }

  if ($Mode -eq 'All') {
    Render 'included.jpg' 1350 {
      param($g)
      Gradient $g 1350 '#513487' '#21143C'
      Circle $g '#7656AC' 588 -88 583 3
      Circle $g '#9776C6' 643 -32 471 3
      Circle $g '#F1A1BD' 918 358 21
      Signature $g $logo 100 '#FFF7F8'
      Text $g 'You make people' 'Georgia' 100 '#FFF7F8' 88 418
      Text $g 'feel included.' 'Georgia' 100 '#FFF7F8' 88 537
      Text $g 'That matters.' 'Georgia' 100 '#F7BED3' 88 695
      Fill $g '#AC84D5' 90 1068 900 2
      Text $g 'Tell someone today.' 'Segoe UI' 47 '#F4DEF8' 88 1125
    }

    Render 'quiet.jpg' 1350 {
      param($g)
      Gradient $g 1350 '#FFF1E8' '#EBDDFB'
      Circle $g '#DABDEA' 683 -73 558 3
      Circle $g '#CDA9E6' 743 -8 443 3
      Circle $g '#AD609B' 908 286 23
      Signature $g $logo 100 '#351E52'
      Fill $g '#59327D' 91 360 50 7
      Text $g 'Appreciation' 'Georgia' 105 '#361D52' 86 411
      Text $g 'can be quiet.' 'Georgia' 105 '#361D52' 86 539
      Text $g 'A small compliment is enough.' 'Segoe UI' 49 '#59357A' 88 765
      Fill $g '#C89CDA' 90 1068 900 2
      Text $g 'For the words that are hard to say.' 'Segoe UI' 41 '#542E71' 88 1125
    }
  }

  Render 'scene-1.png' 1920 {
    param($g)
    Gradient $g 1920 '#513582' '#1E1435'
    Circle $g '#815EAD' 303 201 908 4
    Circle $g '#AB85C9' 414 313 692 3
    Circle $g '#F7B3C8' 761 977 27
    Signature $g $logo 203 '#FFF7F8'
    Text $g 'Some things' 'Georgia' 120 '#FFF7F8' 88 668
    Text $g 'deserve to' 'Georgia' 120 '#FFF7F8' 88 807
    Text $g 'be said.' 'Georgia' 120 '#F9BED6' 88 946
  }

  Render 'scene-2.png' 1920 {
    param($g)
    Gradient $g 1920 '#FCEDEB' '#E7D2FB'
    Circle $g '#D4A9E7' 522 146 771 3
    Circle $g '#BB8DDA' 626 254 559 3
    Circle $g '#B05E93' 843 795 22
    Signature $g $logo 203 '#3B2157'
    Text $g 'I appreciate' 'Georgia' 111 '#391F55' 88 638
    Text $g 'you more' 'Georgia' 111 '#391F55' 88 767
    Text $g 'than I say.' 'Georgia' 111 '#714088' 88 896
    Fill $g '#B181D0' 94 1085 177 4
  }

  Render 'scene-3.png' 1920 {
    param($g)
    Gradient $g 1920 '#6C4297' '#25163E'
    Circle $g '#9C73C1' 380 247 871 4
    Circle $g '#B28AD1' 487 351 661 3
    Circle $g '#FAC4D6' 860 919 27
    Signature $g $logo 203 '#FFF7F8'
    Text $g 'Make' 'Georgia' 130 '#FFF7F8' 88 636
    Text $g "someone's day." 'Georgia' 112 '#F4BCD1' 88 789
    $labelSize = [Math]::Min(55, [Math]::Floor(1300 / [Math]::Max(1, $Website.Length)))
    Text $g $Website 'Segoe UI' ([int]$labelSize) '#F7E1FC' 95 1035 -Bold
  }
} finally {
  $logo.Dispose()
}
