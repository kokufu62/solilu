import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";

const outDir = path.resolve(process.cwd(), "public/icons");
const filledSvgPath = path.join(outDir, "solilu-icon.svg");
await fs.mkdir(outDir, { recursive: true });

const filledSvg = await fs.readFile(filledSvgPath);

await sharp(filledSvg, { density: 384 })
  .resize(192, 192)
  .png({ compressionLevel: 9 })
  .toFile(path.join(outDir, "icon-192.png"));

await sharp(filledSvg, { density: 512 })
  .resize(512, 512)
  .png({ compressionLevel: 9 })
  .toFile(path.join(outDir, "icon-512.png"));

// Maskable icon: scale inner artwork slightly into the 80% safe-zone circle with matching #22c55e fill
const innerMaskable = await sharp(filledSvg, { density: 512 })
  .resize(432, 432)
  .png()
  .toBuffer();

await sharp({
  create: {
    width: 512,
    height: 512,
    channels: 4,
    background: { r: 34, g: 197, b: 94, alpha: 1 },
  },
})
  .composite([{ input: innerMaskable, gravity: "centre" }])
  .png({ compressionLevel: 9 })
  .toFile(path.join(outDir, "icon-maskable-512.png"));

console.log("Generated PNG app icons in public/icons/ from public/icons/solilu-icon.svg");
