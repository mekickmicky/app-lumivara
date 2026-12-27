'use strict';

// The game's own bag and storage filters hide pieces from the page scripts. These helpers run inside the game page: they clear
// the filters before pieces are looked for and put the player's own values back afterwards. "all" is the game's "no filter".
// Passed into a page script as source: `(${gameWindowFilters.toString()})()`.
function gameWindowFilters() {
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const byId = (id) => document.getElementById(id);
  const setSelect = (id, value) => { const field = byId(id); if (!field || field.value === value) return; field.value = value; field.dispatchEvent(new Event('change', { bubbles: true })); };
  const setSearch = (id, value) => { const field = byId(id); if (!field || field.value === value) return; field.value = value; field.dispatchEvent(new Event('input', { bubbles: true })); };
  const press = (root, attribute, value) => root?.querySelector(`button[${attribute}="${CSS.escape(value)}"]`)?.click();
  // One window's plain filters. kind is the dataset name of the "piece type" buttons, which differs between the two windows.
  const plainFilters = (windowId, prefix, selects, kind) => ({
    clear() {
      const root = byId(windowId);
      const saved = { search: byId(`${prefix}-search`)?.value || '', kind: root?.dataset[kind] || 'all', selects: {} };
      for (const name of selects) {
        saved.selects[name] = root?.dataset[name] || byId(`${prefix}-${name}`)?.value || 'all';
        if (saved.selects[name] !== 'all') setSelect(`${prefix}-${name}`, 'all');
      }
      if (saved.kind !== 'all') press(root, 'data-gear-type', 'all');
      setSearch(`${prefix}-search`, '');
      return saved;
    },
    restore(saved) {
      for (const name of selects) if (saved.selects[name] !== 'all') setSelect(`${prefix}-${name}`, saved.selects[name]);
      if (saved.kind !== 'all') press(byId(windowId), 'data-gear-type', saved.kind);
      setSearch(`${prefix}-search`, saved.search);
    },
  });
  const bag = plainFilters('inventory-window', 'bag', ['tier', 'set', 'stat'], 'gearType');
  const storagePlain = plainFilters('storage-window', 'storage', ['tier', 'set'], 'type');
  const ruleInputs = () => [...(byId('storage-stat-rules')?.querySelectorAll('input[data-stat]') || [])];
  const storage = {
    async clear() {
      const root = byId('storage-window');
      const saved = { tab: root.dataset.tab || 'all', rules: ruleInputs().map((input) => ({ stat: input.dataset.stat, min: input.value })) };
      if (saved.tab !== 'equipment') { press(root, 'data-tab', 'equipment'); await pause(150); }
      saved.plain = storagePlain.clear();
      for (let i = 0; i < 20 && ruleInputs().length; i += 1) {
        const rules = byId('storage-stat-rules');
        (rules.querySelector('button:not([data-remove])') || rules.querySelector('button'))?.click();
        await pause(60);
      }
      await pause(200);
      const clear = root.dataset.tab === 'equipment' && ['tier', 'set', 'type'].every((name) => (root.dataset[name] || 'all') === 'all') && !ruleInputs().length && !byId('storage-search')?.value;
      return { saved, clear };
    },
    async restore(saved) {
      for (const { stat, min } of saved.rules) {
        setSelect('storage-stat', stat); await pause(60);
        const input = ruleInputs().find((entry) => entry.dataset.stat === stat);
        if (input && min) { input.value = min; input.dispatchEvent(new Event('input', { bubbles: true })); await pause(220); } // the game waits 140 ms before it takes the number
      }
      storagePlain.restore(saved.plain);
      const root = byId('storage-window');
      if (saved.tab !== root.dataset.tab) press(root, 'data-tab', saved.tab);
    },
  };
  return { bag, storage };
}

module.exports = { gameWindowFilters };
