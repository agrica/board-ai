// Drag strip of a widget window. Its webview (label strip-*) is the only one with a capability
// (capabilities/widget-strip.json): it may move and close its own window and read or change that widget's
// background style and surface opacity (commands in src/app.rs, saved in widgets.json), nothing more.
const { invoke } = window.__TAURI__.core;
const win = window.__TAURI__.window.getCurrentWindow();

const STYLES = {
  opaque: { glyph: '◼', name: 'opaque' },
  translucent: { glyph: '◩', name: 'translucide' },
  transparent: { glyph: '◻', name: 'transparent' },
};
const ORDER = ['opaque', 'translucent', 'transparent'];

const styleButton = document.getElementById('style');
const alphaGroup = document.getElementById('alpha-group');
const alphaOutput = document.getElementById('alpha');
const less = document.getElementById('less');
const more = document.getElementById('more');

function show(look) {
  const style = STYLES[look.style] ? look.style : 'opaque';
  const next = STYLES[ORDER[(ORDER.indexOf(style) + 1) % ORDER.length]].name;
  document.documentElement.dataset.style = style;
  styleButton.textContent = STYLES[style].glyph;
  styleButton.title = `Fond : ${STYLES[style].name} (cliquer pour passer en ${next})`;
  styleButton.setAttribute('aria-label', `Fond : ${STYLES[style].name}`);
  alphaGroup.hidden = style === 'opaque';
  alphaOutput.value = `${look.alpha} %`;
  alphaOutput.title = `Opacité de la surface de la carte : ${look.alpha} %`;
  less.disabled = look.alpha <= 0;
  more.disabled = look.alpha >= 100;
}

// The app calls it (Webview::eval) when the look changes from the tray menu.
window.showLook = show;

function run(command, args) {
  invoke(command, args).then(show, (error) => console.error(command, error));
}

document.getElementById('drag').addEventListener('mousedown', (event) => {
  if (event.button === 0) win.startDragging();
});
document.getElementById('close').addEventListener('click', () => win.close());
styleButton.addEventListener('click', () => run('cycle_widget_style'));
less.addEventListener('click', () => run('step_widget_alpha', { steps: -1 }));
more.addEventListener('click', () => run('step_widget_alpha', { steps: 1 }));
// The mouse wheel over the strip also changes the opacity, by one step per notch.
document.body.addEventListener(
  'wheel',
  (event) => {
    if (alphaGroup.hidden || event.deltaY === 0) return;
    event.preventDefault();
    run('step_widget_alpha', { steps: event.deltaY < 0 ? 1 : -1 });
  },
  { passive: false },
);
run('widget_look');
