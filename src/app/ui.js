/**
 * TreeSong Studio Sidebar UI Builder
 * Zero external UI dependencies — clean collapsible dark sections, live numeric readouts,
 * LOD and high-poly switcher, PolyHaven/FreePBR bark picker, and realism/weathering controls.
 */
import { SPECIES_LIST } from '../core/species.js';
import { LOD_PRESETS, REALTIME_LOD_KEYS, HIGH_POLY_LOD_KEYS } from '../core/tree.js';

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k === 'html') node.innerHTML = v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
    else if (v !== null && v !== undefined) node.setAttribute(k, v);
  }
  for (const ch of [].concat(children)) {
    if (ch == null) continue;
    node.appendChild(typeof ch === 'string' ? document.createTextNode(ch) : ch);
  }
  return node;
}

export function buildSidebarUI(container, {
  state,
  getBarkOptions,
  onSpeciesChange,
  onSeedChange,
  onLodSelect,
  onBudgetChange,
  onParamChange,
  onBarkChange,
  onBarkFilesPicked,
  onLightChange,
  onRemixExport,
}) {
  container.innerHTML = '';
  const refs = {};

  function addSection(title, collapsed = false) {
    const body = el('div', { class: 'section-body' });
    const sec = el('section', { class: `section${collapsed ? ' collapsed' : ''}` }, [
      el('div', {
        class: 'section-head',
        text: title,
        onClick: () => sec.classList.toggle('collapsed'),
      }),
      body,
    ]);
    container.appendChild(sec);
    return body;
  }

  function addSlider(parent, { id, label, min, max, step, value, format = v => v.toFixed(2), onInput }) {
    const valSpan = el('span', { class: 'val', text: format(value) });
    const input = el('input', {
      type: 'range',
      min,
      max,
      step,
      value,
      onInput: () => {
        const num = Number(input.value);
        valSpan.textContent = format(num);
        onInput(num);
      },
    });
    const field = el('div', { class: 'field' }, [
      el('div', { class: 'field-row' }, [el('label', { text: label }), valSpan]),
      input,
    ]);
    parent.appendChild(field);
    refs[id] = {
      field,
      set(v) {
        input.value = v;
        valSpan.textContent = format(Number(v));
      },
    };
  }

  // =========================================================================
  // 1. Species & Seed
  // =========================================================================
  const secSpecies = addSection('Species & Seed');

  const spSelect = el('select', {
    onChange: () => onSpeciesChange(spSelect.value),
  }, SPECIES_LIST.map(sp => el('option', { value: sp.id, text: `${sp.name} (${sp.latin})` })));
  spSelect.value = state.speciesId;
  secSpecies.appendChild(el('div', { class: 'field' }, [
    el('label', { text: 'Temperate Deciduous Species' }),
    spSelect,
  ]));
  refs.species = { set: v => { spSelect.value = v; } };

  const seedInput = el('input', {
    type: 'number',
    value: state.params.seed,
    onChange: () => onSeedChange(Math.max(1, Math.floor(Number(seedInput.value) || 1))),
  });
  const randBtn = el('button', {
    class: 'btn small',
    text: 'Randomize',
    onClick: () => {
      const s = Math.floor(1000 + Math.random() * 98000);
      seedInput.value = s;
      onSeedChange(s);
    },
  });
  secSpecies.appendChild(el('div', { class: 'field' }, [
    el('label', { text: 'Growth Seed' }),
    el('div', { class: 'inline-group' }, [seedInput, randBtn]),
  ]));
  refs.seed = { set: v => { seedInput.value = v; } };

  // =========================================================================
  // 2. AAA Optimization & LOD Budget
  // =========================================================================
  const secLod = addSection('Optimization & LOD');

  const lodButtons = {};
  const lodRow = el('div', { class: 'seg-group' }, REALTIME_LOD_KEYS.map((key) => {
    const p = LOD_PRESETS[key];
    const btn = el('button', {
      class: `seg-btn${state.lod === key ? ' active' : ''}`,
      text: `${key.toUpperCase()} (${Math.round(p.targetTris / 1000)}k)`,
      onClick: () => onLodSelect(key),
    });
    lodButtons[key] = btn;
    return btn;
  }));
  secLod.appendChild(el('div', { class: 'field' }, [
    el('label', { text: 'LOD Preset (100% Opaque 3D Geometry)' }),
    lodRow,
  ]));
  const highPolyRow = el('div', { class: 'seg-group pair' }, HIGH_POLY_LOD_KEYS.map((key) => {
    const btn = el('button', {
      class: `seg-btn${state.lod === key ? ' active' : ''}`,
      text: LOD_PRESETS[key].label,
      onClick: () => {
        remixQuality.value = key;
        onLodSelect(key);
      },
    });
    lodButtons[key] = btn;
    return btn;
  }));
  secLod.appendChild(el('div', { class: 'field' }, [
    el('label', { text: 'High-Poly Preset (Close-ups)' }),
    highPolyRow,
    el('span', { class: 'hint', text: '0.7M to 4.3M triangles at 100% density. Slower to build, export and preview.' }),
  ]));
  refs.lod = {
    set(key) {
      for (const [k, btn] of Object.entries(lodButtons)) {
        btn.classList.toggle('active', k === key);
      }
      // High-poly presets set their own budget, tier and midrib shape.
      const display = HIGH_POLY_LOD_KEYS.includes(key) ? 'none' : '';
      for (const id of ['budget', 'leafTier', 'midribCrease']) refs[id].field.style.display = display;
    },
  };

  addSlider(secLod, {
    id: 'budget',
    label: 'Triangle Budget',
    min: 6000,
    max: 160000,
    step: 2000,
    value: state.targetTris,
    format: v => `${Math.round(v / 1000)}k tris`,
    onInput: v => onBudgetChange(v, state.leafTier),
  });

  const tierSelect = el('select', {
    onChange: () => onBudgetChange(state.targetTris, tierSelect.value),
  }, [
    el('option', { value: 'hero', text: 'Hero (3D V-Cupped Midribs / 5-Petal Sakura)' }),
    el('option', { value: 'mid', text: 'Mid (Sculpted Silhouettes)' }),
    el('option', { value: 'far', text: 'Far (Lean Silhouette Clusters)' }),
  ]);
  tierSelect.value = state.leafTier;
  const tierField = el('div', { class: 'field' }, [
    el('label', { text: 'Foliage Geometry Tier' }),
    tierSelect,
  ]);
  secLod.appendChild(tierField);
  refs.leafTier = { field: tierField, set: v => { tierSelect.value = v; } };

  const creaseSelect = el('select', {
    onChange: () => onParamChange('foliage.midribCrease', creaseSelect.value === 'on', false),
  }, [
    el('option', { value: 'off', text: 'Off (fold from shading only)' }),
    el('option', { value: 'on', text: 'On (hero leaves, more tris per leaf)' }),
  ]);
  creaseSelect.value = state.params.foliage.midribCrease ? 'on' : 'off';
  const creaseField = el('div', { class: 'field' }, [
    el('label', { text: 'Midrib Crease Geometry' }),
    creaseSelect,
  ]);
  secLod.appendChild(creaseField);
  refs.midribCrease = { field: creaseField, set: v => { creaseSelect.value = v ? 'on' : 'off'; } };

  // =========================================================================
  // 3. Architecture & Foliage
  // =========================================================================
  const secArch = addSection('Architecture & Foliage');

  addSlider(secArch, {
    id: 'height',
    label: 'Tree Height',
    min: 6,
    max: 24,
    step: 0.5,
    value: state.params.height,
    format: v => `${v.toFixed(1)} m`,
    onInput: v => onParamChange('height', v, true),
  });
  addSlider(secArch, {
    id: 'crownWidth',
    label: 'Crown Width Ratio',
    min: 0.35,
    max: 1.35,
    step: 0.02,
    value: state.params.crown.widthRatio,
    format: v => `${Math.round(v * 100)}%`,
    onInput: v => onParamChange('crown.widthRatio', v, true),
  });
  addSlider(secArch, {
    id: 'trunkRatio',
    label: 'Clear Trunk Ratio',
    min: 0.14,
    max: 0.55,
    step: 0.01,
    value: state.params.trunkRatio,
    format: v => `${Math.round(v * 100)}%`,
    onInput: v => onParamChange('trunkRatio', v, true),
  });
  addSlider(secArch, {
    id: 'twigBends',
    label: 'Crooked Twigs',
    min: 0,
    max: 1,
    step: 0.05,
    value: state.params.growth.twigBends,
    format: v => `${Math.round(v * 100)}%`,
    onInput: v => onParamChange('growth.twigBends', v, true),
  });
  addSlider(secArch, {
    id: 'fineTwigs',
    label: 'Fine Side Twigs',
    min: 0,
    max: 1,
    step: 0.05,
    value: state.params.growth.fineTwigs,
    format: v => `${Math.round(v * 100)}%`,
    onInput: v => onParamChange('growth.fineTwigs', v, true),
  });
  refs.fineTwigs.field.appendChild(
    el('span', { class: 'hint', text: 'Short bare twigs, best on a tree without leaves. LOD1, LOD2 and Lite leave them out.' }),
  );

  const leavesSelect = el('select', {
    onChange: () => onParamChange('foliage.leafless', leavesSelect.value === 'off', true),
  }, [
    el('option', { value: 'on', text: 'With leaves' }),
    el('option', { value: 'off', text: 'Bare tree (no leaves in the exports either)' }),
  ]);
  leavesSelect.value = state.params.foliage.leafless ? 'off' : 'on';
  secArch.appendChild(el('div', { class: 'field' }, [
    el('label', { text: 'Leaves' }),
    leavesSelect,
  ]));
  refs.leafless = { set: v => { leavesSelect.value = v ? 'off' : 'on'; } };

  addSlider(secArch, {
    id: 'autumnMix',
    label: 'Autumn Foliage Mix',
    min: 0,
    max: 1,
    step: 0.02,
    value: state.params.foliage.autumnMix,
    format: v => `${Math.round(v * 100)}%`,
    onInput: v => onParamChange('foliage.autumnMix', v, false),
  });
  addSlider(secArch, {
    id: 'leafSize',
    label: 'Leaf / Blossom Size',
    min: 0.08,
    max: 0.42,
    step: 0.005,
    value: state.params.foliage.leafSize,
    format: v => `${(v * 100).toFixed(1)} cm`,
    onInput: v => onParamChange('foliage.leafSize', v, false),
  });
  addSlider(secArch, {
    id: 'leafDensity',
    label: 'Leaf Density',
    min: 0.5,
    max: 2.5,
    step: 0.05,
    value: state.params.foliage.density,
    format: v => `${Math.round(v * 100)}%`,
    onInput: v => onParamChange('foliage.density', v, true),
  });
  refs.leafDensity.field.appendChild(
    el('span', { class: 'hint', text: 'Low triangle budgets thin the added leaves out again.' }),
  );
  addSlider(secArch, {
    id: 'leafDamage',
    label: 'Leaf Wear & Bitten Edges',
    min: 0,
    max: 0.65,
    step: 0.02,
    value: state.params.foliage.damage,
    format: v => `${Math.round(v * 100)}%`,
    onInput: v => onParamChange('foliage.damage', v, false),
  });

  // =========================================================================
  // 4. Bark, Organic Damage & Weathering
  // =========================================================================
  const secBark = addSection('Bark, Damage & Weathering');

  const barkSelect = el('select', {
    onChange: () => onBarkChange(barkSelect.value),
  });
  function populateBarkOptions(selectedId) {
    barkSelect.innerHTML = '';
    for (const opt of getBarkOptions()) {
      barkSelect.appendChild(el('option', { value: opt.id, text: opt.label }));
    }
    barkSelect.value = selectedId;
  }
  populateBarkOptions(state.params.bark.preset);
  secBark.appendChild(el('div', { class: 'field' }, [
    el('label', { text: 'Bark PBR Map Set' }),
    barkSelect,
  ]));
  refs.barkPreset = { set: v => populateBarkOptions(v) };

  const barkFileInput = el('input', {
    type: 'file',
    accept: '.jpg,.jpeg,.png,.webp',
    multiple: true,
    hidden: true,
    onChange: () => {
      if (barkFileInput.files?.length) {
        onBarkFilesPicked(barkFileInput.files);
        barkFileInput.value = '';
      }
    },
  });
  const barkDropBtn = el('label', { class: 'bark-drop' }, [
    el('strong', { text: '+ Load PolyHaven / FreePBR Bark Maps' }),
    el('span', { text: 'Click to select files or drag & drop anywhere' }),
    barkFileInput,
  ]);
  secBark.appendChild(barkDropBtn);

  addSlider(secBark, {
    id: 'barkDamage',
    label: 'Peeled Bark Wounds & Chips',
    min: 0,
    max: 1,
    step: 0.02,
    value: state.params.bark.damage,
    format: v => `${Math.round(v * 100)}%`,
    onInput: v => onParamChange('bark.damage', v, false),
  });
  addSlider(secBark, {
    id: 'barkBurls',
    label: '3D Burls & Healed Knot Eyes',
    min: 0,
    max: 1,
    step: 0.02,
    value: state.params.bark.burls,
    format: v => `${Math.round(v * 100)}%`,
    onInput: v => onParamChange('bark.burls', v, false),
  });
  addSlider(secBark, {
    id: 'barkWeathering',
    label: 'Bark Weathering & Crotch Runoff',
    min: 0,
    max: 1,
    step: 0.02,
    value: state.params.bark.weathering,
    format: v => `${Math.round(v * 100)}%`,
    onInput: v => onParamChange('bark.weathering', v, false),
  });
  addSlider(secBark, {
    id: 'barkMoss',
    label: 'North-Side Olive Moss',
    min: 0,
    max: 1,
    step: 0.02,
    value: state.params.bark.moss,
    format: v => `${Math.round(v * 100)}%`,
    onInput: v => onParamChange('bark.moss', v, false),
  });
  addSlider(secBark, {
    id: 'barkLichen',
    label: 'Chartreuse & Silver Lichen',
    min: 0,
    max: 1,
    step: 0.02,
    value: state.params.bark.lichen,
    format: v => `${Math.round(v * 100)}%`,
    onInput: v => onParamChange('bark.lichen', v, false),
  });
  addSlider(secBark, {
    id: 'deadSnags',
    label: 'Dead Lower Snags',
    min: 0,
    max: 1,
    step: 0.05,
    value: state.params.bark.deadSnags,
    format: v => `${Math.round(v * 100)}%`,
    onInput: v => onParamChange('bark.deadSnags', v, true),
  });

  // =========================================================================
  // 5. RTX Remix Export
  // =========================================================================
  const secRemix = addSection('RTX Remix Export');
  const remixSelect = (label, options, value) => {
    const select = el('select', {}, options.map(([v, text]) => el('option', { value: v, text })));
    select.value = value;
    secRemix.appendChild(el('div', { class: 'field' }, [el('label', { text: label }), select]));
    return select;
  };
  const remixQuality = remixSelect('Quality', [
    ['ultra', 'Ultra (1.8M to 4.3M tris)'],
    ['high', 'High Poly (0.7M to 1.7M tris)'],
    ['hero', 'Hero (75k to 265k tris)'],
    ['lite', 'Lite (60k to 220k tris)'],
  ], 'hero');
  const remixUpAxis = remixSelect('Up Axis', [['Y', 'Y up'], ['Z', 'Z up']], 'Y');
  const remixUnits = remixSelect('Units', [['m', 'Meters'], ['cm', 'Centimeters'], ['in', 'Inches']], 'm');
  const remixHash = el('input', {
    type: 'text',
    placeholder: 'e.g. 0123456789ABCDEF',
    spellcheck: 'false',
    autocomplete: 'off',
  });
  secRemix.appendChild(el('div', { class: 'field' }, [
    el('label', { text: 'Anchor Mesh Hash (optional)' }),
    remixHash,
    el('span', { class: 'hint', text: 'From the Remix toolkit or dev menu; leave empty to export just the asset.' }),
  ]));
  const remixBtn = el('button', {
    class: 'btn primary',
    text: 'Export Remix Mod (.zip)',
    onClick: async () => {
      remixBtn.disabled = true;
      try {
        await onRemixExport?.({
          quality: remixQuality.value,
          upAxis: remixUpAxis.value,
          units: remixUnits.value,
          anchorHash: remixHash.value.trim(),
        });
      } finally {
        remixBtn.disabled = false;
      }
    },
  });
  secRemix.appendChild(el('div', { class: 'field' }, [remixBtn]));

  // =========================================================================
  // 6. Studio Lighting
  // =========================================================================
  const secLight = addSection('Studio Lighting', true);
  addSlider(secLight, {
    id: 'sunElev',
    label: 'Sun Elevation',
    min: 8,
    max: 80,
    step: 1,
    value: state.sunElevation,
    format: v => `${Math.round(v)}°`,
    onInput: v => onLightChange({ elevation: v }),
  });
  addSlider(secLight, {
    id: 'sunAzim',
    label: 'Sun Azimuth',
    min: -180,
    max: 180,
    step: 2,
    value: state.sunAzimuth,
    format: v => `${Math.round(v)}°`,
    onInput: v => onLightChange({ azimuth: v }),
  });

  return {
    syncFromState(s) {
      refs.species.set(s.speciesId);
      refs.seed.set(s.params.seed);
      refs.lod.set(s.lod);
      refs.budget.set(s.targetTris);
      refs.leafTier.set(s.leafTier);
      refs.height.set(s.params.height);
      refs.crownWidth.set(s.params.crown.widthRatio);
      refs.trunkRatio.set(s.params.trunkRatio);
      refs.twigBends.set(s.params.growth.twigBends);
      refs.fineTwigs.set(s.params.growth.fineTwigs);
      refs.leafless.set(Boolean(s.params.foliage.leafless));
      refs.autumnMix.set(s.params.foliage.autumnMix);
      refs.leafSize.set(s.params.foliage.leafSize);
      refs.leafDensity.set(s.params.foliage.density);
      refs.leafDamage.set(s.params.foliage.damage);
      refs.midribCrease.set(Boolean(s.params.foliage.midribCrease));
      refs.barkPreset.set(s.params.bark.preset);
      refs.barkDamage.set(s.params.bark.damage);
      refs.barkBurls.set(s.params.bark.burls);
      refs.barkWeathering.set(s.params.bark.weathering);
      refs.barkMoss.set(s.params.bark.moss);
      refs.barkLichen.set(s.params.bark.lichen);
      refs.deadSnags.set(s.params.bark.deadSnags);
    },
  };
}
