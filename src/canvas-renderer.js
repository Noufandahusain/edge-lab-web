import { Color, SRGBColorSpace, Vector3 } from 'three';
import { Projector, RenderableFace, RenderableLine } from 'three/addons/renderers/Projector.js';

const keyLight = new Vector3(3, 8, 5).normalize();
const fillLight = new Vector3(-8, 4, -6).normalize();

export function createCanvasRenderer() {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  if (!context) return null;

  const projector = new Projector();
  const color = new Color();
  const srgb = {r:0,g:0,b:0};
  const pixelRatio = Math.min(window.devicePixelRatio || 1, 1.25);
  let frame;
  let depth;

  const screenX = ({x}) => (x + 1) * canvas.width / 2;
  const screenY = ({y}) => (1 - y) * canvas.height / 2;
  const byte = component => Math.round(Math.min(1, Math.max(0, component)) * 255);

  function drawSurface(face) {
    const {v1, v2, v3, material, normalModel} = face;
    const a = v1.positionScreen, b = v2.positionScreen, c = v3.positionScreen;
    const ax = screenX(a), bx = screenX(b), cx = screenX(c);
    const ay = screenY(a), by = screenY(b), cy = screenY(c);
    const minX = Math.max(0, Math.floor(Math.min(ax, bx, cx)));
    const maxX = Math.min(canvas.width - 1, Math.ceil(Math.max(ax, bx, cx)));
    const minY = Math.max(0, Math.floor(Math.min(ay, by, cy)));
    const maxY = Math.min(canvas.height - 1, Math.ceil(Math.max(ay, by, cy)));
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (Math.abs(area) < 1e-6 || minX > maxX || minY > maxY) return;

    // Interpolate the triangle's barycentric coordinates across each pixel row.
    const stepUX = (cy - ay) / area, stepUY = (ax - cx) / area;
    const stepVX = (ay - by) / area, stepVY = (bx - ax) / area;
    const zU = b.z - a.z, zV = c.z - a.z;
    const dX = minX + .5 - ax;
    const pixels = frame.data;
    color.copy(material.color);
    if (!material.isMeshBasicMaterial) {
      const light = .64 + .77 * Math.max(0, normalModel.dot(keyLight))
        + .40 * Math.max(0, normalModel.dot(fillLight));
      color.multiplyScalar(light);
    }
    color.getRGB(srgb, SRGBColorSpace);
    const red = byte(srgb.r), green = byte(srgb.g), blue = byte(srgb.b);
    for (let y = minY; y <= maxY; y++) {
      const dY = y + .5 - ay;
      let u = stepUX * dX + stepUY * dY;
      let v = stepVX * dX + stepVY * dY;
      let index = y * canvas.width + minX;
      for (let x = minX; x <= maxX; x++, index++, u += stepUX, v += stepVX) {
        if (u < -1e-7 || v < -1e-7 || u + v > 1.0000001) continue;
        const z = a.z + u * zU + v * zV;
        if (z >= depth[index]) continue;
        depth[index] = z;
        const offset = index * 4;
        pixels[offset] = red;
        pixels[offset + 1] = green;
        pixels[offset + 2] = blue;
        pixels[offset + 3] = 255;
      }
    }
  }

  function drawLine(line, pixelsPerUnit) {
    const {v1, v2, material} = line;
    const a = v1.positionScreen, b = v2.positionScreen;
    const x = screenX(a), y = screenY(a);
    const dx = screenX(b) - x, dy = screenY(b) - y, dz = b.z - a.z;
    const length = Math.hypot(dx, dy);
    const steps = Math.max(1, Math.ceil(length / (1.5 * pixelRatio)));
    const dash = material.dashSize * pixelsPerUnit;
    const period = dash + material.gapSize * pixelsPerUnit;
    context.globalAlpha = material.opacity;
    context.strokeStyle = material.color.getStyle();
    context.lineWidth = 1.45 * pixelRatio;
    context.beginPath();
    for (let step = 0; step < steps; step++) {
      const t = (step + .5) / steps;
      const px = Math.floor(x + dx * t), py = Math.floor(y + dy * t);
      if (px < 0 || py < 0 || px >= canvas.width || py >= canvas.height) continue;
      if (a.z + dz * t > depth[py * canvas.width + px] + .00012) continue;
      if (material.isLineDashedMaterial && (t * length) % period > dash) continue;
      context.moveTo(x + dx * step / steps, y + dy * step / steps);
      context.lineTo(x + dx * (step + 1) / steps, y + dy * (step + 1) / steps);
    }
    context.stroke();
  }

  function drawOverlay(faces) {
    if (!faces.length) return;
    const material = faces[0].material;
    context.globalAlpha = material.opacity;
    context.fillStyle = material.color.getStyle();
    context.beginPath();
    for (const {v1, v2, v3} of faces) {
      context.moveTo(screenX(v1.positionScreen), screenY(v1.positionScreen));
      context.lineTo(screenX(v2.positionScreen), screenY(v2.positionScreen));
      context.lineTo(screenX(v3.positionScreen), screenY(v3.positionScreen));
      context.closePath();
    }
    context.fill();
  }

  return {
    domElement: canvas,
    setSize(width, height) {
      canvas.width = Math.round(width * pixelRatio);
      canvas.height = Math.round(height * pixelRatio);
      frame = context.createImageData(canvas.width, canvas.height);
      depth = new Float32Array(canvas.width * canvas.height);
    },
    render(scene, camera) {
      frame.data.fill(0);
      depth.fill(Infinity);
      const {elements} = projector.projectScene(scene, camera, false, false);
      const lines = [];
      const overlay = [];
      for (const element of elements) {
        if (element instanceof RenderableFace) {
          if (element.material.depthTest) drawSurface(element);
          else overlay.push(element);
        } else if (element instanceof RenderableLine) {
          lines.push(element);
        }
      }
      context.putImageData(frame, 0, 0);
      const pixelsPerUnit = canvas.width * camera.zoom / (camera.right - camera.left);
      for (const line of lines) drawLine(line, pixelsPerUnit);
      drawOverlay(overlay);
    },
  };
}
