import * as THREE from 'three';
import { COPY } from '../beats';

export const WALL = {
  width: 30,
  height: 17,
  z: -34,
} as const;

const TEX_W = 2048;
const TEX_H = Math.round((TEX_W * WALL.height) / WALL.width);

export const TEXT_BLOCK = {
  top: 0.34,
  lineHeight: 0.155,
  size: 0.108,
};

const makeCanvas = () => {
  const canvas = document.createElement('canvas');
  canvas.width = TEX_W;
  canvas.height = TEX_H;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2d context unavailable');
  return { canvas, ctx };
};

const roundRect = (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) => {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
};

const etchLine = (
  ctx: CanvasRenderingContext2D,
  text: string,
  cx: number,
  y: number,
  size: number,
) => {
  ctx.font = `500 ${size}px Inter`;
  ctx.letterSpacing = `${Math.round(size * 0.1)}px`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';

  const off = Math.max(1.5, size * 0.012);

  ctx.fillStyle = 'rgba(0, 0, 0, 0.8)';
  ctx.fillText(text, cx, y - off);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.26)';
  ctx.fillText(text, cx, y + off);
  ctx.fillStyle = 'rgba(244, 247, 251, 0.95)';
  ctx.fillText(text, cx, y);
};

const finish = (canvas: HTMLCanvasElement) => {
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  texture.needsUpdate = true;
  return texture;
};

export type WallTextures = {
  glass: THREE.CanvasTexture;
  text: THREE.CanvasTexture;
};

export const createWallTextures = (opts: { vertical?: boolean } = {}): WallTextures => {
  const glassCanvas = makeCanvas();
  const g = glassCanvas.ctx;

  g.clearRect(0, 0, TEX_W, TEX_H);

  const body = g.createLinearGradient(0, 0, 0, TEX_H);
  body.addColorStop(0, 'rgba(40, 53, 72, 0.92)');
  body.addColorStop(0.45, 'rgba(23, 32, 45, 0.84)');
  body.addColorStop(1, 'rgba(78, 102, 133, 0.92)');
  g.fillStyle = body;
  g.fillRect(0, 0, TEX_W, TEX_H);

  for (let i = 0; i < 30; i++) {
    const x = ((i * 997) % TEX_W) + 12;
    const w = 2 + ((i * 37) % 13);
    const a = 0.016 + ((i * 13) % 8) * 0.006;
    const grad = g.createLinearGradient(x, 0, x + w, 0);
    grad.addColorStop(0, 'rgba(255,255,255,0)');
    grad.addColorStop(0.5, `rgba(255,255,255,${a})`);
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.fillRect(x, 0, w, TEX_H);
  }

  const barH = Math.round(TEX_H * 0.072);
  g.fillStyle = 'rgba(5, 8, 12, 0.66)';
  g.fillRect(0, 0, TEX_W, barH);
  g.fillStyle = 'rgba(255, 255, 255, 0.1)';
  g.fillRect(0, barH, TEX_W, 1);

  const dotR = barH * 0.115;
  for (let i = 0; i < 3; i++) {
    g.beginPath();
    g.arc(barH * 0.62 + i * dotR * 3.4, barH * 0.5, dotR, 0, Math.PI * 2);
    g.fillStyle = 'rgba(250, 250, 250, 0.26)';
    g.fill();
  }

  const pillX = barH * 2.6;
  const pillW = TEX_W * 0.34;
  const pillH = barH * 0.52;
  roundRect(g, pillX, (barH - pillH) / 2, pillW, pillH, pillH / 2);
  g.fillStyle = 'rgba(250, 250, 250, 0.075)';
  g.fill();

  g.beginPath();
  g.arc(pillX + pillH * 0.5, barH * 0.47, pillH * 0.13, Math.PI, 0);
  g.strokeStyle = 'rgba(250, 250, 250, 0.38)';
  g.lineWidth = Math.max(1.6, pillH * 0.055);
  g.stroke();
  g.fillStyle = 'rgba(250, 250, 250, 0.38)';
  roundRect(g, pillX + pillH * 0.32, barH * 0.47, pillH * 0.36, pillH * 0.26, pillH * 0.05);
  g.fill();

  g.font = `500 ${Math.round(barH * 0.3)}px Inter`;
  g.letterSpacing = '0px';
  g.textAlign = 'left';
  g.textBaseline = 'middle';
  g.fillStyle = 'rgba(250, 250, 250, 0.42)';
  g.fillText('your browser', pillX + pillH * 0.92, barH * 0.5 + 1);

  g.strokeStyle = 'rgba(220, 236, 252, 0.8)';
  g.lineWidth = 4;
  g.strokeRect(2, 2, TEX_W - 4, TEX_H - 4);

  const textCanvas = makeCanvas();
  const t = textCanvas.ctx;
  t.clearRect(0, 0, TEX_W, TEX_H);

  const blockTop = TEX_H * TEXT_BLOCK.top;
  const lineH = TEX_H * TEXT_BLOCK.lineHeight;
  // A tall frame has to fit the same words in far less width, so the wall
  // lettering is set smaller for the vertical cut and the camera can come in.
  const size = Math.round(TEX_H * TEXT_BLOCK.size * (opts.vertical ? 0.62 : 1));

  COPY.wall.forEach((line, i) => {
    etchLine(t, line, TEX_W / 2, blockTop + i * lineH, size);
  });

  return { glass: finish(glassCanvas.canvas), text: finish(textCanvas.canvas) };
};
