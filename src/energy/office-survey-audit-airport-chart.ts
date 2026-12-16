import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

type Box = [number, number, number, number];
type Word = { value: string; x: number; y: number; width: number; height: number };
type Bar = { box: Box; height: number };
export type AirportChartLabels = {
  dimensions: [number, number];
  imageSha256: string;
  values: { printed: string; value: string; box: Box }[];
};

const run = promisify(execFile);

// WinRT's built-in offline OCR is optional. Only process the already bound physical figure page.
// The chart must have twelve equal-width, regularly spaced bars and visible angled tick labels.
const recognize = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
public class ChartBars {
  static bool Green(Color p) {
    return p.G >= 90 && p.G > p.R + 65 && p.G > p.B + 23 && p.B <= 115 && p.R < 48;
  }
  static bool Dark(Color p, int cutoff) {
    return (p.R * 299 + p.G * 587 + p.B * 114) / 1000 < cutoff;
  }
  static void Mask(Bitmap src, Bitmap dest, Rectangle crop, Rectangle tile, int threshold) {
    for (int y = 0; y < tile.Height; ++y)
      for (int x = 0; x < tile.Width; ++x) {
        int px = crop.Left + (2*x+1) * crop.Width / (2*tile.Width);
        int py = crop.Top + (2*y+1) * crop.Height / (2*tile.Height);
        if (Dark(src.GetPixel(px, py), threshold)) dest.SetPixel(tile.Left+x, tile.Top+y, Color.Black);
      }
  }
  public static int[][] Prepare(string file, string directory) {
    using (var image = new Bitmap(file)) {
      int w=image.Width, h=image.Height;
      if (w<1000 || w>2300 || h!=2179) return null;
      int[] spans = new int[h];
      int strongest=0;
      for (int y=h*52/100; y<h*93/100; ++y) {
        for (int x=0; x<w; x+=2) if (Green(image.GetPixel(x,y))) spans[y]++;
        if (spans[y]>strongest) strongest=spans[y];
      }
      if (strongest<w/9) return null;
      int baseY=h*93/100-1;
      while (baseY>h*52/100 && spans[baseY]*100<strongest*97) --baseY;
      var bars=new List<int[]>();
      int cursor=1;
      while (cursor<w-1) {
        if (!Green(image.GetPixel(cursor,baseY))) { ++cursor; continue; }
        int left=cursor;
        while (cursor<w-1 && Green(image.GetPixel(cursor,baseY))) ++cursor;
        int barWidth=cursor-left;
        if (barWidth<8) continue;
        int center=(left+cursor)/2, top=baseY;
        while (top>0 && Green(image.GetPixel(center,top-1))) --top;
        if (barWidth<w/60 || barWidth>w/25 || baseY-top<h/11) return null;
        bars.Add(new int[]{center,top,barWidth,baseY-top+1});
      }
      if (bars.Count!=12) return null;
      double step=(bars[11][0]-bars[0][0])/11.0, nominal=bars[0][2];
      if (step<nominal*2.0 || step>nominal*3.3) return null;
      int highest=baseY;
      foreach (int[] b in bars) {
        if (Math.Abs(b[2]-nominal)>nominal*.1) return null;
        highest=Math.Min(highest,b[1]);
      }
      for (int i=0; i<bars.Count; ++i) {
        int[] b=bars[i];
        if (Math.Abs(b[0]-(bars[0][0]+i*step))>step*.07) return null;
        var angledInk=new HashSet<int>();
        for (int distance=(int)(step*.10); distance<(int)(step*.76); ++distance)
          for (int offset=-(int)(step*.09); offset<(int)(step*.09); ++offset) {
            int x=b[0]+(int)(step*.05)-distance, y=baseY+(int)(step*.24)+distance+offset;
            if (x<0 || y>=h) return null;
            if (Dark(image.GetPixel(x,y),190)) angledInk.Add(distance);
          }
        if (angledInk.Count<step*.25 || angledInk.Count>step*.67) return null;
      }
      var topRegion=new Rectangle((int)(bars[0][0]+step*2.4),(int)(highest-step*.91),
          (int)(step*5.75),(int)(step*.33));
      var axisRegion=new Rectangle((int)(bars[0][0]-step*1.5),(int)(baseY-step*3.85),
          (int)(step*.29),(int)(step*2.76));
      if (topRegion.Left<0 || topRegion.Top<0 || topRegion.Right>w || axisRegion.Left<0 || axisRegion.Top<0) return null;
      using (var header=new Bitmap(1270,250))
      using (var axis=image.Clone(axisRegion,PixelFormat.Format24bppRgb)) {
        using (var graphics=Graphics.FromImage(header)) graphics.Clear(Color.White);
        axis.RotateFlip(RotateFlipType.Rotate90FlipNone);
        Mask(image,header,topRegion,new Rectangle(15,15,1210,68),180);
        Mask(axis,header,new Rectangle(0,0,axis.Width,axis.Height),new Rectangle(20,128,580,60),180);
        header.Save(System.IO.Path.Combine(directory,"header.png"),ImageFormat.Png);
      }
      int[] thresholds={185,205};
      foreach (int threshold in thresholds) {
        using (var sheet=new Bitmap(1200,450)) {
          using (var graphics=Graphics.FromImage(sheet)) graphics.Clear(Color.White);
          for (int i=0; i<bars.Count; ++i) {
            int[] b=bars[i];
            int pad=(int)Math.Round(b[2]*35.0/42), gap=(int)Math.Round(b[2]*7.0/42);
            var crop=new Rectangle(b[0]-b[2],b[1]-pad,b[2]*2,pad-gap);
            if (crop.Top<0 || crop.Left<0 || crop.Right>w) return null;
            Mask(image,sheet,crop,new Rectangle(14+(i%4)*300,30+(i/4)*150,280,94),threshold);
          }
          sheet.Save(System.IO.Path.Combine(directory,"mask-"+threshold+".png"),ImageFormat.Png);
        }
      }
      bars.Add(new int[]{w,h});
      return bars.ToArray();
    }
  }
}
'@
$dir = $env:CCAGENT_AIRPORT_CHART_TEMP
$shape = [ChartBars]::Prepare([System.IO.Path]::Combine($dir,'page.png'), $dir)
if ($null -eq $shape) { return }
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$StorageFile=[Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]
$StreamType=[Windows.Storage.Streams.IRandomAccessStreamWithContentType,Windows.Storage.Streams,ContentType=WindowsRuntime]
$BitmapDecoder=[Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
$SoftwareBitmap=[Windows.Graphics.Imaging.SoftwareBitmap,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
$OcrEngine=[Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]
$OcrResult=[Windows.Media.Ocr.OcrResult,Windows.Foundation,ContentType=WindowsRuntime]
$awaitTask=[System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.IsGenericMethodDefinition -and $_.GetParameters().Count -eq 1 -and
  $_.GetParameters()[0].ParameterType.Name -eq ('IAsyncOperation' + [char]96 + '1')
} | Select-Object -First 1
function AwaitResult([object]$operation, [type]$resultType) {
  $task=$awaitTask.MakeGenericMethod(@($resultType)).Invoke($null,@($operation))
  $task.Wait()
  $task.Result
}
$lang=$OcrEngine::AvailableRecognizerLanguages | Where-Object { $_.LanguageTag -like 'en-*' } | Select-Object -First 1
$engine=if ($lang) { $OcrEngine::TryCreateFromLanguage($lang) } else { $OcrEngine::TryCreateFromUserProfileLanguages() }
if ($null -eq $engine) { return }
function Recognize([string]$name) {
  $file=AwaitResult ($StorageFile::GetFileFromPathAsync([System.IO.Path]::Combine($dir,$name))) $StorageFile
  $stream=AwaitResult ($file.OpenReadAsync()) $StreamType
  try {
    $decoder=AwaitResult ($BitmapDecoder::CreateAsync($stream)) $BitmapDecoder
    $bitmap=AwaitResult ($decoder.GetSoftwareBitmapAsync()) $SoftwareBitmap
    $result=AwaitResult ($engine.RecognizeAsync($bitmap)) $OcrResult
    [PSCustomObject]@{text=$result.Text;words=@($result.Lines | ForEach-Object { $_.Words | ForEach-Object {
      [PSCustomObject]@{value=$_.Text;x=$_.BoundingRect.X;y=$_.BoundingRect.Y;width=$_.BoundingRect.Width;height=$_.BoundingRect.Height}
    } })}
  } finally { $stream.Dispose() }
}
[PSCustomObject]@{shape=$shape; heading=(Recognize 'header.png').text; low=(Recognize 'mask-185.png').words;
  high=(Recognize 'mask-205.png').words} | ConvertTo-Json -Depth 5 -Compress
`;

const integral = /^(?:[1-9]\d{1,2},\d{3}|[1-9]\d{4,5})$/u;

function readMasks(words: readonly Word[], index: number) {
  const x = index % 4 * 300, y = Math.floor(index / 4) * 150;
  const tiled = words.filter(word => word.x >= x && word.x + word.width <= x + 300 &&
    word.y >= y && word.y + word.height <= y + 150).sort((a, b) => a.x - b.x);
  const printed = tiled.map(word => word.value).join("").normalize("NFKC");
  return integral.test(printed) ? printed : undefined;
}

export function verifyAirportChartLabels(result: {
  heading: string; bars: readonly Bar[]; low: readonly Word[]; high: readonly Word[];
}, year: number): AirportChartLabels["values"] | undefined {
  const { bars, heading, low, high } = result;
  if (bars.length !== 12 || !/\bCombined\b/iu.test(heading) || !/\bUsage\s*\(kWh\)/iu.test(heading) ||
      !new RegExp("\\bJan\\s*[-–—]\\s*Dec\\s+" + year + "\\b", "iu").test(heading.normalize("NFKC"))) return;
  const values: AirportChartLabels["values"] = [];
  for (const [index, bar] of bars.entries()) {
    const first = readMasks(low, index), second = readMasks(high, index);
    if (!first || !second || first.replaceAll(",", "") !== second.replaceAll(",", "")) return;
    values.push({ printed: first, value: first.replaceAll(",", ""), box: bar.box });
  }
  const scale = values.reduce((sum, value, index) => sum + Number(value.value) / bars[index]!.height, 0) / bars.length;
  if (!Number.isFinite(scale) || values.some((value, index) => Math.abs(Number(value.value) / bars[index]!.height / scale - 1) > 0.012)) return;
  return values;
}

export async function readAirportChartRaster(bytes: Uint8Array, sourceId: string, page: number, year: number,
  signal?: AbortSignal): Promise<AirportChartLabels | undefined> {
  signal?.throwIfAborted();
  if (process.platform !== "win32" || !process.env.WINDIR || page < 1 || page > 64 || !Number.isInteger(page) ||
      bytes.length > 32 * 1024 * 1024 || Buffer.from(bytes.subarray(0, 5)).toString("ascii") !== "%PDF-" ||
      createHash("sha256").update(bytes).digest("hex") !== sourceId) return;
  const scratch = await mkdtemp(join(tmpdir(), "ccagent-airport-chart-"));
  try {
    const pdf = join(scratch, "source.pdf"), target = join(scratch, "page");
    await writeFile(pdf, bytes);
    await run(process.env.CCAGENT_PDFTOPPM || "pdftoppm", ["-f", String(page), "-l", String(page),
      "-singlefile", "-scale-to", "2179", "-png", pdf, target],
    { cwd: scratch, windowsHide: true, timeout: 15_000, maxBuffer: 256 * 1024, signal });
    const png = await readFile(target + ".png");
    if (png.length > 12 * 1024 * 1024) return;
    const { stdout } = await run(resolve(process.env.WINDIR, "System32/WindowsPowerShell/v1.0/powershell.exe"),
      ["-NoProfile", "-NonInteractive", "-Command", recognize],
      { cwd: scratch, windowsHide: true, timeout: 18_000, maxBuffer: 256 * 1024, encoding: "utf8", signal,
        env: { ...process.env, CCAGENT_AIRPORT_CHART_TEMP: scratch } });
    if (!stdout.trim()) return;
    const output = JSON.parse(stdout) as { heading: string; shape: number[][]; low: Word[]; high: Word[] };
    const dimensions = output.shape.at(-1) as [number, number];
    const bars = output.shape.slice(0, -1).map(([x, top, width, height]) => {
      const padding = Math.round(35 * width! / 42), gap = Math.round(7 * width! / 42);
      const box: Box = [x! - width!, top! - padding, width! * 2, padding - gap];
      return { box, height: height! };
    });
    const values = verifyAirportChartLabels({ ...output, bars }, year);
    if (values) return { dimensions, imageSha256: createHash("sha256").update(png).digest("hex"), values };
  } catch {
    signal?.throwIfAborted();
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
