// Animated background: carrots and wands drift up, sparkles twinkle, and Bunz hops by now and then.
const SPRITES = {
  carrot: `<svg viewBox="0 0 40 80" aria-hidden="true">
    <path d="M20 24 C14 14 9 9 11 3 C16 7 19 13 20 20 Z" fill="#43a047"/>
    <path d="M20 24 C26 14 31 9 29 3 C24 7 21 13 20 20 Z" fill="#66bb6a"/>
    <path d="M20 24 C19 14 20 6 20 0 C22 7 22 15 20 24 Z" fill="#2e7d32"/>
    <path d="M7 26 Q20 19 33 26 L21.5 77 Q20 80 18.5 77 Z" fill="#f5892b"/>
    <path d="M12 36 h6 M22 46 h7 M13 55 h5 M21 64 h4" stroke="#d96d14" stroke-width="2" stroke-linecap="round"/>
  </svg>`,
  wand: `<svg viewBox="0 0 60 60" aria-hidden="true">
    <line x1="8" y1="52" x2="38" y2="22" stroke="#3d1a5b" stroke-width="5" stroke-linecap="round"/>
    <line x1="34" y1="26" x2="38" y2="22" stroke="#f3e8ff" stroke-width="5" stroke-linecap="round"/>
    <path d="M46 4 L48.5 11.5 L56 14 L48.5 16.5 L46 24 L43.5 16.5 L36 14 L43.5 11.5 Z" fill="#ffc94d"/>
    <circle cx="54" cy="26" r="1.8" fill="#b388ff"/><circle cx="30" cy="8" r="1.4" fill="#b388ff"/>
  </svg>`,
  sparkle: `<svg viewBox="0 0 24 24" aria-hidden="true">
    <path d="M12 0 L14.5 9.5 L24 12 L14.5 14.5 L12 24 L9.5 14.5 L0 12 L9.5 9.5 Z" fill="#ffc94d"/>
  </svg>`,
};

const rand = (min, max) => min + Math.random() * (max - min);

function sprite({ kind, className, style }) {
  const node = document.createElement('div');
  node.className = `bunz-item ${className}`;
  node.innerHTML = SPRITES[kind];
  Object.assign(node.style, style);
  return node;
}

function floater({ kind }) {
  const duration = rand(22, 44);
  return sprite({
    kind,
    className: `float ${kind}`,
    style: {
      left: `${rand(0, 96)}vw`,
      width: `${kind === 'carrot' ? rand(22, 38) : rand(34, 54)}px`,
      animationDuration: `${duration}s, ${rand(4, 8)}s`,
      // Negative delay starts each one partway through, so the screen is full on load.
      animationDelay: `${-rand(0, duration)}s, ${-rand(0, 8)}s`,
      '--spin': `${rand(-200, 200)}deg`,
      '--rest-top': `${rand(4, 90)}vh`,
      '--sway': `${rand(20, 60)}px`,
    },
  });
}

function twinkle() {
  return sprite({
    kind: 'sparkle',
    className: 'twinkle',
    style: {
      left: `${rand(0, 98)}vw`,
      top: `${rand(0, 96)}vh`,
      width: `${rand(10, 22)}px`,
      animationDuration: `${rand(2.5, 5)}s`,
      animationDelay: `${-rand(0, 5)}s`,
    },
  });
}

function burst({ x, y, layer }) {
  for (let i = 0; i < 10; i++) {
    const angle = (i / 10) * Math.PI * 2;
    const dist = rand(40, 90);
    const node = sprite({
      kind: i % 3 === 0 ? 'carrot' : 'sparkle',
      className: 'burst',
      style: {
        left: `${x}px`,
        top: `${y}px`,
        width: `${i % 3 === 0 ? 16 : rand(10, 18)}px`,
        '--dx': `${Math.cos(angle) * dist}px`,
        '--dy': `${Math.sin(angle) * dist}px`,
      },
    });
    layer.append(node);
    node.addEventListener('animationend', () => node.remove());
  }
}

function hopper({ layer }) {
  const bunny = document.createElement('button');
  bunny.type = 'button';
  bunny.className = 'bunz-hopper';
  bunny.title = 'Boop';
  bunny.setAttribute('aria-label', 'Bunz');
  bunny.innerHTML = '<img src="icon-192.png" alt="" draggable="false" />';
  bunny.addEventListener('click', (e) => {
    const rect = bunny.getBoundingClientRect();
    burst({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 3, layer });
    e.stopPropagation();
  });
  return bunny;
}

export function startBunz() {
  const layer = document.createElement('div');
  layer.id = 'bunz';
  layer.setAttribute('aria-hidden', 'true');
  for (let i = 0; i < 9; i++) layer.append(floater({ kind: 'carrot' }));
  for (let i = 0; i < 7; i++) layer.append(floater({ kind: 'wand' }));
  for (let i = 0; i < 22; i++) layer.append(twinkle());
  document.body.prepend(layer);
  // The hopper sits outside the aria-hidden layer so it can be clicked.
  document.body.append(hopper({ layer }));
}

export function setBunzEnabled(enabled) {
  document.documentElement.toggleAttribute('data-bunz-off', !enabled);
}
