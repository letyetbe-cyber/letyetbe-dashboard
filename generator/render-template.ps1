# Writes text into the box of one of your templates (set on the dashboard's Templates page).
# The spec file lists the screens to draw; each becomes one picture in OutputDir:
#   { "width": 1080, "height": 1350, "background": "C:\\...\\template.jpg" or null,
#     "box": { "x": 0.1, "y": 0.3, "w": 0.8, "h": 0.4 },     fractions of the picture
#     "color": "#FFFFFF", "font": "Georgia", "bold": false, "align": "center", "maxSize": 120, "shadow": true,
#     "screens": [ { "name": "included.jpg", "lines": ["First line", "Second line"] } ] }
# The template is scaled to cover the whole picture and centred, the way the dashboard shows it. Without a
# background the screens are transparent PNGs, laid over a video template. The text gets the biggest size that
# fits the box (at most maxSize), keeps each line on its own row and wraps a long line between words.
param(
  [Parameter(Mandatory = $true)][string]$SpecFile,
  [Parameter(Mandatory = $true)][string]$OutputDir
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$spec = Get-Content -LiteralPath $SpecFile -Raw -Encoding UTF8 | ConvertFrom-Json
$width = [int]$spec.width
$height = [int]$spec.height
$box = [System.Drawing.RectangleF]::new(
  [single]($spec.box.x * $width), [single]($spec.box.y * $height), [single]($spec.box.w * $width), [single]($spec.box.h * $height))
$color = [System.Drawing.ColorTranslator]::FromHtml([string]$spec.color)
$style = if ($spec.bold) { [System.Drawing.FontStyle]::Bold } else { [System.Drawing.FontStyle]::Regular }
$alignment = switch ([string]$spec.align) {
  'left' { [System.Drawing.StringAlignment]::Near }
  'right' { [System.Drawing.StringAlignment]::Far }
  default { [System.Drawing.StringAlignment]::Center }
}

# Phone photos often store "turn me" in their EXIF data instead of being saved upright. Browsers obey it, so do we.
function Upright($image) {
  if (-not ($image.PropertyIdList -contains 0x0112)) { return }
  $turn = switch ([int]$image.GetPropertyItem(0x0112).Value[0]) {
    2 { [System.Drawing.RotateFlipType]::RotateNoneFlipX }
    3 { [System.Drawing.RotateFlipType]::Rotate180FlipNone }
    4 { [System.Drawing.RotateFlipType]::Rotate180FlipX }
    5 { [System.Drawing.RotateFlipType]::Rotate90FlipX }
    6 { [System.Drawing.RotateFlipType]::Rotate90FlipNone }
    7 { [System.Drawing.RotateFlipType]::Rotate270FlipX }
    8 { [System.Drawing.RotateFlipType]::Rotate270FlipNone }
    default { $null }
  }
  if ($null -ne $turn) { $image.RotateFlip($turn) }
}

# The biggest font that fits the box. First it tries to keep every line on one row, down to 40% of the
# biggest size; only if that would be too small does it let long lines wrap between words. No word is ever
# wider than the box, so no word is broken in two.
function FitFont($g, [string]$text, $format) {
  $lines = $text -split "`n"
  $words = $text -split '\s+' | Where-Object { $_ }
  $smallestWhole = [Math]::Max(28, [int]($spec.maxSize * 0.4))
  foreach ($wholeLines in @($true, $false)) {
    $lowest = if ($wholeLines) { $smallestWhole } else { 16 }
    for ($size = [int]$spec.maxSize; $size -ge $lowest; $size -= 2) {
      $font = [System.Drawing.Font]::new([string]$spec.font, $size, $style, [System.Drawing.GraphicsUnit]::Pixel)
      $pieces = if ($wholeLines) { $lines } else { $words }
      $fits = $true
      foreach ($piece in $pieces) {
        if ($g.MeasureString($piece, $font).Width -gt $box.Width) { $fits = $false; break }
      }
      if ($fits) {
        $used = $g.MeasureString($text, $font, [System.Drawing.SizeF]::new($box.Width, 100000), $format)
        if ($used.Height -le $box.Height) { return $font }
      }
      $font.Dispose()
    }
  }
  return [System.Drawing.Font]::new([string]$spec.font, 16, $style, [System.Drawing.GraphicsUnit]::Pixel)
}

$background = $null
if ($spec.background) {
  $background = [System.Drawing.Image]::FromFile([string]$spec.background)
  Upright $background
}
$encoder = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object MimeType -eq 'image/jpeg'
try {
  foreach ($screen in $spec.screens) {
    $name = [string]$screen.name
    $isJpeg = $name.EndsWith('.jpg')
    $bitmap = [System.Drawing.Bitmap]::new($width, $height, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $g = [System.Drawing.Graphics]::FromImage($bitmap)
    $format = [System.Drawing.StringFormat]::new()
    try {
      $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
      $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
      $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
      $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAlias
      # A see-through part of a PNG template shows white, not black. Text-only screens stay transparent.
      $g.Clear($(if ($isJpeg -or $background) { [System.Drawing.Color]::White } else { [System.Drawing.Color]::Transparent }))
      if ($background) {
        $scale = [Math]::Max($width / $background.Width, $height / $background.Height)
        $drawWidth = $background.Width * $scale
        $drawHeight = $background.Height * $scale
        $g.DrawImage($background, [single](($width - $drawWidth) / 2), [single](($height - $drawHeight) / 2), [single]$drawWidth, [single]$drawHeight)
      }
      $text = (@($screen.lines) | ForEach-Object { ([string]$_).Trim() } | Where-Object { $_ }) -join "`n"
      if ($text) {
        $format.Alignment = $alignment
        $format.LineAlignment = [System.Drawing.StringAlignment]::Center
        $font = FitFont $g $text $format
        try {
          if ($spec.shadow) {
            # A soft shadow: two offsets, so the text reads on busy pictures and videos.
            $offset = [Math]::Max(2, $font.Size * 0.045)
            foreach ($step in @(@($offset, 70), @(($offset / 2), 90))) {
              $shade = [System.Drawing.SolidBrush]::new([System.Drawing.Color]::FromArgb($step[1], 0, 0, 0))
              try {
                $shifted = [System.Drawing.RectangleF]::new($box.X + $step[0], $box.Y + $step[0], $box.Width, $box.Height)
                $g.DrawString($text, $font, $shade, $shifted, $format)
              } finally { $shade.Dispose() }
            }
          }
          $brush = [System.Drawing.SolidBrush]::new($color)
          try { $g.DrawString($text, $font, $brush, $box, $format) }
          finally { $brush.Dispose() }
        } finally { $font.Dispose() }
      }
      $destination = Join-Path $OutputDir $name
      if ($isJpeg) {
        $quality = [System.Drawing.Imaging.EncoderParameters]::new(1)
        $quality.Param[0] = [System.Drawing.Imaging.EncoderParameter]::new([System.Drawing.Imaging.Encoder]::Quality, [long]93)
        try { $bitmap.Save($destination, $encoder, $quality) }
        finally { $quality.Dispose() }
      } else {
        $bitmap.Save($destination, [System.Drawing.Imaging.ImageFormat]::Png)
      }
    } finally {
      $format.Dispose()
      $g.Dispose()
      $bitmap.Dispose()
    }
  }
} finally {
  if ($background) { $background.Dispose() }
}
