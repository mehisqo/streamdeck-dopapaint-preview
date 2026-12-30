$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$directory = Join-Path $PSScriptRoot 'local.dopamemo.dopapaint.sdPlugin\imgs\prototype'
$sources = @{
    brush = [System.Drawing.Image]::FromFile((Join-Path $PSScriptRoot 'assets\brush-tool.png'))
    eraser = [System.Drawing.Image]::FromFile((Join-Path $directory 'erase@2x.png'))
}

$matrix = [System.Drawing.Imaging.ColorMatrix]::new()
$matrix.Matrix00 = $matrix.Matrix01 = $matrix.Matrix02 = 0.299
$matrix.Matrix10 = $matrix.Matrix11 = $matrix.Matrix12 = 0.587
$matrix.Matrix20 = $matrix.Matrix21 = $matrix.Matrix22 = 0.114
$gray = [System.Drawing.Imaging.ImageAttributes]::new()
$gray.SetColorMatrix($matrix)
$arrow = [System.Drawing.Pen]::new([System.Drawing.Color]::FromArgb(226, 238, 253), 3.5)
$arrow.StartCap = $arrow.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
$otherFill = [System.Drawing.SolidBrush]::new([System.Drawing.Color]::FromArgb(113, 77, 186))
$questionFont = [System.Drawing.Font]::new('Segoe UI', 38, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
$center = [System.Drawing.StringFormat]::new()
$center.Alignment = $center.LineAlignment = [System.Drawing.StringAlignment]::Center

function Draw-Half($graphics, [string]$kind, [int]$x, [bool]$active) {
    if ($kind -eq 'other') {
        $graphics.FillEllipse($otherFill, $x + 6, 42, 56, 56)
        $graphics.DrawString('?', $questionFont, [System.Drawing.Brushes]::White,
            [System.Drawing.RectangleF]::new($x + 6, 40, 56, 56), $center)
        return
    }
    $source = $sources[$kind]
    $rectangle = [System.Drawing.Rectangle]::new($x, 36, 70, 70)
    if ($active) {
        $graphics.DrawImage($source, $rectangle)
    } else {
        $graphics.DrawImage($source, $rectangle, 0, 0, $source.Width, $source.Height,
            [System.Drawing.GraphicsUnit]::Pixel, $gray)
    }
}

try {
    foreach ($image in @(
        @{ name = 'brush-tool.png'; size = 72 },
        @{ name = 'brush-tool@2x.png'; size = 144 },
        @{ name = 'brush-tool-list.png'; size = 20 },
        @{ name = 'brush-tool-list@2x.png'; size = 40 }
    )) {
        $bitmap = [System.Drawing.Bitmap]::new($image.size, $image.size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
        $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
        try {
            $graphics.Clear([System.Drawing.Color]::Transparent)
            $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
            $graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
            $graphics.DrawImage($sources.brush, [System.Drawing.Rectangle]::new(0, 0, $image.size, $image.size))
            $bitmap.Save((Join-Path $directory $image.name), [System.Drawing.Imaging.ImageFormat]::Png)
        } finally {
            $graphics.Dispose()
            $bitmap.Dispose()
        }
    }
    foreach ($variant in @(
        @{ name = 'paint-switch-brush'; left = 'brush'; right = 'eraser'; active = 'brush' },
        @{ name = 'paint-switch-eraser'; left = 'brush'; right = 'eraser'; active = 'eraser' },
        @{ name = 'paint-switch-other-brush'; left = 'other'; right = 'brush'; active = 'other' },
        @{ name = 'paint-switch-other-eraser'; left = 'other'; right = 'eraser'; active = 'other' }
    )) {
        foreach ($size in @(72, 144)) {
            $bitmap = [System.Drawing.Bitmap]::new($size, $size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
            $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
            try {
                $graphics.Clear([System.Drawing.Color]::Transparent)
                $graphics.ScaleTransform($size / 144.0, $size / 144.0)
                $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
                $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
                $graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
                Draw-Half $graphics $variant.left 1 ($variant.active -eq $variant.left)
                Draw-Half $graphics $variant.right 73 ($variant.active -eq $variant.right)
                $graphics.DrawLine($arrow, 48, 20, 96, 20)
                $graphics.DrawLine($arrow, 48, 20, 56, 12)
                $graphics.DrawLine($arrow, 48, 20, 56, 28)
                $graphics.DrawLine($arrow, 96, 20, 88, 12)
                $graphics.DrawLine($arrow, 96, 20, 88, 28)
                $suffix = if ($size -eq 144) { '@2x.png' } else { '.png' }
                $bitmap.Save((Join-Path $directory ($variant.name + $suffix)), [System.Drawing.Imaging.ImageFormat]::Png)
            } finally {
                $graphics.Dispose()
                $bitmap.Dispose()
            }
        }
    }
} finally {
    foreach ($source in $sources.Values) { $source.Dispose() }
    $gray.Dispose()
    $arrow.Dispose()
    $otherFill.Dispose()
    $questionFont.Dispose()
    $center.Dispose()
}
