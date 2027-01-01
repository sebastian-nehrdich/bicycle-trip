/* Von irgendwo nach nirgendwo — interactive trip map */
(async function () {
  const DAY = 864e5;
  const $ = (s, el = document) => el.querySelector(s);
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const fmtDate = (t, o) => new Date(t).toLocaleDateString('en-GB', o || { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

  const [TRIP, PH, POSTS] = await Promise.all(['data/trip.json', 'data/photos.json', 'data/posts.json'].map(u => fetch(u).then(r => r.json())));
  const WX = await fetch('data/weather.json').then(r => r.ok ? r.json() : null).catch(() => null);
  const people = TRIP.people, byId = Object.fromEntries(people.map(p => [p.id, p]));
  const tracks = TRIP.tracks;
  for (const id in tracks) for (const s of tracks[id]) s.ms = Date.parse(s.t.length > 10 ? s.t + ':00Z' : s.t + 'T12:00:00Z');
  const posts = TRIP.posts;
  posts.forEach(p => { p.ms = Date.parse(p.dt + 'Z'); p.fromMs = Date.parse(p.from + 'T00:00:00Z'); p.toMs = Date.parse(p.to + 'T23:59:00Z'); });
  const photos = PH.p.map(a => ({ id: a[0], ms: a[1] * 60000, owner: PH.owners[a[2]], lat: a[3], lon: a[4], w: a[5], h: a[6], place: PH.places[a[7]] }));
  const T0 = Date.parse(TRIP.start + 'T00:00:00Z'), T1 = Date.parse(TRIP.end + 'T00:00:00Z');

  const state = { t: T0, playing: false, on: new Set(people.map(p => p.id)), post: null };

  /* ---------------- map ---------------- */
  const map = L.map('map', { zoomControl: false, worldCopyJump: true, minZoom: 3 }).setView([42, 40], 4);
  L.control.zoom({ position: 'topright' }).addTo(map);
  const bases = {
    voyager: L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap contributors' }),
    topo: L.tileLayer('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', { maxZoom: 17, attribution: '© OpenStreetMap contributors, SRTM | © OpenTopoMap (CC-BY-SA)' }),
    sat: L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 18, attribution: 'Imagery © Esri, Maxar, Earthstar Geographics' }),
  };
  let base = bases.voyager.addTo(map);
  $('#basemap').onchange = e => { map.removeLayer(base); base = bases[e.target.value].addTo(map); base.bringToBack(); };

  const isRide = by => !by || by === 'bike' || by === 'foot' || by === 'unknown';
  const layers = {};
  people.forEach((p, i) => {
    const tr = tracks[p.id], g = L.layerGroup().addTo(map);
    const w = 3 + (people.length - 1 - i) * 1.6;      // wider lines underneath so shared stretches show as stripes
    const ghostRide = [], ghostOther = [];
    for (let k = 1; k < tr.length; k++) if (tr[k].by !== 'plane') (isRide(tr[k].by) ? ghostRide : ghostOther).push([[tr[k - 1].lat, tr[k - 1].lon], [tr[k].lat, tr[k].lon]]);
    L.polyline(ghostRide, { color: p.color, weight: 1.5, opacity: .35, interactive: false }).addTo(g);
    L.polyline(ghostOther, { color: p.color, weight: 1.2, opacity: .3, dashArray: '2 6', interactive: false }).addTo(g);
    const ride = L.polyline([], { color: p.color, weight: w, opacity: .92, lineJoin: 'round', interactive: false }).addTo(g);
    const other = L.polyline([], { color: p.color, weight: Math.max(2, w - 2), opacity: .85, dashArray: '3 8', interactive: false }).addTo(g);
    const off = (i - (people.length - 1) / 2) * 9;
    const marker = L.marker([tr[0].lat, tr[0].lon], { zIndexOffset: 2000 - i, interactive: false,
      icon: L.divIcon({ className: '', html: `<div class="pm" style="background:${p.color}">${p.id[0]}</div>`, iconSize: [26, 26], iconAnchor: [13 - off, 13] }) });
    const stops = L.layerGroup();
    tr.forEach(s => {
      const m = L.circleMarker([s.lat, s.lon], { radius: 3.5, color: '#fff', weight: 1, fillColor: p.color, fillOpacity: 1 });
      m.bindTooltip(() => `<b>${esc(s.place)}</b>, ${esc(s.country)}<br><i>${esc(p.id)} · ${fmtDate(s.ms)}${s.basis === 'explicit' || s.basis === 'photo' ? '' : s.basis === 'mail' ? ' (from correspondence)' : ' (approx.)'}${s.by && s.by !== 'bike' && s.by !== 'unknown' ? ' · by ' + esc(s.by) : ''}</i>${s.note ? '<br>' + esc(s.note) : ''}`, { className: 'stoptip', direction: 'top' });
      m.on('click', () => { setTime(s.ms); if (s.post) openPost(s.post, false); });
      stops.addLayer(m);
    });
    layers[p.id] = { g, ride, other, marker, stops };
  });

  // blog posts
  const postLayer = L.layerGroup().addTo(map), postPins = {};
  posts.forEach(p => {
    if (p.lat == null) return;
    const m = L.marker([p.lat, p.lon], { icon: L.divIcon({ className: '', html: '<div class="postpin">✎</div>', iconSize: [18, 18], iconAnchor: [9, 22] }), zIndexOffset: 1000 });
    m.bindTooltip(`<b>${esc(p.title)}</b><br><i>${esc(p.authors.join(', '))} · posted ${fmtDate(p.ms)}${p.place ? ' · ' + esc(p.place) : ''}</i>`, { className: 'stoptip', direction: 'top', offset: [0, -20] });
    m.on('click', () => openPost(p.id));
    postPins[p.id] = m; postLayer.addLayer(m);
  });

  // photos
  const thumb = p => `photos/t/${p.id}.jpg`, full = p => `photos/m/${p.id}.jpg`;
  const cluster = L.markerClusterGroup({
    maxClusterRadius: 58, showCoverageOnHover: false, chunkedLoading: true, spiderfyOnMaxZoom: true, disableClusteringAtZoom: 17,
    iconCreateFunction: c => { const k = c.getAllChildMarkers(); const p = k[k.length >> 1].photo;
      return L.divIcon({ className: '', html: `<div class="ph phc" style="width:40px;height:40px;background-image:url(${thumb(p)})"><span>${k.length}</span></div>`, iconSize: [44, 44] }); },
  });
  function rebuildPhotos() {
    cluster.clearLayers();
    cluster.addLayers(photos.filter(p => state.on.has(p.owner) && p.lat != null).map(p => {
      const m = L.marker([p.lat, p.lon], { icon: L.divIcon({ className: '', html: `<div class="ph" style="width:34px;height:34px;background-image:url(${thumb(p)})"></div>`, iconSize: [38, 38] }) });
      m.photo = p; m.on('click', () => openLightbox(photos.indexOf(p))); return m;
    }));
  }
  rebuildPhotos(); map.addLayer(cluster);

  $('#lay-photos').onchange = e => e.target.checked ? map.addLayer(cluster) : map.removeLayer(cluster);
  $('#lay-posts').onchange = e => e.target.checked ? map.addLayer(postLayer) : map.removeLayer(postLayer);
  $('#lay-stops').onchange = syncLayers;
  /* weather along the route: archive values for each rider's position on each day */
  const wxLayers = {}, wxDay = {};
  if (WX) {
    $('#lay-wx-l').hidden = false;
    for (const id in WX) {
      const g = L.layerGroup(); wxLayers[id] = g; wxDay[id] = {};
      for (const [d, lat, lon, tmin, tmax, rain, wind] of WX[id]) {
        wxDay[id][d] = { tmin, tmax, rain, wind };
        const tip = `<b>${fmtDate(Date.parse(d + 'T12:00:00Z'))}</b> · ${esc(id)}<br>${Math.round(tmin)}° to ${Math.round(tmax)}°${rain >= 0.5 ? ' · ' + rain.toFixed(rain < 10 ? 1 : 0) + ' mm rain' : ' · dry'}${wind >= 30 ? ' · wind up to ' + Math.round(wind) + ' km/h' : ''}`;
        if (rain >= 3) L.circleMarker([lat, lon], { radius: Math.min(11, 3 + Math.sqrt(rain) * 1.3), color: '#fff', weight: 1.5, fillColor: '#2f7fc1', fillOpacity: .8 }).bindTooltip(tip, { className: 'stoptip', direction: 'top' }).addTo(g);
        else if (tmin < 0) L.circleMarker([lat, lon], { radius: 4.5, color: '#2f7fc1', weight: 2, fillColor: '#fff', fillOpacity: .9 }).bindTooltip(tip, { className: 'stoptip', direction: 'top' }).addTo(g);
      }
    }
    $('#lay-wx').onchange = () => { syncLayers(); render(); drawTimeline(); $('#wx-key').hidden = !$('#lay-wx').checked; };
    const key = document.createElement('div'); key.id = 'wx-key'; key.hidden = true;
    key.innerHTML = '<span><i class="wxr"></i>rain day (larger = more)</span><span><i class="wxf"></i>night below freezing</span>'; $('#layers').after(key);
  }
  const wxOn = () => WX && $('#lay-wx').checked;
  function syncLayers() {
    people.forEach(p => {
      const l = layers[p.id], on = state.on.has(p.id);
      on ? map.addLayer(l.g) : map.removeLayer(l.g);
      on && $('#lay-stops').checked ? map.addLayer(l.stops) : map.removeLayer(l.stops);
      if (!on) map.removeLayer(l.marker);
      if (wxLayers[p.id]) on && wxOn() ? map.addLayer(wxLayers[p.id]) : map.removeLayer(wxLayers[p.id]);
    });
  }
  syncLayers();

  /* ---------------- position model ---------------- */
  function locate(tr, t) {
    if (t < tr[0].ms) return null;
    let lo = 0, hi = tr.length - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; tr[m].ms <= t ? lo = m : hi = m - 1; }
    const a = tr[lo], b = tr[lo + 1];
    if (!b) return { i: lo, f: 0, lat: a.lat, lon: a.lon, at: a, ended: t > a.ms + (a.d || 0) * DAY + DAY };
    const dep = Math.min(a.ms + (a.d || 0) * DAY, b.ms - 1);
    if (t <= dep) return { i: lo, f: 0, lat: a.lat, lon: a.lon, at: a };
    if (b.by === 'plane') return { i: lo, f: 0, lat: a.lat, lon: a.lon, at: a };   // flights are not drawn: wait at the departure point
    const f = (t - dep) / (b.ms - dep);
    return { i: lo, f, lat: a.lat + (b.lat - a.lat) * f, lon: a.lon + (b.lon - a.lon) * f, from: a, to: b };
  }
  const hav = (a, b, c, d) => { const R = 6371, r = Math.PI / 180, x = Math.sin((c - a) * r / 2) ** 2 + Math.cos(a * r) * Math.cos(c * r) * Math.sin((d - b) * r / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(x)); };
  for (const id in tracks) { let km = 0; tracks[id].forEach((s, k, tr) => { if (k && isRide(s.by)) km += hav(tr[k - 1].lat, tr[k - 1].lon, s.lat, s.lon) * 1.25; s.km = km; }); }

  /* ---------------- people chips ---------------- */
  $('#people').innerHTML = people.map(p => `<div class="person" data-id="${p.id}" title="Click to show / hide ${esc(p.id)}">
    <div class="dot" style="background:${p.color}">${p.id[0]}</div><div class="txt"><div class="nm">${esc(p.id)}</div><div class="where"></div></div><div class="km"></div></div>`).join('');
  document.querySelectorAll('.person').forEach(el => el.onclick = () => {
    const id = el.dataset.id; state.on.has(id) ? state.on.delete(id) : state.on.add(id);
    el.classList.toggle('off', !state.on.has(id)); syncLayers(); rebuildPhotos(); drawTimeline(); render(); filterList();
  });

  /* ---------------- render at time t ---------------- */
  let lastStripKey = null;
  function render() {
    const t = state.t, bounds = [];
    people.forEach(p => {
      const tr = tracks[p.id], l = layers[p.id], pos = locate(tr, t), chip = $(`.person[data-id="${p.id}"]`);
      const ride = [], other = [];
      if (pos) {
        let cur = [[tr[0].lat, tr[0].lon]];
        for (let k = 1; k <= pos.i; k++) {
          const pt = [tr[k].lat, tr[k].lon];
          if (isRide(tr[k].by)) cur.push(pt); else { if (cur.length > 1) ride.push(cur); if (tr[k].by !== 'plane') other.push([cur[cur.length - 1], pt]); cur = [pt]; }
        }
        if (pos.f > 0) { const pt = [pos.lat, pos.lon]; if (isRide(pos.to.by)) cur.push(pt); else { other.push([cur[cur.length - 1], pt]); } }
        if (cur.length > 1) ride.push(cur);
      }
      l.ride.setLatLngs(ride); l.other.setLatLngs(other);
      let where = 'not yet on the road', km = '';
      if (pos) {
        l.marker.setLatLng([pos.lat, pos.lon]);
        if (state.on.has(p.id)) { map.hasLayer(l.marker) || l.marker.addTo(map); if (!pos.ended) bounds.push([pos.lat, pos.lon]); }
        const el = l.marker.getElement(); el && el.firstChild.classList.toggle('ended', !!pos.ended);
        if (pos.ended) where = `journey ended · ${pos.at.place}`;
        else if (pos.at) where = `${pos.at.place}, ${pos.at.country}`;
        else where = `${pos.from.place} → ${pos.to.place}${isRide(pos.to.by) ? '' : ' (' + pos.to.by + ')'}`;
        const k = tr[pos.i].km + (pos.to && isRide(pos.to.by) ? (pos.to.km - tr[pos.i].km) * pos.f : 0);
        km = '≈ ' + (Math.round(k / 10) * 10).toLocaleString('en') + ' km';
      } else map.removeLayer(l.marker);
      if (wxOn() && pos && !pos.ended && wxDay[p.id]) { const x = wxDay[p.id][new Date(t).toISOString().slice(0, 10)];
        if (x) where = `${Math.round(x.tmin)}°/${Math.round(x.tmax)}°${x.rain >= 1 ? ', ' + Math.round(x.rain) + ' mm rain' : ''} · ` + where; }
      $('.where', chip).textContent = where; $('.km', chip).textContent = km;
    });
    if ($('#lay-follow').checked && bounds.length && !dragging) {
      const b = L.latLngBounds(bounds);
      if (!map.getBounds().pad(-0.25).contains(b)) map.fitBounds(b.pad(0.6), { maxZoom: Math.max(map.getZoom(), 6), animate: true, duration: .6 });
    }
    // date + cursor
    $('#date b').textContent = fmtDate(t);
    $('#date span').textContent = 'day ' + (Math.floor((t - Date.parse(TRIP.day1 + 'T00:00:00Z')) / DAY) + 1) + ' of the trip';
    $('#cursor').style.left = ((t - T0) / (T1 - T0) * 100) + '%';
    // current post highlight: the post whose period covers t (latest starting)
    let cur = null; posts.forEach(p => { if (p.fromMs <= t && t <= p.toMs + DAY && p.authors.some(a => state.on.has(a))) cur = p; });
    document.querySelectorAll('#postlist li.current').forEach(e => e.classList.remove('current'));
    if (cur) { const li = $(`#postlist li[data-id="${cur.id}"]`); li && li.classList.add('current'); }
    // photo strip: photos around t
    const win = 2.5 * DAY; let a = lowerBound(t - win), b = lowerBound(t + win);
    let sel = []; for (let k = a; k < b; k++) if (state.on.has(photos[k].owner)) sel.push(k);
    if (sel.length > 70) { const c = lowerBound(t); sel.sort((x, y) => Math.abs(photos[x].ms - t) - Math.abs(photos[y].ms - t)); sel = sel.slice(0, 70).sort((x, y) => x - y); }
    const key = sel.length ? sel[0] + ':' + sel[sel.length - 1] + ':' + sel.length : '';
    if (key !== lastStripKey) {
      lastStripKey = key;
      $('#strip').innerHTML = sel.length ? sel.map(k => { const p = photos[k]; return `<img loading="lazy" data-k="${k}" src="${thumb(p)}" style="border-bottom-color:${byId[p.owner].color}" title="${esc(p.owner)} · ${fmtDate(p.ms)}${p.place ? ' · near ' + esc(p.place) : ''}">`; }).join('')
        : '<div class="empty">No photos from these days — drag the timeline or press play.</div>';
    }
  }
  function lowerBound(t) { let lo = 0, hi = photos.length; while (lo < hi) { const m = (lo + hi) >> 1; photos[m].ms < t ? lo = m + 1 : hi = m; } return lo; }
  $('#strip').onclick = e => { const k = e.target.dataset.k; if (k != null) openLightbox(+k); };
  $('#strip').addEventListener('wheel', e => { if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) { $('#strip').scrollLeft += e.deltaY; e.preventDefault(); } }, { passive: false });

  function setTime(t, opts = {}) { state.t = Math.max(T0, Math.min(T1, t)); render(); if (!opts.quiet) updateHash(); }

  /* ---------------- timeline ---------------- */
  const cv = $('#tl'), track = $('#track'); let dragging = false;
  const xOf = t => (t - T0) / (T1 - T0);
  function drawTimeline() {
    const r = track.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    cv.width = r.width * dpr; cv.height = r.height * dpr; const c = cv.getContext('2d'); c.scale(dpr, dpr);
    const W = r.width, H = r.height, axisY = H - 14, laneH = 5, lanesTop = axisY - people.length * (laneH + 2) - 2;
    c.clearRect(0, 0, W, H);
    // months
    c.font = '10px -apple-system, Helvetica, sans-serif'; c.textBaseline = 'alphabetic';
    for (let d = new Date(T0); d < T1; d.setUTCMonth(d.getUTCMonth() + 1, 1)) {
      const x = xOf(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)) * W; if (x < 0) continue;
      const jan = d.getUTCMonth() === 0;
      c.fillStyle = jan ? '#6b635a' : '#3d3832'; c.fillRect(x, 0, 1, axisY);
      c.fillStyle = jan ? '#e8e0d4' : '#8d847a';
      if (W > 700 || d.getUTCMonth() % 3 === 0) c.fillText(jan ? d.getUTCFullYear() : d.toLocaleDateString('en', { month: 'short', timeZone: 'UTC' }), x + 3, H - 3);
    }
    if (wxOn()) { const id = people.map(p => p.id).find(x => state.on.has(x) && WX[x]);      // rain along the top edge, for the first rider shown
      if (id) { c.fillStyle = '#4a9be0'; for (const r of WX[id]) if (r[5] >= 1) { const x = xOf(Date.parse(r[0] + 'T12:00:00Z')) * W; c.fillRect(x - .8, 0, 1.6, Math.min(12, 2 + Math.sqrt(r[5]) * 1.8)); } } }
    // photo histogram (per 2 days, stacked by owner)
    const bin = 2 * DAY, n = Math.ceil((T1 - T0) / bin), hist = {}; let max = 1;
    people.forEach(p => hist[p.id] = new Uint16Array(n));
    photos.forEach(p => { if (state.on.has(p.owner) && hist[p.owner]) hist[p.owner][Math.floor((p.ms - T0) / bin)]++; });
    for (let k = 0; k < n; k++) max = Math.max(max, people.reduce((s, p) => s + hist[p.id][k], 0));
    const bw = Math.max(1, W / n - .5), hh = lanesTop - 14;
    for (let k = 0; k < n; k++) { let y = lanesTop - 2; people.forEach(p => { const v = hist[p.id][k]; if (!v) return; const h = Math.max(1.5, Math.sqrt(v / max) * hh); c.fillStyle = p.color; c.globalAlpha = .75; c.fillRect(k / n * W, y - h, bw, h); y -= h; }); }
    c.globalAlpha = 1;
    // lanes: on-the-road span per person
    people.forEach((p, i) => {
      const tr = tracks[p.id], y = lanesTop + i * (laneH + 2), last = tr[tr.length - 1];
      c.globalAlpha = state.on.has(p.id) ? 1 : .2; c.fillStyle = p.color;
      const x0 = xOf(tr[0].ms) * W, x1 = xOf(last.ms + (last.d || 0) * DAY) * W;
      c.beginPath(); c.roundRect(x0, y, Math.max(3, x1 - x0), laneH, 2.5); c.fill();
    });
    c.globalAlpha = 1;
    // posts
    posts.forEach(p => { const x = xOf(p.ms) * W, on = p.authors.some(a => state.on.has(a)); c.globalAlpha = on ? 1 : .25;
      c.fillStyle = state.post === p.id ? '#fff' : '#f0e6d2'; c.beginPath(); c.moveTo(x, 2); c.lineTo(x + 4, 6); c.lineTo(x, 10); c.lineTo(x - 4, 6); c.closePath(); c.fill(); });
    c.globalAlpha = 1;
  }
  const tAt = e => T0 + Math.max(0, Math.min(1, (e.clientX - track.getBoundingClientRect().left) / track.getBoundingClientRect().width)) * (T1 - T0);
  track.addEventListener('pointerdown', e => {
    const r = track.getBoundingClientRect(), y = e.clientY - r.top, t = tAt(e);
    if (y < 13) { const hit = posts.filter(p => Math.abs(xOf(p.ms) - xOf(t)) * r.width < 6).pop(); if (hit) { openPost(hit.id); return; } }
    dragging = true; track.setPointerCapture(e.pointerId); pause(); setTime(t, { quiet: true });
  });
  track.addEventListener('pointermove', e => {
    const r = track.getBoundingClientRect(), t = tAt(e), tip = $('#tl-tip');
    if (dragging) setTime(t, { quiet: true });
    const hit = e.clientY - r.top < 13 && posts.filter(p => Math.abs(xOf(p.ms) - xOf(t)) * r.width < 6).pop();
    tip.hidden = false; tip.style.left = (e.clientX - r.left) + 'px'; tip.textContent = hit ? '✎ ' + hit.title : fmtDate(t);
    track.style.cursor = hit ? 'pointer' : 'ew-resize';
  });
  track.addEventListener('pointerup', () => { if (dragging) { dragging = false; updateHash(); } });
  track.addEventListener('pointerleave', () => $('#tl-tip').hidden = true);
  window.addEventListener('resize', drawTimeline);

  let raf = 0, lastTs = 0;
  function tick(ts) {
    if (!state.playing) return;
    const dt = Math.min(100, ts - lastTs); lastTs = ts;
    const t = state.t + dt / 1000 * +$('#speed').value * DAY;
    if (t >= T1) { setTime(T1, { quiet: true }); pause(); return; }
    setTime(t, { quiet: true }); raf = requestAnimationFrame(tick);
  }
  function play() { if (state.t >= T1 - DAY) state.t = T0; state.playing = true; $('#play').textContent = '❚❚'; lastTs = performance.now(); raf = requestAnimationFrame(tick); }
  function pause() { if (!state.playing) return; state.playing = false; $('#play').textContent = '▶'; cancelAnimationFrame(raf); updateHash(); }
  $('#play').onclick = () => state.playing ? pause() : play();
  document.addEventListener('keydown', e => {
    if (/INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return;
    if (!$('#lightbox').hidden) { if (e.key === 'Escape') closeLightbox(); if (e.key === 'ArrowLeft') stepLightbox(-1); if (e.key === 'ArrowRight') stepLightbox(1); return; }
    if (e.key === ' ') { e.preventDefault(); state.playing ? pause() : play(); }
    if (state.post && !e.shiftKey) {
      const k = posts.findIndex(x => x.id === state.post);
      if (e.key === 'Escape') return closePost();
      if (e.key === 'ArrowLeft' || e.key === 'k') { if (posts[k - 1]) openPost(posts[k - 1].id); return; }
      if (e.key === 'ArrowRight' || e.key === 'j') { if (posts[k + 1]) openPost(posts[k + 1].id); return; }
    }
    if (e.key === 'ArrowLeft') setTime(state.t - (e.shiftKey ? 7 : 1) * DAY);
    if (e.key === 'ArrowRight') setTime(state.t + (e.shiftKey ? 7 : 1) * DAY);
  });

  /* ---------------- post list + reader ---------------- */
  const dots = a => a.map(x => byId[x] ? `<span class="adot" style="background:${byId[x].color}" title="${esc(x)}"></span>` : '').join('');
  $('#post-count').textContent = `· ${posts.length} posts`;
  const items = posts.map(p => ({ ms: p.ms, html: `<li data-id="${p.id}"><div class="meta">${dots(p.authors)} ${fmtDate(p.ms)} · ${esc(p.authors.join(', '))}${p.place ? ' · ' + esc(p.place) : ''}</div><div class="ttl">${esc(p.title)}</div><div class="sum">${esc(p.summary)}</div></li>` }))
    .concat((TRIP.events || []).map(e => ({ ms: Date.parse(e.date + 'T00:00:00Z'), html: `<li class="event" data-who="${esc(e.who.join(','))}">${dots(e.who)} ${fmtDate(Date.parse(e.date + 'T00:00:00Z'))} — ${esc(e.note)}</li>` })))
    .sort((a, b) => a.ms - b.ms);
  $('#postlist').innerHTML = items.map(i => i.html).join('');
  $('#postlist').onclick = e => { const li = e.target.closest('li[data-id]'); if (li) openPost(li.dataset.id); };
  function filterList() { posts.forEach(p => { const li = $(`#postlist li[data-id="${p.id}"]`); li.classList.toggle('dim', !p.authors.some(a => state.on.has(a))); }); }
  $('#about').innerHTML = TRIP.about;
  fetch('data/stats.json', { method: 'HEAD' }).then(r => { if (r.ok) $('#stats-link').hidden = false; }).catch(() => {});

  const inline = s => esc(s).replace(/\[\[I\]\]/g, '<em>').replace(/\[\[\/I\]\]/g, '</em>').replace(/\[\[B\]\]/g, '<strong>').replace(/\[\[\/B\]\]/g, '</strong>');
  const bylineRe = /^(?:\[\[I\]\])?\s*(Sebastian|Basti|Michael|Meikel|Manuel|Viktor|Volker)(?: writes| schreibt)?\s*:?\s*(?:\[\[\/I\]\])?\s*:?$/i;
  const canon = { basti: 'Sebastian', meikel: 'Michael' };
  let readerImgs = [], homeScroll = 0, homeScrollNow = 0, figObs = null;
  $('#panel-scroll').addEventListener('scroll', () => { if (!state.post) homeScrollNow = $('#panel-scroll').scrollTop; }, { passive: true });
  // while reading, the map follows the photo that is in view
  function watchFigures() {
    figObs && figObs.disconnect();
    if (!('IntersectionObserver' in window)) return;
    let armed = false; setTimeout(() => armed = true, 900);
    figObs = new IntersectionObserver(es => es.forEach(en => {
      if (!armed || !en.isIntersecting) return;
      const b = readerImgs[+en.target.dataset.ri], ph = b && b.pid && photos.find(q => q.id === b.pid); if (!ph) return;
      setTime(ph.ms, { quiet: true });
      if (ph.lat != null && !map.getBounds().pad(-0.2).contains([ph.lat, ph.lon])) map.panTo([ph.lat, ph.lon], { duration: .5 });
    }), { root: $('#panel-scroll'), rootMargin: '-35% 0px -45% 0px' });
    document.querySelectorAll('#reader img[data-ri]').forEach(im => figObs.observe(im));
  }
  function openPost(id, fit = true) {
    const p = posts.find(x => x.id === id); if (!p) return;
    const body = POSTS[id]; state.post = id; pause(); readerImgs = [];
    const html = body.blocks.map(b => {
      if (b.t === 'img') {
        if (!b.file) return `<figure class="missing">photo lost with the old blog host${b.cap ? `<figcaption>“${inline(b.cap)}”</figcaption>` : ''}</figure>`;
        readerImgs.push(b);
        return `<figure><img loading="lazy" src="${b.file}" data-ri="${readerImgs.length - 1}" ${b.w ? `style="aspect-ratio:${b.w}/${b.h}"` : ''} alt="">${b.cap ? `<figcaption>${inline(b.cap)}</figcaption>` : ''}</figure>`;
      }
      if (b.t === 'q') return `<blockquote>${inline(b.x)}</blockquote>`;
      const lines = b.x.split('\n'), m = lines[0].trim().match(bylineRe);
      if (m) { const who = canon[m[1].toLowerCase()] || m[1][0].toUpperCase() + m[1].slice(1).toLowerCase(); const rest = lines.slice(1).join('\n').trim();
        return `<p class="by">${dots([who])} ${esc(who)}</p>` + (rest ? `<p>${inline(rest)}</p>` : ''); }
      return `<p>${inline(b.x)}</p>`;
    }).join('');
    const stops = [];
    for (const pid in tracks) tracks[pid].forEach(s => { if (s.post === id && !stops.some(q => q.place === s.place)) stops.push(s); });
    stops.sort((a, b) => a.ms - b.ms);
    const k = posts.indexOf(p), prev = posts[k - 1], next = posts[k + 1];
    const R = $('#reader');
    R.innerHTML = `<div class="rbar"><button class="back" title="Back to the list (Esc)">← all posts</button><span class="pos">${k + 1} / ${posts.length}</span>
        <button class="step" ${prev ? `data-id="${prev.id}" title="${esc(prev.title)} (←)"` : 'disabled'}>‹ earlier</button><button class="step" ${next ? `data-id="${next.id}" title="${esc(next.title)} (→)"` : 'disabled'}>later ›</button></div>
      <div class="meta">${dots(p.authors)} ${esc(p.authors.join(', '))} · posted ${fmtDate(p.ms)}</div>
      <h1>${esc(p.title)}</h1>
      <div class="sum"><b>In short</b>${esc(p.summary)}</div>
      ${stops.length ? `<div class="stops">${fmtDate(p.fromMs, { day: 'numeric', month: 'short', timeZone: 'UTC' })} – ${fmtDate(p.toMs)} · ${stops.map((s, i) => `<a data-ms="${s.ms}" data-ll="${s.lat},${s.lon}">${esc(s.place)}</a>`).join(' → ')}</div>` : ''}
      <div class="body">${html}</div>
      ${body.comments.length ? `<div class="comments"><h2 class="section">Comments from back then</h2>${body.comments.map(c => `<div class="comment"><span class="who">${esc(c.who || 'Anonym')}</span><span class="when">${c.dt ? fmtDate(Date.parse(c.dt + 'Z')) : ''}</span>\n${esc(c.x)}</div>`).join('')}</div>` : ''}
      <div class="nav">${prev ? `<a data-id="${prev.id}">← ${esc(prev.title)}</a>` : '<span></span>'}${next ? `<a data-id="${next.id}">${esc(next.title)} →</a>` : ''}</div>`;
    $('#home').hidden = true; R.hidden = false; $('#panel-scroll').scrollTop = 0; document.body.classList.remove('panel-hidden');
    if (!document.body.classList.contains('reading')) { homeScroll = homeScrollNow; document.body.classList.add('reading'); setTimeout(() => map.invalidateSize(), 280); }
    watchFigures();
    document.querySelectorAll('.postpin.current').forEach(e => e.classList.remove('current'));
    const pin = postPins[id] && postPins[id].getElement(); pin && pin.firstChild.classList.add('current');
    if (fit) {
      setTime(Math.min(p.toMs, T1), { quiet: true });
      const pts = stops.map(s => [s.lat, s.lon]); if (p.lat != null) pts.push([p.lat, p.lon]);
      if (pts.length) map.flyToBounds(L.latLngBounds(pts).pad(0.25), { maxZoom: 9, duration: .8 });
    }
    drawTimeline(); updateHash();
  }
  $('#reader').onclick = e => {
    const t = e.target;
    if (t.classList.contains('back')) return closePost();
    if (t.dataset.id) return openPost(t.dataset.id);
    if (t.dataset.ms) { setTime(+t.dataset.ms); const [la, lo] = t.dataset.ll.split(',').map(Number); map.flyTo([la, lo], Math.max(map.getZoom(), 8), { duration: .6 }); return; }
    if (t.dataset.ri != null) { const b = readerImgs[+t.dataset.ri]; const k = b.pid ? photos.findIndex(p => p.id === b.pid) : -1; k >= 0 ? openLightbox(k) : openLightbox(null, { src: b.full || b.file, cap: b.cap }); }
  };
  function closePost() { state.post = null; figObs && figObs.disconnect(); $('#reader').hidden = true; $('#home').hidden = false; document.body.classList.remove('reading'); setTimeout(() => map.invalidateSize(), 280); document.querySelectorAll('.postpin.current').forEach(e => e.classList.remove('current')); drawTimeline(); updateHash();
    $('#panel-scroll').scrollTop = homeScroll; }
  { const h = document.createElement('div'); h.id = 'panel-grip'; h.title = 'Drag to resize'; $('#panel').appendChild(h);
    const key = () => document.body.classList.contains('reading') ? '--read-w' : '--list-w';
    const apply = (k, v) => document.documentElement.style.setProperty(k, v + 'px');
    try { for (const k of ['--read-w', '--list-w']) { const v = +localStorage.getItem('bt' + k); if (v) apply(k, v); } } catch (e) {}
    h.onpointerdown = e => { h.setPointerCapture(e.pointerId); document.body.classList.add('resizing');
      h.onpointermove = m => apply(key(), Math.max(300, Math.min(innerWidth - 240, m.clientX)));
      h.onpointerup = u => { h.onpointermove = h.onpointerup = null; document.body.classList.remove('resizing'); map.invalidateSize();
        try { localStorage.setItem('bt' + key(), Math.max(300, Math.min(innerWidth - 240, u.clientX))); } catch (e) {} }; }; }
  $('#panel-toggle').onclick = () => { document.body.classList.toggle('panel-hidden'); setTimeout(() => map.invalidateSize(), 260); };

  /* ---------------- lightbox ---------------- */
  let lbK = null;
  function openLightbox(k, loose) {
    const lb = $('#lightbox'); lb.hidden = false; pause();
    if (k == null) { lbK = null; $('img', lb).src = loose.src; $('figcaption', lb).innerHTML = loose.cap ? inline(loose.cap) : ''; lb.classList.add('loose'); return; }
    lbK = k; const p = photos[k];
    $('img', lb).src = full(p);
    $('figcaption', lb).innerHTML = `<span class="adot" style="background:${byId[p.owner].color}"></span> ${esc(p.owner)}’s camera · ${fmtDate(p.ms)}, ${new Date(p.ms).toISOString().slice(11, 16)}${p.place ? ` · near ${esc(p.place)}` : ''}<br><small>location estimated from the date and the reconstructed route</small>`;
    setTime(p.ms, { quiet: true });
    [k - 1, k + 1].forEach(j => { if (photos[j]) new Image().src = full(photos[j]); });
  }
  function stepLightbox(d) { if (lbK == null) return; let k = lbK + d; while (photos[k] && !state.on.has(photos[k].owner)) k += d; if (photos[k]) openLightbox(k); }
  function closeLightbox() { $('#lightbox').hidden = true; if (lbK != null && photos[lbK].lat != null && !map.getBounds().contains([photos[lbK].lat, photos[lbK].lon])) map.panTo([photos[lbK].lat, photos[lbK].lon]); updateHash(); }
  $('.lb-close').onclick = closeLightbox; $('.lb-prev').onclick = () => stepLightbox(-1); $('.lb-next').onclick = () => stepLightbox(1);
  $('#lightbox').onclick = e => { if (e.target.id === 'lightbox' || e.target.tagName === 'FIGURE') closeLightbox(); };

  /* ---------------- url state ---------------- */
  let hashTimer = 0;
  function updateHash() { clearTimeout(hashTimer); hashTimer = setTimeout(() => history.replaceState(null, '', '#' + (state.post ? 'post=' + state.post + '&' : '') + 'd=' + new Date(state.t).toISOString().slice(0, 10)), 200); }
  const hp = new URLSearchParams(location.hash.slice(1));
  drawTimeline();
  const all = []; for (const id in tracks) tracks[id].forEach(s => all.push([s.lat, s.lon]));
  map.fitBounds(L.latLngBounds(all).pad(0.05));
  if (hp.get('wx') && WX) { $('#lay-wx').checked = true; $('#lay-wx').onchange(); }
  if (hp.get('post') && POSTS[hp.get('post')]) openPost(hp.get('post'));
  else setTime(hp.get('d') ? Date.parse(hp.get('d') + 'T12:00:00Z') || T1 : T1, { quiet: true });
})();
