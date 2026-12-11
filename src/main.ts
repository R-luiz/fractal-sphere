import './ui/style.css';
import { createRenderer, type Renderer } from './render/renderer';
import { Store } from './state';
import { attachInput } from './ui/input';
import { mountPanel } from './ui/panel';

/** Replaces the view with a readable explanation when the GPU renderer cannot start. */
function showStartupError(error: unknown): void {
  const box = document.createElement('div');
  box.className = 'fatal';
  box.setAttribute('role', 'alert');
  const title = document.createElement('h1');
  title.textContent = 'Impossible d’afficher la fractale';
  const text = document.createElement('p');
  text.textContent =
    'Cette page calcule la fractale sur la carte graphique avec WebGL2, que ce navigateur ou cet appareil ne fournit pas ' +
    '(ou a désactivé). Essayez une version récente de Firefox, Chrome, Edge ou Safari, et vérifiez que l’accélération ' +
    'matérielle est activée dans les réglages du navigateur.';
  const detail = document.createElement('p');
  detail.className = 'fatal-detail';
  detail.textContent = `Détail : ${error instanceof Error ? error.message : String(error)}`;
  box.append(title, text, detail);
  document.body.append(box);
}

function start(): void {
  const canvas = document.getElementById('view');
  if (!(canvas instanceof HTMLCanvasElement)) throw new Error('index.html must contain <canvas id="view">');
  const store = new Store();
  let renderer: Renderer;
  try {
    renderer = createRenderer(canvas, store);
  } catch (error) {
    canvas.remove();
    showStartupError(error);
    return;
  }
  mountPanel(document.body, store, renderer);
  attachInput(canvas, store);
}

start();
