import {
  addTrack, validTrackId, trackLaMidi, reflowTrackRegister,
  LA_CANDIDATES, canSetTrackCentralLa, setTrackCentralLa
} from '../core/score.js?v=225';
import { layoutInfo, octaveName } from '../core/geometry.js?v=225';
import { SOUND_NAMES, soundLabel } from '../midi/audio.js?v=225';

// Mixer flottant : une seule grille, une seule tête. Il ne possède aucun son
// et ne duplique aucun calque ; il pilote seulement les pistes visibles, la
// piste active, M/S et la bibliothèque d'échantillons utilisée par la piste.
export function createMixer({ svg, score, editor, sequencer, audio = null, onChange = () => {} }) {
  const toolbar = document.querySelector('.toolbar') ?? document.body;
  const host = svg.closest('main') ?? svg.parentNode ?? document.body;

  const toggle = document.createElement('button');
  toggle.id = 'mixer-toggle';
  toggle.type = 'button';
  toggle.textContent = '≡';
  toggle.title = 'Mixer des pistes';
  if (document.getElementById('page-prev')) {
    toolbar.insertBefore(toggle, document.getElementById('page-prev'));
  } else {
    toolbar.appendChild(toggle);
  }

  const el = document.createElement('div');
  el.className = 'mixer-panel';
  el.hidden = true;
  host.appendChild(el);

  el.innerHTML = `
    <div class="mixer-head">
      <strong>Mixer</strong>
      <div class="mixer-modes" role="group" aria-label="Vue des pistes">
        <button type="button" data-mode="score">Score</button>
        <button type="button" data-mode="part">Partie</button>
        <button type="button" data-mode="group">Groupe</button>
      </div>
    </div>
    <div class="mixer-tracks"></div>
    <div class="mixer-actions">
      <button type="button" data-action="add">+ Piste</button>
      <button type="button" data-action="close">Fermer</button>
    </div>`;

  const list = el.querySelector('.mixer-tracks');
  let mode = 'score';
  let visibleIds = score.tracks.map(t => t.id);

  function allIds() {
    return (score.tracks ?? []).map(t => t.id);
  }

  function activeId() {
    return validTrackId(score, score.activeTrackId ?? 1);
  }

  function ensureVisible() {
    const ids = allIds();
    visibleIds = ids.filter(id => visibleIds.includes(id));
    if (!visibleIds.length) visibleIds = ids.length ? [ids[0]] : [];
    // La piste active peut être masquée. En mode Partie, on retombe sur une
    // piste visible plutôt que de forcer la réapparition de la piste active.
    if (mode === 'score') visibleIds = [...ids];
    if (mode === 'part') {
      const active = activeId();
      visibleIds = [visibleIds.includes(active) ? active : (visibleIds[0] ?? active)];
    }
    // Si la piste active est masquée, l'édition bascule sur une piste visible.
    if (!visibleIds.includes(activeId()) && visibleIds.length) {
      score.activeTrackId = visibleIds[0];
    }
    visibleIds.sort((a, b) => a - b);
  }

  function notify(reason) {
    onChange(reason);
  }

  // Nom automatique d'une piste : libellé de la banque, avec occurrence pour
  // distinguer deux pianos. Un nom saisi à la main n'est jamais remplacé.
  function bankNameFor(track) {
    const sound = SOUND_NAMES.includes(track.sound) ? track.sound : 'piano';
    const before = score.tracks.filter(t =>
      t.id !== track.id && (SOUND_NAMES.includes(t.sound) ? t.sound : 'piano') === sound
      && t.id < track.id).length;
    const base = soundLabel(sound);
    return before ? `${base} ${before + 1}` : base;
  }

  // M et S changent seulement l'état d'écoute : on repeint les deux boutons de
  // la piste sans reconstruire la liste, pour garder le focus sur le clic.
  function paintMixButtons(track, mute, solo) {
    mute.classList.toggle('active', !!track.muted);
    mute.setAttribute('aria-pressed', String(!!track.muted));
    solo.classList.toggle('active', !!track.solo);
    solo.setAttribute('aria-pressed', String(!!track.solo));
  }

  // Toute action du mixer qui change les pistes ou leur visibilité doit
  // reconstruire la liste avant de rafraîchir la partition : sinon `view()`
  // garde un id disparu et la ligne DOM reste figée jusqu'au prochain mode.
  function commit(reason) {
    sync();
    editor.refreshView();
    sequencer?.refresh?.();
    notify(reason);
  }

  function sync() {
    score.activeTrackId = activeId();
    ensureVisible();
    list.replaceChildren();

    for (const track of score.tracks ?? []) {
      const row = document.createElement('div');
      row.className = 'mixer-track';
      row.dataset.trackId = String(track.id);
      row.style.setProperty('--track-color', track.color);

      const visible = document.createElement('input');
      visible.type = 'checkbox';
      visible.className = 'track-visible';
      visible.checked = visibleIds.includes(track.id);
      visible.setAttribute('aria-label', `Afficher ${track.name}`);
      visible.addEventListener('change', () => {
        const checked = score.tracks
          .filter(t => {
            const box = list.querySelector(`[data-track-id="${t.id}"] .track-visible`);
            return box ? box.checked : visibleIds.includes(t.id);
          })
          .map(t => t.id);
        visibleIds = checked.length ? checked : [track.id];
        // Une piste masquée ne peut pas rester active : on transfère l'activité
        // à la première piste encore visible avant le recalcul de la vue.
        if (!visibleIds.includes(activeId())) score.activeTrackId = visibleIds[0];
        mode = 'group';
        commit('visibility');
      });

      const swatch = document.createElement('span');
      swatch.className = 'track-swatch';
      swatch.title = track.name;

      const select = document.createElement('button');
      select.type = 'button';
      select.className = 'track-select';
      select.textContent = track.name;
      select.title = `Éditer ${track.name}`;
      select.classList.toggle('active', track.id === activeId());
      select.addEventListener('click', () => {
        if (mode === 'part') visibleIds = [track.id];
        else if (!visibleIds.includes(track.id)) visibleIds.push(track.id);
        editor.setActiveTrack(track.id);
        sync();
        notify('active');
      });
      select.addEventListener('dblclick', event => {
        event.preventDefault();
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'track-name-input';
        input.value = track.name;
        input.maxLength = 24;
        input.setAttribute('aria-label', `Nom de ${track.name}`);
        select.replaceWith(input);
        input.focus();
        input.select();
        let closed = false;
        const close = commit => {
          if (closed) return;
          closed = true;
          const name = input.value.trim().slice(0, 24);
          if (commit && name && name !== track.name) {
            editor.checkpoint();
            track.name = name;
            track.autoName = false;
            notify('name');
          }
          sync();
        };
        input.addEventListener('keydown', keyEvent => {
          keyEvent.stopPropagation();
          if (keyEvent.key === 'Enter') { keyEvent.preventDefault(); close(true); }
          else if (keyEvent.key === 'Escape') { keyEvent.preventDefault(); close(false); }
        });
        input.addEventListener('blur', () => close(true));
      });

      const sound = document.createElement('select');
      sound.className = 'track-sound';
      sound.title = `Son de ${track.name}`;
      for (const name of SOUND_NAMES) sound.add(new Option(soundLabel(name), name));
      sound.value = SOUND_NAMES.includes(track.sound) ? track.sound : 'piano';
      sound.addEventListener('change', () => {
        editor.checkpoint();
        track.sound = SOUND_NAMES.includes(sound.value) ? sound.value : 'piano';
        // Le modèle graphique suit l'instrument : le piano passe à 4 octaves,
        // les autres reviennent au système de référence de 3 octaves.
        track.octaves = track.sound === 'piano' ? 4 : 3;
        // Recentrer la ligne et reposer les portées automatiques : le violon
        // n'a pas le registre étendu du piano, ses aigus passent sous portée.
        reflowTrackRegister(score, track.id);
        if (track.autoName !== false) track.name = bankNameFor(track);
        // commit() reconstruit la liste ET redessine la partition : les noms
        // écrits au début de chaque système suivent le mixer immédiatement.
        commit('sound');
      });

      // La central du système : décale le registre entendu sans toucher aux
      // ordonnées. La piste garde son La courant même s'il vient d'un score
      // ancien hors de la liste de référence ; les autres choix sont grisés
      // quand une note sortirait de l'étendue MIDI 0…127.
      const la = document.createElement('select');
      la.className = 'track-la';
      la.title = `La central de ${track.name} : change le registre entendu`
        + ` et l’export MIDI sans déplacer les notes`;
      la.setAttribute('aria-label', `La central de ${track.name}`);
      const currentLa = trackLaMidi(score, track.id);
      const laValues = LA_CANDIDATES.includes(currentLa)
        ? [...LA_CANDIDATES] : [currentLa, ...LA_CANDIDATES];
      for (const value of laValues) {
        const option = new Option(`La ${value} (${octaveName(value)})`, String(value));
        option.disabled = !canSetTrackCentralLa(score, track.id, value);
        la.add(option);
      }
      la.value = String(currentLa);
      la.addEventListener('change', () => {
        const chosen = Number(la.value);
        if (chosen === currentLa
          || !canSetTrackCentralLa(score, track.id, chosen)) {
          la.value = String(currentLa);
          return;
        }
        editor.checkpoint();
        const changed = setTrackCentralLa(score, track.id, chosen);
        if (!changed?.changed) { la.value = String(currentLa); return; }
        notify('central-la');
        // sync() reconstruit la ligne : le sélecteur reflète le La réellement
        // appliqué, y compris si le modèle a refusé le changement.
        sync();
        editor.refreshView();
        sequencer?.refresh?.();
      });

      const mute = document.createElement('button');
      mute.type = 'button';
      mute.className = 'track-mute';
      mute.textContent = 'M';
      mute.title = `Muet : ${track.name}`;
      mute.addEventListener('click', () => {
        track.muted = !track.muted;
        paintMixButtons(track, mute, solo);
        sequencer?.refresh?.();
        notify('mix');
      });

      const solo = document.createElement('button');
      solo.type = 'button';
      solo.className = 'track-solo';
      solo.textContent = 'S';
      solo.title = `Solo : ${track.name}`;
      solo.addEventListener('click', () => {
        track.solo = !track.solo;
        paintMixButtons(track, mute, solo);
        sequencer?.refresh?.();
        notify('mix');
      });
      paintMixButtons(track, mute, solo);

      // Fader de piste : le gain est appliqué immédiatement par le moteur audio,
      // y compris aux notes déjà attaquées. On ne reconstruit pas la ligne, pour
      // que le curseur garde le focus pendant le glisser.
      const volume = document.createElement('input');
      volume.type = 'range';
      volume.min = '0';
      volume.max = '100';
      volume.step = '1';
      volume.className = 'track-volume';
      volume.value = String(Math.round((track.volume ?? 1) * 100));
      volume.setAttribute('aria-label', `Volume de ${track.name}`);
      volume.title = `Volume : ${track.name}`;
      volume.addEventListener('input', () => {
        const value = Math.max(0, Math.min(100, Number(volume.value))) / 100;
        track.volume = value;
        audio?.setTrackVolume?.(track.id, value);
        notify('volume');
      });
      audio?.setTrackVolume?.(track.id, track.volume ?? 1);

      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'track-remove';
      remove.textContent = '×';
      remove.title = `Supprimer ${track.name}`;
      remove.disabled = (score.tracks ?? []).length <= 1;
      remove.addEventListener('click', () => {
        editor.checkpoint();
        score.notes = score.notes.filter(n => (n.trackId ?? 1) !== track.id);
        score.arcs = (score.arcs ?? []).filter(a => (a.trackId ?? 1) !== track.id);
        score.chords = (score.chords ?? []).filter(c => (c.trackId ?? 1) !== track.id);
        score.tracks = score.tracks.filter(t => t.id !== track.id);
        if (score.activeTrackId === track.id) score.activeTrackId = allIds()[0] ?? 1;
        commit('remove');
      });

      row.append(visible, swatch, select, sound, la, mute, solo, volume, remove);
      list.appendChild(row);
    }
    syncModes();
  }

  function syncModes() {
    for (const btn of el.querySelectorAll('.mixer-modes button')) {
      const on = btn.dataset.mode === mode;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-pressed', String(on));
    }
  }

  el.querySelector('.mixer-modes').addEventListener('click', event => {
    const btn = event.target.closest('button[data-mode]');
    if (!btn) return;
    const previous = mode;
    mode = btn.dataset.mode;
    // Partie ne garde qu'une piste ; en revenant à un groupe on retrouve
    // toutes les pistes, afin que les systèmes restent couplés.
    if (mode === 'group' && previous === 'part') visibleIds = allIds();
    commit('mode');
  });

  el.querySelector('[data-action="add"]').addEventListener('click', () => {
    editor.checkpoint();
    const track = addTrack(score);
    score.activeTrackId = track.id;
    if (mode === 'score') visibleIds = [...allIds()];
    else if (mode === 'part') visibleIds = [track.id];
    else visibleIds.push(track.id);
    commit('add');
  });

  function setVisible(value) {
    el.hidden = !value;
    toggle.classList.toggle('active', !!value);
    if (value) sync();
  }

  toggle.addEventListener('click', () => setVisible(el.hidden));
  el.querySelector('[data-action="close"]').addEventListener('click', () => setVisible(false));

  sync();

  return {
    element: el,
    toggle,
    visible: () => !el.hidden,
    setVisible,
    sync,
    view: () => {
      const geom = layoutInfo({ visibleTracks: visibleIds, mode,
        layoutId: score.layout ?? 'landscape' }, score);
      return {
        visibleTracks: [...visibleIds],
        activeTrackId: activeId(),
        mode,
        layout: geom.layout,
        geometry: geom
      };
    },
    get mode() { return mode; }
  };
}
