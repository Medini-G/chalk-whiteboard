const canvas = document.getElementById('board');
const ctx = canvas.getContext('2d');
const channel = new BroadcastChannel('chalkboard');

const STORAGE_KEY = 'chalkboard-strokes';
const PRESENCE_TTL = 8000;

const myId = crypto.randomUUID();
const presenceColors = ['#ff8a7a', '#8ad1ff', '#c9f27a', '#ffd66b', '#d9a8ff', '#fefaf0'];
const myPresenceColor = presenceColors[Math.floor(Math.random() * presenceColors.length)];

let strokes = [];
let currentStroke = null;
let drawing = false;
let activeColor = '#fefaf0';
let brushSize = 6;
let erasing = false;

const peers = new Map();

function resizeCanvas() {
  const rect = canvas.parentElement.getBoundingClientRect();
  const ratio = window.devicePixelRatio || 1;
  canvas.width = rect.width * ratio;
  canvas.height = rect.height * ratio;
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  redrawAll();
}
window.addEventListener('resize', resizeCanvas);

function loadFromStorage() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    strokes = raw ? JSON.parse(raw) : [];
  } catch {
    strokes = [];
  }
}

function saveToStorage() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(strokes));
}

function redrawAll() {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  strokes.forEach(drawStroke);
}

function drawStroke(stroke) {
  if (stroke.points.length < 2) return;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.strokeStyle = stroke.erase ? '#33423a' : stroke.color;
  ctx.lineWidth = stroke.erase ? stroke.size * 3 : stroke.size;
  ctx.beginPath();
  const pts = stroke.points;
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
  ctx.stroke();
}

function drawSegment(color, size, erase, x0, y0, x1, y1) {
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.strokeStyle = erase ? '#33423a' : color;
  ctx.lineWidth = erase ? size * 3 : size;
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.stroke();
}

function getPos(e) {
  const rect = canvas.getBoundingClientRect();
  const point = e.touches ? e.touches[0] : e;
  return { x: point.clientX - rect.left, y: point.clientY - rect.top };
}

function startStroke(e) {
  drawing = true;
  const { x, y } = getPos(e);
  currentStroke = {
    id: crypto.randomUUID(),
    color: activeColor,
    size: brushSize,
    erase: erasing,
    points: [{ x, y }],
  };
}

function extendStroke(e) {
  if (!drawing || !currentStroke) return;
  const { x, y } = getPos(e);
  const prev = currentStroke.points[currentStroke.points.length - 1];
  currentStroke.points.push({ x, y });
  drawSegment(currentStroke.color, currentStroke.size, currentStroke.erase, prev.x, prev.y, x, y);

  channel.postMessage({
    type: 'segment',
    strokeId: currentStroke.id,
    color: currentStroke.color,
    size: currentStroke.size,
    erase: currentStroke.erase,
    x0: prev.x, y0: prev.y, x1: x, y1: y,
  });
}

function endStroke() {
  if (!drawing || !currentStroke) return;
  drawing = false;
  if (currentStroke.points.length > 1) {
    strokes.push(currentStroke);
    saveToStorage();
    channel.postMessage({ type: 'stroke-end', stroke: currentStroke });
  }
  currentStroke = null;
}

canvas.addEventListener('mousedown', startStroke);
canvas.addEventListener('mousemove', extendStroke);
window.addEventListener('mouseup', endStroke);

canvas.addEventListener('touchstart', (e) => { e.preventDefault(); startStroke(e); }, { passive: false });
canvas.addEventListener('touchmove', (e) => { e.preventDefault(); extendStroke(e); }, { passive: false });
canvas.addEventListener('touchend', endStroke);

const colorButtons = document.querySelectorAll('.chalk');
colorButtons.forEach((btn) => {
  btn.addEventListener('click', () => {
    activeColor = btn.dataset.color;
    erasing = false;
    colorButtons.forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById('eraserBtn').classList.remove('active');
  });
});
colorButtons[0].classList.add('active');

document.getElementById('size').addEventListener('input', (e) => {
  brushSize = Number(e.target.value);
});

document.getElementById('eraserBtn').addEventListener('click', (e) => {
  erasing = !erasing;
  e.target.classList.toggle('active', erasing);
});

document.getElementById('undoBtn').addEventListener('click', () => {
  if (!strokes.length) return;
  const removed = strokes.pop();
  saveToStorage();
  redrawAll();
  channel.postMessage({ type: 'undo', strokeId: removed.id });
});

document.getElementById('clearBtn').addEventListener('click', () => {
  strokes = [];
  saveToStorage();
  redrawAll();
  channel.postMessage({ type: 'clear' });
});

channel.onmessage = (event) => {
  const msg = event.data;
  switch (msg.type) {
    case 'segment':
      drawSegment(msg.color, msg.size, msg.erase, msg.x0, msg.y0, msg.x1, msg.y1);
      break;
    case 'stroke-end':
      strokes.push(msg.stroke);
      saveToStorage();
      break;
    case 'undo':
      strokes = strokes.filter((s) => s.id !== msg.strokeId);
      saveToStorage();
      redrawAll();
      break;
       case 'redo':
      strokes.push(msg.stroke);
      redoStack = redoStack.filter((s) => s.id !== msg.stroke.id);
      saveToStorage();
      redrawAll();
      break;
    case 'redo-clear':
      redoStack = [];
      break;
    case 'clear':
      strokes = [];
      saveToStorage();
      redrawAll();
      break;
    case 'join':
      peers.set(msg.id, { color: msg.color, lastSeen: Date.now() });
      channel.postMessage({ type: 'here', id: myId, color: myPresenceColor });
      renderPresence();
      break;
    case 'here':
    case 'ping':
      peers.set(msg.id, { color: msg.color, lastSeen: Date.now() });
      renderPresence();
      break;
    case 'leave':
      peers.delete(msg.id);
      renderPresence();
      break;
  }
};

function renderPresence() {
  const dotsEl = document.getElementById('presenceDots');
  dotsEl.innerHTML = '';

  const self = document.createElement('div');
  self.className = 'presence-dot self';
  self.style.background = myPresenceColor;
  self.title = 'You';
  dotsEl.appendChild(self);

  for (const [id, info] of peers) {
    const dot = document.createElement('div');
    dot.className = 'presence-dot';
    dot.style.background = info.color;
    dot.title = 'Another tab';
    dotsEl.appendChild(dot);
  }
}

function prunePeers() {
  const now = Date.now();
  let changed = false;
  for (const [id, info] of peers) {
    if (now - info.lastSeen > PRESENCE_TTL) {
      peers.delete(id);
      changed = true;
    }
  }
  if (changed) renderPresence();
}

channel.postMessage({ type: 'join', id: myId, color: myPresenceColor });
setInterval(() => channel.postMessage({ type: 'ping', id: myId, color: myPresenceColor }), 3000);
setInterval(prunePeers, 2000);
window.addEventListener('beforeunload', () => {
  channel.postMessage({ type: 'leave', id: myId });
});

loadFromStorage();
resizeCanvas();
renderPresence();