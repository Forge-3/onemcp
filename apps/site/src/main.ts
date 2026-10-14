import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import './site.css';

// Mobile menu: the toggle shows the nav below 960 px; picking a link closes it again.
const toggle = document.querySelector<HTMLButtonElement>('[data-nav-toggle]');
const menu = document.getElementById('nav-menu');
if (toggle && menu) {
  const setOpen = (open: boolean) => {
    menu.classList.toggle('open', open);
    toggle.setAttribute('aria-expanded', String(open));
  };
  toggle.addEventListener('click', () => setOpen(!menu.classList.contains('open')));
  menu.addEventListener('click', (e) => {
    if ((e.target as HTMLElement).closest('a')) setOpen(false);
  });
}

// Catalog category filter.
const filters = document.querySelectorAll<HTMLButtonElement>('[data-filter]');
const cards = document.querySelectorAll<HTMLElement>('.cards [data-cat]');
for (const button of filters) {
  button.addEventListener('click', () => {
    const cat = button.dataset.filter;
    for (const b of filters) b.setAttribute('aria-pressed', String(b === button));
    for (const card of cards) card.hidden = cat !== 'all' && card.dataset.cat !== cat;
  });
}
