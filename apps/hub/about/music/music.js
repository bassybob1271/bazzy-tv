// Bazzy Music About page: the "where the money goes" calculator and the feature tabs.
(() => {
  // Same math as the Bazzy Music API: 3% + 7% fees off the top, creators keep 80% of the rest;
  // the publishing share comes out of the creator share first, the master side is the remainder.
  const $ = (id) => document.getElementById(id);
  const money = (credits) => {
    const usd = credits / 100;
    const opts = usd >= 1000 ? { maximumFractionDigits: 0 } : usd < 1 ? { minimumFractionDigits: 3, maximumFractionDigits: 3 } : { minimumFractionDigits: 2, maximumFractionDigits: 2 };
    return '$' + usd.toLocaleString('en-US', opts);
  };
  const cents = (c) => (Number.isInteger(c) ? c : c.toFixed(1)) + '¢';
  const inputs = ['listens', 'price', 'people', 'pub'].map($);
  function update() {
    if (inputs.some((i) => !i)) return;
    const listens = +$('listens').value, price = +$('price').value, people = +$('people').value, pub = +$('pub').value / 100;
    const spend = listens * price;
    const fees = spend * 0.10;
    const creators = (spend - fees) * 0.80;
    const bazzy = spend - fees - creators;
    const pubSide = creators * pub;
    const master = creators - pubSide;
    $('o-listens').textContent = listens.toLocaleString('en-US');
    $('o-price').textContent = cents(price);
    $('o-people').textContent = people;
    $('o-pub').textContent = Math.round(pub * 100) + '%';
    $('r-spend').textContent = money(spend);
    $('r-fees').textContent = money(fees);
    $('r-bazzy').textContent = money(bazzy);
    $('r-creators').textContent = money(creators);
    $('r-pub').textContent = money(pubSide);
    $('r-master').textContent = money(master);
    $('l-each').textContent = people === 1 ? 'The artist (no split)' : `Each of ${people} people`;
    $('r-each').textContent = money(master / people);
    const w = (x) => (spend ? (x / spend) * 100 : 0).toFixed(2) + '%';
    $('b-fees').style.width = w(fees);
    $('b-bazzy').style.width = w(bazzy);
    $('b-pub').style.width = w(pubSide);
    $('b-master').style.width = w(master);
  }
  inputs.forEach((i) => i && i.addEventListener('input', update));
  update();

  // Tabs (WAI-ARIA tabs pattern: arrow keys move between tabs, Home/End jump to the ends).
  const tabs = [...document.querySelectorAll('.tabs [role="tab"]')];
  function select(tab, focus) {
    for (const t of tabs) {
      const on = t === tab;
      t.setAttribute('aria-selected', on);
      t.tabIndex = on ? 0 : -1;
      $(t.getAttribute('aria-controls')).hidden = !on;
    }
    if (focus) tab.focus();
    tab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  tabs.forEach((t, i) => {
    t.addEventListener('click', () => select(t));
    t.addEventListener('keydown', (e) => {
      const n = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
      if (n === undefined) return;
      e.preventDefault();
      select(tabs[(n + tabs.length) % tabs.length], true);
    });
  });
  // A link like /about/music/#vip opens that tab.
  const fromHash = tabs.find((t) => '#' + t.id.slice(2) === location.hash);
  if (fromHash) select(fromHash);
})();
