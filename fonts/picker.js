const list = document.querySelector('#list');
const search = document.querySelector('#search');
const message = document.querySelector('#message');

function filter() {
  const wanted = search.value.trim().toLowerCase();
  let shown = 0;
  for (const row of list.querySelectorAll('button')) {
    row.hidden = !row.dataset.family.toLowerCase().includes(wanted);
    if (!row.hidden) shown++;
  }
  message.textContent = 'No fonts match your search.';
  message.hidden = shown > 0;
}

function select(family) {
  for (const row of list.querySelectorAll('button')) {
    row.setAttribute('aria-pressed', String(row.dataset.family === family));
  }
}

function text(className, content) {
  const span = document.createElement('span');
  span.className = className;
  span.textContent = content;
  return span;
}

// Called by the main process once the window has loaded
async function showFonts() {
  let families;
  try {
    const fonts = await window.queryLocalFonts();
    families = [...new Set(fonts.map(font => font.family))]
      .filter(name => !name.startsWith('.')) // macOS internal fonts
      .sort((a, b) => a.localeCompare(b));
  } catch (e) {
    message.textContent = 'Could not read the installed fonts: ' + e.message;
    return 0;
  }

  const current = await window.fontPicker.current();
  list.append(...families.map(family => {
    const row = document.createElement('button');
    row.type = 'button';
    row.dataset.family = family;
    const sample = text('sample', family);
    sample.style.fontFamily = JSON.stringify(family);
    row.append(sample, text('name', family)); // the name stays readable for symbol fonts
    row.addEventListener('click', () => {
      window.fontPicker.choose(family);
      select(family);
    });
    return row;
  }));

  select(current);
  filter();
  list.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'center' });
  return families.length;
}

search.addEventListener('input', filter);
