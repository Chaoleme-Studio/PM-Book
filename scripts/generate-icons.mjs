#!/usr/bin/env node
/**
 * Generate app and tray icons from `public/icon.jpg` into `public/branding/`.
 * The legacy root `icon.jpg` is also supported and takes precedence if present.
 * The committed Windows ICO includes multiple resolutions for Explorer and
 * Task Manager, and is available to Windows/Linux builds without macOS tools.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findIconSourcePath } from './icon-paths.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const sourcePath = findIconSourcePath(rootDir) || path.join(rootDir, 'public', 'icon.jpg');
const outDir = path.join(rootDir, 'public', 'branding');

if (!fs.existsSync(sourcePath)) {
  console.error(`未找到源图标文件: ${sourcePath}`);
  process.exit(1);
}

fs.mkdirSync(outDir, { recursive: true });

if (process.platform !== 'darwin') {
  console.log('当前为非 macOS 平台，跳过原生图标生成；将使用已提交的 public/branding/ 图标资产。');
  process.exit(0);
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pmbook-icons-'));

const swiftScript = `
import AppKit
import CoreGraphics
import Foundation

let args = CommandLine.arguments
let srcPath = args[1]
let squareOut = args[2]
let dockMasterOut = args[3]
let trayMasterOut = args[4]
let windowsMasterOut = args[5]

guard let srcImage = NSImage(contentsOfFile: srcPath),
      let cgSrc = srcImage.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
    fputs("Failed to load source image\\n", stderr)
    exit(1)
}

let w = cgSrc.width
let h = cgSrc.height
let side = min(w, h)
let cropX = max(0, (w - side) / 2)
let cropY = max(0, Int(Double(h - side) * 0.18))
guard let cropped = cgSrc.cropping(to: CGRect(x: cropX, y: cropY, width: side, height: side)) else {
    fputs("Failed to crop image\\n", stderr)
    exit(1)
}

func savePNG(_ cgImage: CGImage, to path: String) {
    let rep = NSBitmapImageRep(cgImage: cgImage)
    guard let data = rep.representation(using: .png, properties: [:]) else {
        fputs("Failed to encode PNG\\n", stderr)
        exit(1)
    }
    try! data.write(to: URL(fileURLWithPath: path))
}

func renderRoundedIcon(canvasSize: Int, insetRatio: CGFloat, cornerRatio: CGFloat, addShadow: Bool) -> CGImage {
    let size = CGFloat(canvasSize)
    let colorSpace = CGColorSpaceCreateDeviceRGB()
    let ctx = CGContext(
        data: nil,
        width: canvasSize,
        height: canvasSize,
        bitsPerComponent: 8,
        bytesPerRow: 0,
        space: colorSpace,
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    )!
    ctx.interpolationQuality = .high
    ctx.setAllowsAntialiasing(true)
    ctx.setShouldAntialias(true)

    let inset = size * insetRatio
    let rect = CGRect(x: inset, y: inset, width: size - inset * 2, height: size - inset * 2)
    let radius = rect.width * cornerRatio
    let path = CGPath(roundedRect: rect, cornerWidth: radius, cornerHeight: radius, transform: nil)

    if addShadow {
        ctx.saveGState()
        ctx.setShadow(
            offset: CGSize(width: 0, height: -size * 0.012),
            blur: size * 0.032,
            color: CGColor(red: 0, green: 0, blue: 0, alpha: 0.28)
        )
        ctx.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
        ctx.addPath(path)
        ctx.fillPath()
        ctx.restoreGState()
    }

    ctx.saveGState()
    ctx.addPath(path)
    ctx.clip()
    ctx.draw(cropped, in: rect)
    ctx.restoreGState()

    // Crisp subtle inner hairline border so light icons stay defined on light/dark docks
    ctx.saveGState()
    ctx.addPath(path)
    ctx.setStrokeColor(CGColor(red: 0, green: 0, blue: 0, alpha: 0.12))
    ctx.setLineWidth(max(1.0, size * 0.004))
    ctx.strokePath()
    ctx.restoreGState()

    return ctx.makeImage()!
}

// 1. Raw cropped square source
savePNG(cropped, to: squareOut)

// 2. macOS Apple HIG rounded Dock/App master (1024x1024, ~8.8% transparent outer margin, 22.5% corner radius, soft drop shadow)
let dockMaster = renderRoundedIcon(canvasSize: 1024, insetRatio: 0.088, cornerRatio: 0.225, addShadow: true)
savePNG(dockMaster, to: dockMasterOut)

// 3. Reuse the Dock image for Windows after removing most of its outer inset.
// Keep a small margin around the artwork, which remains the same on both OSes.
guard let windowsMaster = dockMaster.cropping(to: CGRect(x: 64, y: 64, width: 896, height: 896)) else {
    fputs("Failed to crop Windows icon\\n", stderr)
    exit(1)
}
savePNG(windowsMaster, to: windowsMasterOut)

// 4. Clean circular-rounded Tray master (256x256, minimal inset, 28% corner radius)
let trayMaster = renderRoundedIcon(canvasSize: 256, insetRatio: 0.04, cornerRatio: 0.28, addShadow: false)
savePNG(trayMaster, to: trayMasterOut)
`;

try {
  const swiftFile = path.join(tmpDir, 'render_icons.swift');
  const squareOut = path.join(outDir, 'icon-source.png');
  const dockMaster = path.join(tmpDir, 'dock-1024.png');
  const trayMaster = path.join(tmpDir, 'tray-256.png');
  const windowsMaster = path.join(tmpDir, 'windows-master.png');

  fs.writeFileSync(swiftFile, swiftScript, 'utf8');
  execFileSync('swift', [swiftFile, sourcePath, squareOut, dockMaster, trayMaster, windowsMaster], { stdio: 'inherit' });

  const sips = (args) => execFileSync('sips', args, { stdio: 'pipe' });

  // App PNG (512x512 rounded Dock icon)
  sips(['-z', '512', '512', dockMaster, '--out', path.join(outDir, 'app.png')]);

  // Tray PNGs (rounded)
  sips(['-z', '32', '32', trayMaster, '--out', path.join(outDir, 'tray.png')]);
  sips(['-z', '18', '18', trayMaster, '--out', path.join(outDir, 'tray-macos.png')]);
  sips(['-z', '36', '36', trayMaster, '--out', path.join(outDir, 'tray-macos@2x.png')]);

  // macOS .icns iconset from rounded dockMaster
  const iconsetDir = path.join(tmpDir, 'app.iconset');
  fs.mkdirSync(iconsetDir, { recursive: true });
  const sizes = [
    [16, 'icon_16x16.png'],
    [32, 'icon_16x16@2x.png'],
    [32, 'icon_32x32.png'],
    [64, 'icon_32x32@2x.png'],
    [128, 'icon_128x128.png'],
    [256, 'icon_128x128@2x.png'],
    [256, 'icon_256x256.png'],
    [512, 'icon_256x256@2x.png'],
    [512, 'icon_512x512.png'],
    [1024, 'icon_512x512@2x.png'],
  ];
  for (const [px, filename] of sizes) {
    sips(['-z', String(px), String(px), dockMaster, '--out', path.join(iconsetDir, filename)]);
  }
  execFileSync('iconutil', ['-c', 'icns', iconsetDir, '-o', path.join(outDir, 'app.icns')], { stdio: 'pipe' });

  // An ICO directory can store PNG images directly on all supported Windows
  // versions. Keep the individual sizes so small taskbar icons stay sharp.
  const icoSizes = [16, 24, 32, 48, 64, 128, 256];
  const icoImages = icoSizes.map((px) => {
    const imagePath = path.join(tmpDir, `windows-${px}.png`);
    sips(['-z', String(px), String(px), windowsMaster, '--out', imagePath]);
    return fs.readFileSync(imagePath);
  });
  const header = Buffer.alloc(6 + 16 * icoImages.length);
  header.writeUInt16LE(1, 2); // ICO rather than CUR
  header.writeUInt16LE(icoImages.length, 4);
  let offset = header.length;
  icoImages.forEach((image, index) => {
    const pos = 6 + index * 16;
    const px = icoSizes[index];
    header.writeUInt8(px === 256 ? 0 : px, pos);
    header.writeUInt8(px === 256 ? 0 : px, pos + 1);
    header.writeUInt16LE(1, pos + 4);
    header.writeUInt16LE(32, pos + 6);
    header.writeUInt32LE(image.length, pos + 8);
    header.writeUInt32LE(offset, pos + 12);
    offset += image.length;
  });
  fs.writeFileSync(path.join(outDir, 'app.ico'), Buffer.concat([header, ...icoImages]));

  console.log('已生成 macOS、Windows 应用图标及状态栏图标到 public/branding/');
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
