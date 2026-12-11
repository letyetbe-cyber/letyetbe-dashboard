param(
  [Parameter(Mandatory = $true)][string]$InputFile,
  [Parameter(Mandatory = $true)][string]$OutputFile,
  [ValidateSet('black', 'purple', 'blue')][string]$Theme,
  [ValidateSet('transparent', 'feed', 'story')][string]$Delivery = 'transparent'
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

function Color([string]$hex) { [System.Drawing.ColorTranslator]::FromHtml($hex) }

$data = Get-Content -LiteralPath $InputFile -Encoding UTF8 -Raw | ConvertFrom-Json
$quote = $data.quote
# Without a style (Auto) the card is drawn exactly as always. A style (Custom, from generator/system-design.mjs)
# brings its own colours, fonts, text box and brand texts; an empty text is left out.
$style = $data.style
$custom = $null -ne $style
$palette = if ($custom) {
  @{ Top = $style.top; Mid = $style.mid; Bottom = $style.bottom; Accent = $style.accent; Heart = $style.heart }
} else {
  @{
    black = @{ Top = '#352360'; Mid = '#251843'; Bottom = '#100D18'; Accent = '#D9CFEF'; Heart = '#AC72DC' }
    purple = @{ Top = '#A175F4'; Mid = '#693BC3'; Bottom = '#321966'; Accent = '#DFD3F7'; Heart = '#BC7CF6' }
    blue = @{ Top = '#6584EE'; Mid = '#4354B7'; Bottom = '#25235F'; Accent = '#CFDAFA'; Heart = '#B7B2FF' }
  }[$Theme]
}
$quoteFamily = if ($custom) { [string]$style.font } else { 'Segoe UI' }
$quoteStyle = if (-not $custom -or $style.bold) { [System.Drawing.FontStyle]::Bold } else { [System.Drawing.FontStyle]::Regular }
$smallFamily = if ($custom) { [string]$style.smallFont } else { 'Segoe UI' }
$ink = if ($custom) { Color $style.ink } else { [System.Drawing.Color]::White }
$decorations = -not $custom -or $style.decorations
$boxAlpha = if ($custom) { [int]$style.boxAlpha } else { 255 }
$boxColor = if ($custom) { Color $style.boxColor } else { [System.Drawing.Color]::White }
$boxText = if ($custom) { [string]$style.boxText } else { '#211A2A' }
$quoteMarks = -not $custom -or $style.quotes

# Custom only: the width of one line of text, and drawing it centred on a point without wrapping.
function TextWidth($g, [string]$value, [string]$family, [single]$size) {
  $font = [System.Drawing.Font]::new($family, $size, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
  try { return $g.MeasureString($value, $font, [System.Drawing.PointF]::new(0, 0), [System.Drawing.StringFormat]::GenericTypographic).Width }
  finally { $font.Dispose() }
}
function DrawCentered($g, [string]$value, [string]$family, [single]$size, $color, [single]$x, [single]$y) {
  $font = [System.Drawing.Font]::new($family, $size, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
  $brush = [System.Drawing.SolidBrush]::new($color)
  $format = [System.Drawing.StringFormat]::new()
  $format.Alignment = [System.Drawing.StringAlignment]::Center
  $format.LineAlignment = [System.Drawing.StringAlignment]::Center
  $format.FormatFlags = [System.Drawing.StringFormatFlags]::NoWrap
  try { $g.DrawString($value, $font, $brush, [System.Drawing.RectangleF]::new($x - 1000, $y - 200, 2000, 400), $format) }
  finally { $font.Dispose(); $brush.Dispose(); $format.Dispose() }
}
# The biggest size up to $size (not below $smallest) at which the text is at most $room wide.
function FitSize($g, [string]$value, [string]$family, [single]$size, [single]$room, [single]$smallest) {
  $width = TextWidth $g $value $family $size
  if ($width -le $room) { return $size }
  return [single][Math]::Max($smallest, [Math]::Floor($size * $room / $width))
}

function RoundedPath([System.Drawing.RectangleF]$area, [single]$radius) {
  $path = [System.Drawing.Drawing2D.GraphicsPath]::new()
  $d = $radius * 2
  $path.AddArc($area.X, $area.Y, $d, $d, 180, 90)
  $path.AddArc($area.Right - $d, $area.Y, $d, $d, 270, 90)
  $path.AddArc($area.Right - $d, $area.Bottom - $d, $d, $d, 0, 90)
  $path.AddArc($area.X, $area.Bottom - $d, $d, $d, 90, 90)
  $path.CloseFigure()
  return $path
}

function FillRounded($g, $color, $area, $radius) {
  $path = RoundedPath $area $radius
  $brush = [System.Drawing.SolidBrush]::new($color)
  try { $g.FillPath($brush, $path) }
  finally { $path.Dispose(); $brush.Dispose() }
}

function CenterText($g, [string]$value, [int]$size, $color, $area) {
  $font = [System.Drawing.Font]::new('Segoe UI', $size, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
  $brush = [System.Drawing.SolidBrush]::new($color)
  $format = [System.Drawing.StringFormat]::new()
  $format.Alignment = [System.Drawing.StringAlignment]::Center
  $format.LineAlignment = [System.Drawing.StringAlignment]::Center
  try { $g.DrawString($value, $font, $brush, $area, $format) }
  finally { $font.Dispose(); $brush.Dispose(); $format.Dispose() }
}

function DrawHeart($g, [single]$x, [single]$y, [single]$size, $color) {
  $heart = [System.Drawing.Drawing2D.GraphicsPath]::new()
  $heart.StartFigure()
  $heart.AddBezier(($x + $size * 0.5), ($y + $size * 0.24), ($x + $size * 0.19), ($y - $size * 0.13), $x, ($y + $size * 0.14), $x, ($y + $size * 0.39))
  $heart.AddBezier($x, ($y + $size * 0.39), $x, ($y + $size * 0.66), ($x + $size * 0.35), ($y + $size * 0.86), ($x + $size * 0.5), ($y + $size))
  $heart.AddBezier(($x + $size * 0.5), ($y + $size), ($x + $size * 0.65), ($y + $size * 0.86), ($x + $size), ($y + $size * 0.66), ($x + $size), ($y + $size * 0.39))
  $heart.AddBezier(($x + $size), ($y + $size * 0.39), ($x + $size), ($y + $size * 0.14), ($x + $size * 0.81), ($y - $size * 0.13), ($x + $size * 0.5), ($y + $size * 0.24))
  $heart.CloseFigure()
  $brush = [System.Drawing.SolidBrush]::new($color)
  try { $g.FillPath($brush, $heart) }
  finally { $heart.Dispose(); $brush.Dispose() }
}

# Stories (and the transparent share image) are a rounded 9:16 card. Feed posts get their own full-bleed 4:5 layout,
# so they fill the whole post instead of showing a shrunken Story card with bands at the sides.
$isFeed = $Delivery -eq 'feed'
$L = if ($isFeed) {
  @{ Height = 1350; Flares = @(@(-158, -91, 545, 510), @(874, 300, 369, 368), @(-120, 820, 285, 280), @(674, 1000, 635, 600))
     HeartX = 905; HeartTop = 38; HeartLow = 1010; Pill = 120; QuoteCenter = 640; QuoteMax = 440; BoxMin = 440; Brand = 1028; Tagline = 1150 }
} else {
  @{ Height = 1920; Flares = @(@(-158, -91, 545, 510), @(874, 427, 369, 368), @(-120, 1190, 285, 280), @(674, 1471, 635, 600))
     HeartX = 835; HeartTop = 156; HeartLow = 1435; Pill = 267; QuoteCenter = 905; QuoteMax = 530; BoxMin = 520; Brand = 1408; Tagline = 1540 }
}
$bitmap = [System.Drawing.Bitmap]::new(1080, $L.Height, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
$g = [System.Drawing.Graphics]::FromImage($bitmap)
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
$g.Clear([System.Drawing.Color]::Transparent)
if ($isFeed) {
  $area = [System.Drawing.RectangleF]::new(0, 0, 1080, $L.Height)
  $outline = [System.Drawing.Drawing2D.GraphicsPath]::new()
  $outline.AddRectangle($area)
} else {
  $area = [System.Drawing.RectangleF]::new(20, 20, 1040, 1880)
  $outline = RoundedPath $area 114
}
$gradient = [System.Drawing.Drawing2D.LinearGradientBrush]::new($area, (Color $palette.Top), (Color $palette.Bottom), 90.0)
$blend = [System.Drawing.Drawing2D.ColorBlend]::new(3)
$blend.Colors = @((Color $palette.Top), (Color $palette.Mid), (Color $palette.Bottom))
$blend.Positions = [single[]]@(0, 0.50, 1)
$gradient.InterpolationColors = $blend
$flare = [System.Drawing.SolidBrush]::new([System.Drawing.Color]::FromArgb(23, 255, 255, 255))
$white = [System.Drawing.Color]::White

try {
  $g.FillPath($gradient, $outline)
  if ($decorations) {
    $clip = $g.Save()
    $g.SetClip($outline)
    foreach ($ellipse in $L.Flares) { $g.FillEllipse($flare, $ellipse[0], $ellipse[1], $ellipse[2], $ellipse[3]) }
    DrawHeart $g $L.HeartX $L.HeartTop 65 ([System.Drawing.Color]::FromArgb(52, 255, 255, 255))
    DrawHeart $g 900 $L.HeartLow 38 ([System.Drawing.Color]::FromArgb(65, 255, 255, 255))
    $g.Restore($clip)
  }

  if (-not $custom) {
    $pill = [System.Drawing.RectangleF]::new(235, $L.Pill, 610, 108)
    FillRounded $g ([System.Drawing.Color]::FromArgb(48, 255, 255, 255)) $pill 54
    FillRounded $g $white ([System.Drawing.RectangleF]::new(284, ($L.Pill + 34), 52, 39)) 7
    DrawHeart $g 297 ($L.Pill + 40) 26 (Color '#E04D78')
    CenterText $g 'A kind word for me' 42 $white ([System.Drawing.RectangleF]::new(347, ($L.Pill + 2), 459, 105))
  } elseif ($style.label) {
    # The label pill grows with its text and stays centred; the heart icon goes with the decorations.
    $icon = if ($decorations) { 63 } else { 0 }
    $labelSize = FitSize $g $style.label $smallFamily 42 (880 - $icon) 24
    $labelWidth = TextWidth $g $style.label $smallFamily $labelSize
    $pillWidth = 49 + $icon + $labelWidth + 49
    $left = [single](540 - $pillWidth / 2)
    FillRounded $g ([System.Drawing.Color]::FromArgb(48, $ink)) ([System.Drawing.RectangleF]::new($left, $L.Pill, $pillWidth, 108)) 54
    if ($decorations) {
      FillRounded $g $white ([System.Drawing.RectangleF]::new(($left + 49), ($L.Pill + 34), 52, 39)) 7
      DrawHeart $g ($left + 62) ($L.Pill + 40) 26 (Color '#E04D78')
    }
    DrawCentered $g $style.label $smallFamily $labelSize $ink ($left + 49 + $icon + $labelWidth / 2) ($L.Pill + 54.5)
  }

  $measure = [System.Drawing.StringFormat]::new()
  $measure.Alignment = [System.Drawing.StringAlignment]::Center
  $measure.LineAlignment = [System.Drawing.StringAlignment]::Center
  $quoteWidth = 720
  $quoteHeight = $L.QuoteMax
  $quoteFont = $null
  $length = 0
  for ($size = 56; $size -ge 26; $size -= 2) {
    if ($quoteFont) { $quoteFont.Dispose() }
    $quoteFont = [System.Drawing.Font]::new($quoteFamily, $size, $quoteStyle, [System.Drawing.GraphicsUnit]::Pixel)
    $length = $g.MeasureString($quote, $quoteFont, $quoteWidth, $measure).Height
    if ($length -le $quoteHeight) { break }
  }
  $boxHeight = [single][Math]::Max($L.BoxMin, $length + 254)
  $top = [single]($L.QuoteCenter - $boxHeight / 2)
  $panel = [System.Drawing.RectangleF]::new(104, $top, 872, $boxHeight)
  $shadow = [System.Drawing.RectangleF]::new(97, ($top + 21), 886, ($boxHeight + 9))
  if (-not $custom) {
    FillRounded $g ([System.Drawing.Color]::FromArgb(35, 9, 5, 20)) $shadow 80
    FillRounded $g $white $panel 75
  } elseif ($boxAlpha -gt 0) {
    # A see-through box casts a lighter shadow.
    FillRounded $g ([System.Drawing.Color]::FromArgb([int][Math]::Round(35 * $boxAlpha / 255), 9, 5, 20)) $shadow 80
    FillRounded $g ([System.Drawing.Color]::FromArgb($boxAlpha, $boxColor)) $panel 75
  }
  $accent = Color $palette.Accent
  if ($quoteMarks) {
    CenterText $g ([string][char]0x201C) 183 $accent ([System.Drawing.RectangleF]::new(129, ($top - 4), 140, 194))
    CenterText $g ([string][char]0x201D) 183 $accent ([System.Drawing.RectangleF]::new(817, ($panel.Bottom - 132), 140, 189))
  }
  $quoteInk = [System.Drawing.SolidBrush]::new((Color $boxText))
  try {
    $quoteArea = [System.Drawing.RectangleF]::new(180, ($top + 130), $quoteWidth, ($boxHeight - 242))
    $g.DrawString($quote, $quoteFont, $quoteInk, $quoteArea, $measure)
  } finally { $quoteInk.Dispose(); $quoteFont.Dispose(); $measure.Dispose() }

  if (-not $custom) {
    CenterText $g 'letyetbe' 100 $white ([System.Drawing.RectangleF]::new(80, $L.Brand, 920, 138))
    CenterText $g 'kind words, nearby' 43 $white ([System.Drawing.RectangleF]::new(209, $L.Tagline, 623, 79))
    DrawHeart $g 751 ($L.Tagline + 21) 46 (Color $palette.Heart)
  } else {
    if ($style.brand) {
      DrawCentered $g $style.brand $smallFamily (FitSize $g $style.brand $smallFamily 100 900 40) $ink 540 ($L.Brand + 69)
    }
    if ($style.tagline) {
      # The tagline and its heart are centred together.
      $heartRoom = if ($decorations) { 57 } else { 0 }
      $taglineSize = FitSize $g $style.tagline $smallFamily 43 (900 - $heartRoom) 24
      $taglineWidth = TextWidth $g $style.tagline $smallFamily $taglineSize
      $left = [single](540 - ($taglineWidth + $heartRoom) / 2)
      DrawCentered $g $style.tagline $smallFamily $taglineSize $ink ($left + $taglineWidth / 2) ($L.Tagline + 39.5)
      if ($decorations) { DrawHeart $g ($left + $taglineWidth + 11) ($L.Tagline + 21) 46 (Color $palette.Heart) }
    }
  }

  if ($Delivery -eq 'transparent') {
    $bitmap.Save($OutputFile, [System.Drawing.Imaging.ImageFormat]::Png)
  } else {
    $height = $L.Height
    $feed = [System.Drawing.Bitmap]::new(1080, $height, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
    $feedGraphics = [System.Drawing.Graphics]::FromImage($feed)
    $feedArea = [System.Drawing.Rectangle]::new(0, 0, 1080, $height)
    $backdrop = [System.Drawing.Drawing2D.LinearGradientBrush]::new($feedArea, (Color $palette.Mid), (Color $palette.Bottom), 57.0)
    $encoder = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object MimeType -eq 'image/jpeg'
    $quality = [System.Drawing.Imaging.EncoderParameters]::new(1)
    $quality.Param[0] = [System.Drawing.Imaging.EncoderParameter]::new([System.Drawing.Imaging.Encoder]::Quality, [long]95)
    try {
      $feedGraphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
      $feedGraphics.FillRectangle($backdrop, $feedArea)
      $feedGraphics.DrawImage($bitmap, 0, 0, 1080, $height)
      $feed.Save($OutputFile, $encoder, $quality)
    } finally {
      $quality.Dispose()
      $backdrop.Dispose()
      $feedGraphics.Dispose()
      $feed.Dispose()
    }
  }
} finally {
  $flare.Dispose()
  $gradient.Dispose()
  $outline.Dispose()
  $g.Dispose()
  $bitmap.Dispose()
}
