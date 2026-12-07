(function () {
  'use strict';

  const $ = function (id) { return document.getElementById(id); };
  const canvas = $('canvas');
  const ctx = canvas.getContext('2d');
  const stage = $('stage');
  const empty = $('empty');
  const fileInput = $('fileInput');
  const jsonInput = $('jsonInput');
  const formatSelect = $('formatSelect');
  const customColor = $('customColor');
  const zoomLabel = $('zoomLabel');
  const imageInfo = $('imageInfo');
  const maskInfo = $('maskInfo');
  const selectionInfo = $('selectionInfo');
  const statusHint = $('statusHint');
  const statusHintDefault = statusHint.textContent;
  const filmstrip = $('filmstrip');
  const maxEdge = $('maxEdge');
  const exportMenuWrap = $('exportMenuBtn').parentElement;
  const loadMenuWrap = $('loadMenuBtn').parentElement;
  const exportMenuBtn = $('exportMenuBtn');
  const exportMenu = $('exportMenu');
  const loadMenuBtn = $('loadMenuBtn');
  const loadMenu = $('loadMenu');

  const ui = {
    open: $('openBtn'),
    emptyOpen: $('emptyOpen'),
    save: $('saveBtn'),
    zip: $('zipBtn'),
    draw: $('drawTool'),
    select: $('selectTool'),
    undo: $('undoBtn'),
    redo: $('redoBtn'),
    remove: $('deleteBtn'),
    clear: $('clearBtn'),
    jsonImport: $('jsonImportBtn'),
    jsonExport: $('jsonExportBtn'),
    copy: $('copyBtn'),
    menu: exportMenuBtn,
    loadMenu: loadMenuBtn,
    applyCurrent: $('applyCurrentBtn'),
    zoomIn: $('zoomIn'),
    zoomOut: $('zoomOut'),
    fit: $('fitBtn')
  };

  let docs = [];
  let currentIndex = 0;
  let tool = 'draw';
  let color = '#000000';
  let scale = 1;
  let nextId = 1;
  let selected = new Set();
  let drawing = null;
  let moving = null;
  let resizing = null;
  let rotating = null;
  let activePointerId = null;
  let lastPointerType = 'mouse';
  let lastTouchAt = 0;
  let flashTimer = null;
  const touchPoints = new Map();
  let pinch = null;
  const touchPrimary = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function currentDoc() {
    return docs[currentIndex] || null;
  }

  function rotatePoint(point, center, angleDeg) {
    const rad = (angleDeg || 0) * Math.PI / 180;
    const dx = point.x - center.x;
    const dy = point.y - center.y;
    return {
      x: center.x + dx * Math.cos(rad) - dy * Math.sin(rad),
      y: center.y + dx * Math.sin(rad) + dy * Math.cos(rad)
    };
  }

  function rectCenter(r) {
    return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
  }

  function toLocal(point, r) {
    return rotatePoint(point, rectCenter(r), -(r.angle || 0));
  }

  function toGlobal(local, r) {
    return rotatePoint(local, rectCenter(r), r.angle || 0);
  }

  function snapshot(rects) {
    return rects.map(function (r) {
      return { id: r.id, x: r.x, y: r.y, w: r.w, h: r.h, angle: r.angle || 0, color: r.color };
    });
  }

  function selectedRects() {
    const d = currentDoc();
    return d ? d.rects.filter(function (r) { return selected.has(r.id); }) : [];
  }

  function normalizeRect(x1, y1, x2, y2) {
    return {
      x: Math.min(x1, x2),
      y: Math.min(y1, y2),
      w: Math.abs(x2 - x1),
      h: Math.abs(y2 - y1)
    };
  }

  function updateThumb(d) {
    if (!d) return;
    const canvasThumb = d.thumbCanvas || document.createElement('canvas');
    canvasThumb.width = 100;
    canvasThumb.height = 84;
    const tctx = canvasThumb.getContext('2d');
    const factor = Math.min(100 / d.img.naturalWidth, 84 / d.img.naturalHeight);
    const tw = d.img.naturalWidth * factor;
    const th = d.img.naturalHeight * factor;
    const ox = (100 - tw) / 2;
    const oy = (84 - th) / 2;

    tctx.fillStyle = '#f4f4f4';
    tctx.fillRect(0, 0, 100, 84);
    tctx.drawImage(d.img, ox, oy, tw, th);
    d.rects.forEach(function (r) {
      const center = rectCenter(r);
      tctx.save();
      tctx.translate(ox + center.x * factor, oy + center.y * factor);
      tctx.rotate((r.angle || 0) * Math.PI / 180);
      tctx.fillStyle = r.color;
      tctx.fillRect(-r.w * factor / 2, -r.h * factor / 2, r.w * factor, r.h * factor);
      tctx.restore();
    });

    d.thumbCanvas = canvasThumb;
    d.thumb = canvasThumb.toDataURL('image/png');
    if (docs.length > 1) renderFilmstrip();
  }

  function commit(nextRects, targetDoc) {
    const d = targetDoc || currentDoc();
    if (!d) return;
    d.undo.push(snapshot(d.rects));
    if (d.undo.length > 100) d.undo.shift();
    d.redo = [];
    d.rects = nextRects;
    pruneSelection();
    updateThumb(d);
    if (d === currentDoc()) render();
    updateUI();
  }

  function pruneSelection() {
    const d = currentDoc();
    if (!d) { selected.clear(); return; }
    const ids = new Set(d.rects.map(function (r) { return r.id; }));
    selected.forEach(function (id) { if (!ids.has(id)) selected.delete(id); });
  }

  function undo() {
    const d = currentDoc();
    if (!d || !d.undo.length) return;
    d.redo.push(snapshot(d.rects));
    d.rects = d.undo.pop();
    pruneSelection();
    updateThumb(d);
    render();
    updateUI();
  }

  function redo() {
    const d = currentDoc();
    if (!d || !d.redo.length) return;
    d.undo.push(snapshot(d.rects));
    d.rects = d.redo.pop();
    pruneSelection();
    updateThumb(d);
    render();
    updateUI();
  }

  function applyCanvasSize() {
    const d = currentDoc();
    if (!d) return;
    canvas.style.width = Math.round(d.img.naturalWidth * scale) + 'px';
    canvas.style.height = Math.round(d.img.naturalHeight * scale) + 'px';
  }

  function setZoom(next, anchorX, anchorY) {
    if (!currentDoc()) return;
    const anchored = anchorX != null && anchorY != null;
    const before = anchored ? canvas.getBoundingClientRect() : null;
    const px = anchored && before.width ? (anchorX - before.left) / before.width : 0.5;
    const py = anchored && before.height ? (anchorY - before.top) / before.height : 0.5;
    scale = clamp(next, 0.01, 12);
    applyCanvasSize();
    if (anchored) {
      const after = canvas.getBoundingClientRect();
      stage.scrollLeft += (after.left + px * after.width) - anchorX;
      stage.scrollTop += (after.top + py * after.height) - anchorY;
    }
    updateUI();
    render();
  }

  function zoomFromCenter(factor) {
    const rect = stage.getBoundingClientRect();
    setZoom(scale * factor, rect.left + rect.width / 2, rect.top + rect.height / 2);
  }

  function fitZoom() {
    const d = currentDoc();
    if (!d) return;
    const w = Math.max(120, stage.clientWidth - 96);
    const h = Math.max(120, stage.clientHeight - 96);
    scale = Math.min(1, w / d.img.naturalWidth, h / d.img.naturalHeight);
    setZoom(scale);
    stage.scrollLeft = 0;
    stage.scrollTop = 0;
  }

  function flashStatus(message) {
    statusHint.textContent = message;
    statusHint.classList.add('flash');
    window.clearTimeout(flashTimer);
    flashTimer = window.setTimeout(function () {
      statusHint.textContent = statusHintDefault;
      statusHint.classList.remove('flash');
    }, 2400);
  }

  function abortActiveOperation(finalize) {
    const d = currentDoc();
    const before = moving ? moving.before : (resizing ? resizing.before : (rotating ? rotating.before : null));
    if (!finalize) {
      if (d && moving) d.rects = moving.before;
      if (d && resizing) d.rects = resizing.before;
      if (d && rotating) d.rects = rotating.before;
    }
    drawing = null;
    moving = null;
    resizing = null;
    rotating = null;
    if (activePointerId !== null && canvas.hasPointerCapture(activePointerId)) {
      canvas.releasePointerCapture(activePointerId);
    }
    activePointerId = null;
    if (finalize && before) {
      finalizeDirectOperation(before);
    } else {
      render();
      updateUI();
    }
  }

  function pinchSnapshot(ids) {
    const a = touchPoints.get(ids[0]);
    const b = touchPoints.get(ids[1]);
    if (!a || !b) return null;
    return {
      dist: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
      mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
    };
  }

  function startPinch(ids) {
    const snap = pinchSnapshot(ids);
    if (!snap) return;
    abortActiveOperation(true);
    pinch = {
      ids: ids,
      dist: snap.dist,
      mid: snap.mid,
      scale: scale,
      scrollLeft: stage.scrollLeft,
      scrollTop: stage.scrollTop
    };
  }

  function updatePinch() {
    if (!pinch) return;
    const snap = pinchSnapshot(pinch.ids);
    if (!snap) return;
    const next = clamp(pinch.scale * snap.dist / pinch.dist, 0.01, 12);
    scale = pinch.scale;
    applyCanvasSize();
    stage.scrollLeft = pinch.scrollLeft;
    stage.scrollTop = pinch.scrollTop;
    setZoom(next, pinch.mid.x, pinch.mid.y);
    stage.scrollLeft -= snap.mid.x - pinch.mid.x;
    stage.scrollTop -= snap.mid.y - pinch.mid.y;
  }

  function updateReadouts(preview, withAngle) {
    let text = '—';
    if (preview) {
      text = Math.round(preview.w) + ' × ' + Math.round(preview.h);
      if (withAngle && preview.angle) text += ' · ' + Math.round(preview.angle) + '°';
    } else if (selected.size === 1) {
      const r = selectedRects()[0];
      if (r) {
        text = Math.round(r.w) + ' × ' + Math.round(r.h);
        if (r.angle) text += ' · ' + Math.round(r.angle) + '°';
      }
    } else if (selected.size > 1) {
      text = selected.size + ' 个选中';
    }
    selectionInfo.textContent = text;
  }

  function updateUI() {
    const d = currentDoc();
    const has = !!d;

    ui.save.disabled = !has;
    ui.copy.disabled = !has;
    ui.jsonExport.disabled = !has;
    ui.zip.disabled = docs.length < 2;
    ui.menu.disabled = !has;
    ui.loadMenu.disabled = !has;
    ui.applyCurrent.disabled = !has || docs.length < 2 || d.rects.length === 0;
    ui.undo.disabled = !has || !d.undo.length;
    ui.redo.disabled = !has || !d.redo.length;
    ui.remove.disabled = selected.size === 0;
    ui.clear.disabled = !has || d.rects.length === 0;
    ui.zoomIn.disabled = !has;
    ui.zoomOut.disabled = !has;
    ui.fit.disabled = !has;

    ui.draw.classList.toggle('btn-active', tool === 'draw');
    ui.select.classList.toggle('btn-active', tool === 'select');
    canvas.classList.toggle('mode-draw', tool === 'draw');
    canvas.classList.toggle('mode-select', tool === 'select');

    zoomLabel.textContent = Math.round(scale * 100) + '%';
    imageInfo.textContent = has
      ? d.img.naturalWidth + ' × ' + d.img.naturalHeight + (docs.length > 1 ? ' · ' + (currentIndex + 1) + '/' + docs.length : '')
      : '—';
    maskInfo.textContent = has ? d.rects.length + ' 个遮罩' : '0 个遮罩';
    updateReadouts(drawing ? normalizeRect(drawing.sx, drawing.sy, drawing.cx, drawing.cy) : null);
  }

  function localHandlePositions(r) {
    const xs = [r.x, r.x + r.w / 2, r.x + r.w];
    const ys = [r.y, r.y + r.h / 2, r.y + r.h];
    const offset = 28 / scale;
    const margin = 6 / scale;
    let desired = toGlobal({ x: xs[1], y: ys[0] - offset }, r);
    if (desired.y < margin) {
      desired = toGlobal({ x: xs[1], y: ys[2] + offset }, r);
    }
    const mx = Math.min(margin, canvas.width / 2);
    const my = Math.min(margin, canvas.height / 2);
    const rot = toLocal({
      x: clamp(desired.x, mx, canvas.width - mx),
      y: clamp(desired.y, my, canvas.height - my)
    }, r);
    return [
      { name: 'nw', x: xs[0], y: ys[0] },
      { name: 'n', x: xs[1], y: ys[0] },
      { name: 'ne', x: xs[2], y: ys[0] },
      { name: 'w', x: xs[0], y: ys[1] },
      { name: 'e', x: xs[2], y: ys[1] },
      { name: 'sw', x: xs[0], y: ys[2] },
      { name: 's', x: xs[1], y: ys[2] },
      { name: 'se', x: xs[2], y: ys[2] },
      { name: 'rot', x: rot.x, y: rot.y }
    ];
  }

  function handlePositions(r) {
    return localHandlePositions(r).map(function (h) {
      return Object.assign({}, h, toGlobal(h, r));
    });
  }

  function render() {
    const d = currentDoc();
    if (!d) return;

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(d.img, 0, 0);

    d.rects.forEach(function (r) {
      const center = rectCenter(r);
      ctx.save();
      ctx.translate(center.x, center.y);
      ctx.rotate((r.angle || 0) * Math.PI / 180);
      ctx.fillStyle = r.color;
      ctx.fillRect(-r.w / 2, -r.h / 2, r.w, r.h);
      ctx.restore();
    });

    if (tool === 'select') {
      selectedRects().forEach(function (r) {
        const center = rectCenter(r);
        ctx.save();
        ctx.translate(center.x, center.y);
        ctx.rotate((r.angle || 0) * Math.PI / 180);
        ctx.lineWidth = 1 / scale;
        ctx.setLineDash([4 / scale, 3 / scale]);
        ctx.strokeStyle = '#111';
        ctx.strokeRect(-r.w / 2, -r.h / 2, r.w, r.h);
        ctx.restore();
      });

      if (selected.size === 1) {
        const r = selectedRects()[0];
        if (r) {
          const handles = handlePositions(r);
          const size = 8 / scale;
          ctx.save();
          ctx.lineWidth = 1 / scale;
          ctx.fillStyle = '#fff';
          ctx.strokeStyle = '#111';
          handles.filter(function (h) { return h.name !== 'rot'; }).forEach(function (h) {
            ctx.fillRect(h.x - size / 2, h.y - size / 2, size, size);
            ctx.strokeRect(h.x - size / 2, h.y - size / 2, size, size);
          });
          ctx.restore();

          const rot = handles.find(function (h) { return h.name === 'rot'; });
          if (rot) {
            const anchor = toGlobal({ x: r.x + r.w / 2, y: r.y + r.h / 2 }, r);
            ctx.save();
            ctx.lineWidth = 1 / scale;
            ctx.strokeStyle = '#e0b400';
            ctx.beginPath();
            ctx.moveTo(anchor.x, anchor.y);
            ctx.lineTo(rot.x, rot.y);
            ctx.stroke();
            ctx.beginPath();
            ctx.arc(rot.x, rot.y, 5 / scale, 0, Math.PI * 2);
            ctx.fillStyle = '#f5cc00';
            ctx.fill();
            ctx.strokeStyle = '#111';
            ctx.stroke();
            ctx.restore();
          }
        }
      }
    }

    if (drawing) {
      const preview = normalizeRect(drawing.sx, drawing.sy, drawing.cx, drawing.cy);
      ctx.fillStyle = color;
      ctx.fillRect(preview.x, preview.y, preview.w, preview.h);
      ctx.save();
      ctx.lineWidth = 1 / scale;
      ctx.setLineDash([4 / scale, 3 / scale]);
      ctx.strokeStyle = '#111';
      ctx.strokeRect(preview.x, preview.y, preview.w, preview.h);
      ctx.restore();
    }
  }

  function pointFromEvent(event) {
    const bounds = canvas.getBoundingClientRect();
    const x = (event.clientX - bounds.left - canvas.clientLeft) / canvas.clientWidth * canvas.width;
    const y = (event.clientY - bounds.top - canvas.clientTop) / canvas.clientHeight * canvas.height;
    return {
      x: clamp(x, 0, canvas.width),
      y: clamp(y, 0, canvas.height)
    };
  }

  function hitRect(point) {
    const d = currentDoc();
    if (!d) return null;
    for (let i = d.rects.length - 1; i >= 0; i--) {
      const r = d.rects[i];
      const local = toLocal(point, r);
      if (local.x >= r.x && local.x <= r.x + r.w && local.y >= r.y && local.y <= r.y + r.h) {
        return r;
      }
    }
    return null;
  }

  function handleAt(point, wide) {
    if (tool !== 'select' || selected.size !== 1) return null;
    const r = selectedRects()[0];
    if (!r) return null;
    const local = toLocal(point, r);
    const tolerance = (wide ? 16 : 9) / scale;
    const found = localHandlePositions(r).find(function (h) {
      return Math.abs(local.x - h.x) <= tolerance && Math.abs(local.y - h.y) <= tolerance;
    });
    return found ? found.name : null;
  }

  function cursorForHandle(name) {
    if (name === 'rot') return 'grab';
    if (name === 'nw' || name === 'se') return 'nwse-resize';
    if (name === 'ne' || name === 'sw') return 'nesw-resize';
    if (name === 'n' || name === 's') return 'ns-resize';
    if (name === 'e' || name === 'w') return 'ew-resize';
    return 'default';
  }

  function resizeRect(start, handle, point) {
    const minSize = 4;
    const local = toLocal(point, start);
    const oldCenter = rectCenter(start);
    let left = start.x;
    let top = start.y;
    let right = start.x + start.w;
    let bottom = start.y + start.h;

    if (handle.indexOf('w') >= 0) left = local.x;
    if (handle.indexOf('e') >= 0) right = local.x;
    if (handle.indexOf('n') >= 0) top = local.y;
    if (handle.indexOf('s') >= 0) bottom = local.y;

    left = clamp(left, 0, Math.max(0, right - minSize));
    right = clamp(right, left + minSize, canvas.width);
    top = clamp(top, 0, Math.max(0, bottom - minSize));
    bottom = clamp(bottom, top + minSize, canvas.height);

    const localCenter = { x: (left + right) / 2, y: (top + bottom) / 2 };
    const center = rotatePoint(localCenter, oldCenter, start.angle || 0);
    const w = right - left;
    const h = bottom - top;
    return {
      x: clamp(center.x - w / 2, 0, canvas.width - w),
      y: clamp(center.y - h / 2, 0, canvas.height - h),
      w: w,
      h: h,
      angle: start.angle || 0
    };
  }

  function rectsChanged(before, after) {
    return before.some(function (r, index) {
      const next = after[index];
      return !next || r.x !== next.x || r.y !== next.y || r.w !== next.w || r.h !== next.h || r.angle !== next.angle;
    });
  }

  function finalizeDirectOperation(before) {
    const d = currentDoc();
    if (!d || !before) return;
    if (rectsChanged(before, d.rects)) {
      d.undo.push(before);
      if (d.undo.length > 100) d.undo.shift();
      d.redo = [];
    }
    pruneSelection();
    updateThumb(d);
    render();
    updateUI();
  }

  function deleteSelected() {
    if (!selected.size) return;
    const d = currentDoc();
    commit(d.rects.filter(function (r) { return !selected.has(r.id); }));
    selected.clear();
    updateUI();
  }

  function nudge(dx, dy) {
    const targets = selectedRects();
    if (!targets.length) return;
    const ids = new Set(targets.map(function (r) { return r.id; }));
    const d = currentDoc();
    commit(d.rects.map(function (r) {
      if (!ids.has(r.id)) return r;
      return {
        id: r.id,
        x: clamp(r.x + dx, 0, canvas.width - r.w),
        y: clamp(r.y + dy, 0, canvas.height - r.h),
        w: r.w,
        h: r.h,
        angle: r.angle || 0,
        color: r.color
      };
    }));
  }

  function duplicateSelected() {
    const targets = selectedRects();
    if (!targets.length) return;
    const d = currentDoc();
    const copies = targets.map(function (r) {
      return {
        id: nextId++,
        x: clamp(r.x + 10, 0, canvas.width - r.w),
        y: clamp(r.y + 10, 0, canvas.height - r.h),
        w: r.w,
        h: r.h,
        angle: r.angle || 0,
        color: r.color
      };
    });
    commit(d.rects.concat(copies));
    selected = new Set(copies.map(function (r) { return r.id; }));
    updateUI();
    render();
  }

  function selectAll() {
    const d = currentDoc();
    if (!d) return;
    selected = new Set(d.rects.map(function (r) { return r.id; }));
    render();
    updateUI();
  }

  function applyCurrentToAll() {
    const source = currentDoc();
    if (!source || docs.length < 2 || !source.rects.length) return;

    docs.forEach(function (d) {
      if (d === source) return;
      const sx = d.img.naturalWidth / source.img.naturalWidth;
      const sy = d.img.naturalHeight / source.img.naturalHeight;
      const rects = source.rects.map(function (r) {
        return {
          id: nextId++,
          x: clamp(Math.round(r.x * sx), 0, d.img.naturalWidth),
          y: clamp(Math.round(r.y * sy), 0, d.img.naturalHeight),
          w: clamp(Math.round(r.w * sx), 1, d.img.naturalWidth),
          h: clamp(Math.round(r.h * sy), 1, d.img.naturalHeight),
          angle: r.angle || 0,
          color: r.color
        };
      }).map(function (r) {
        r.x = clamp(r.x, 0, d.img.naturalWidth - r.w);
        r.y = clamp(r.y, 0, d.img.naturalHeight - r.h);
        return r;
      });
      d.undo.push(snapshot(d.rects));
      if (d.undo.length > 100) d.undo.shift();
      d.redo = [];
      d.rects = rects;
      updateThumb(d);
    });

    render();
    updateUI();
    flashStatus('已应用到全部 ' + docs.length + ' 张图片');
  }

  function fileToDoc(file) {
    return new Promise(function (resolve, reject) {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = function () {
        URL.revokeObjectURL(url);
        const doc = {
          img: img,
          name: (file.name || 'image').replace(/\.[^.]+$/, ''),
          rects: [],
          undo: [],
          redo: []
        };
        updateThumb(doc);
        resolve(doc);
      };
      img.onerror = function () {
        URL.revokeObjectURL(url);
        reject(new Error('无法读取图片：' + file.name));
      };
      img.src = url;
    });
  }

  function loadFiles(fileList) {
    const files = Array.prototype.slice.call(fileList).filter(function (file) {
      // 手机浏览器可能把 HEIC 标成 application/octet-stream 等非图片 MIME，
      // 因此 type 不匹配时仍按扩展名兜底，不能直接丢弃
      return (file.type && file.type.indexOf('image/') === 0)
        || /\.(png|jpe?g|gif|webp|bmp|heic|heif|avif)$/i.test(file.name || '');
    });
    if (!files.length) return;
    const failed = [];
    Promise.all(files.map(function (file) {
      return fileToDoc(file).catch(function (error) {
        failed.push((file.name || '未命名图片') + '：' + (error.message || '无法读取'));
        return null;
      });
    })).then(function (loaded) {
      const ok = loaded.filter(Boolean);
      if (!ok.length) {
        window.alert('图片读取失败：\n' + failed.join('\n'));
        return;
      }
      docs = docs.concat(ok);
      currentIndex = docs.length - ok.length;
      empty.hidden = true;
      canvas.hidden = false;
      renderFilmstrip();
      switchTo(currentIndex);
      if (failed.length) flashStatus('已载入 ' + ok.length + ' 张，' + failed.length + ' 张无法读取');
    });
  }

  function renderFilmstrip() {
    if (docs.length < 2) {
      filmstrip.hidden = true;
      filmstrip.innerHTML = '';
      return;
    }
    filmstrip.hidden = false;
    filmstrip.innerHTML = '';
    docs.forEach(function (d, index) {
      const item = document.createElement('div');
      item.className = 'thumb-item';
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'thumb' + (index === currentIndex ? ' thumb-active' : '');
      const image = document.createElement('img');
      image.src = d.thumb;
      image.alt = d.name;
      const label = document.createElement('div');
      label.textContent = (index + 1) + ' ' + d.name.slice(0, 6);
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'thumb-remove';
      remove.textContent = '×';
      remove.title = '移除';
      remove.addEventListener('click', function () { removeDoc(index); });
      button.appendChild(image);
      button.appendChild(label);
      button.addEventListener('click', function () { switchTo(index); });
      item.appendChild(button);
      item.appendChild(remove);
      filmstrip.appendChild(item);
    });
  }

  function switchTo(index) {
    const d = docs[index];
    if (!d) return;
    currentIndex = index;
    selected.clear();
    drawing = null;
    moving = null;
    resizing = null;
    rotating = null;
    if (activePointerId !== null && canvas.hasPointerCapture(activePointerId)) {
      canvas.releasePointerCapture(activePointerId);
    }
    activePointerId = null;
    touchPoints.clear();
    pinch = null;
    canvas.width = d.img.naturalWidth;
    canvas.height = d.img.naturalHeight;
    empty.hidden = true;
    canvas.hidden = false;
    fitZoom();
    stage.scrollLeft = 0;
    stage.scrollTop = 0;
    renderFilmstrip();
    render();
    updateUI();
  }

  function removeDoc(index) {
    docs.splice(index, 1);
    if (!docs.length) {
      currentIndex = 0;
      canvas.hidden = true;
      empty.hidden = false;
      selected.clear();
      renderFilmstrip();
      updateUI();
      return;
    }
    const next = index <= currentIndex ? Math.max(0, currentIndex - 1) : currentIndex;
    switchTo(next);
  }

  function outputFactor(d) {
    const limit = parseInt(maxEdge.value, 10);
    if (!limit || limit <= 0) return 1;
    return Math.min(1, limit / Math.max(d.img.naturalWidth, d.img.naturalHeight));
  }

  function renderToCanvas(d, factor, isJpeg) {
    const output = document.createElement('canvas');
    output.width = Math.max(1, Math.round(d.img.naturalWidth * factor));
    output.height = Math.max(1, Math.round(d.img.naturalHeight * factor));
    const out = output.getContext('2d');
    if (isJpeg) {
      out.fillStyle = '#ffffff';
      out.fillRect(0, 0, output.width, output.height);
    }
    out.drawImage(d.img, 0, 0, output.width, output.height);
    d.rects.forEach(function (r) {
      const center = rectCenter(r);
      out.save();
      out.translate(center.x * factor, center.y * factor);
      out.rotate((r.angle || 0) * Math.PI / 180);
      out.fillStyle = r.color;
      out.fillRect(-r.w * factor / 2, -r.h * factor / 2, r.w * factor, r.h * factor);
      out.restore();
    });
    return output;
  }

  function canvasToBlob(target, type, quality) {
    return new Promise(function (resolve) {
      target.toBlob(resolve, type, quality);
    });
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  async function exportSingle() {
    const d = currentDoc();
    if (!d) return;
    const isJpeg = formatSelect.value === 'jpeg';
    const type = isJpeg ? 'image/jpeg' : 'image/png';
    const output = renderToCanvas(d, outputFactor(d), isJpeg);
    const blob = await canvasToBlob(output, type, 0.92);
    if (blob) {
      downloadBlob(blob, d.name + '-masked.' + (isJpeg ? 'jpg' : 'png'));
      flashStatus('已导出图片');
    }
  }

  async function copyToClipboard() {
    const d = currentDoc();
    if (!d) return;
    const output = renderToCanvas(d, outputFactor(d), false);
    const blob = await canvasToBlob(output, 'image/png');
    if (!blob) return;
    try {
      if (!navigator.clipboard || !window.ClipboardItem) throw new Error('unsupported');
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      flashStatus('已导出至剪切板');
    } catch (error) {
      downloadBlob(blob, d.name + '-masked.png');
      flashStatus('剪切板不可用，已改为下载');
    }
  }

  function docToJSON(d) {
    return {
      version: 1,
      name: d.name,
      width: d.img.naturalWidth,
      height: d.img.naturalHeight,
      masks: d.rects.map(function (r) {
        return {
          x: Math.round(r.x), y: Math.round(r.y),
          w: Math.round(r.w), h: Math.round(r.h),
          angle: Math.round(r.angle || 0),
          color: r.color
        };
      })
    };
  }

  function exportJSON() {
    const d = currentDoc();
    if (!d) return;
    const blob = new Blob([JSON.stringify(docToJSON(d), null, 2)], { type: 'application/json' });
    downloadBlob(blob, d.name + '-masks.json');
  }

  function importJSONFile(file) {
    const reader = new FileReader();
    reader.onload = function () {
      try {
        const data = JSON.parse(reader.result);
        let meta = data;
        let masks = Array.isArray(data) ? data : data.masks;
        // 打包导出的 masks.json 是 [{name,width,height,masks}, ...]，不是遮罩数组
        if (Array.isArray(data) && data[0] && Array.isArray(data[0].masks)) {
          if (data.length !== 1) {
            window.alert('这是多图打包的遮罩模板，请载入单张导出的模板');
            return;
          }
          meta = data[0];
          masks = meta.masks;
        }
        if (!Array.isArray(masks)) throw new Error('缺少 masks 数组');
        const d = currentDoc();
        if (!d) return;
        const sx = meta.width ? canvas.width / meta.width : 1;
        const sy = meta.height ? canvas.height / meta.height : 1;
        const rects = masks.map(function (r) {
          const w = clamp((Number(r.w) || 0) * sx, 1, canvas.width);
          const h = clamp((Number(r.h) || 0) * sy, 1, canvas.height);
          return {
            id: nextId++,
            x: clamp((Number(r.x) || 0) * sx, 0, canvas.width - w),
            y: clamp((Number(r.y) || 0) * sy, 0, canvas.height - h),
            w: w,
            h: h,
            angle: Number(r.angle) || 0,
            color: r.color || '#000000'
          };
        });
        commit(rects);
        selected.clear();
        updateUI();
        render();
        flashStatus('已载入 ' + rects.length + ' 个遮罩');
      } catch (error) {
        window.alert('遮罩模板无法读取：' + error.message);
      }
    };
    reader.readAsText(file);
  }

  function crcTable() {
    if (crcTable.cache) return crcTable.cache;
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      table[n] = c >>> 0;
    }
    crcTable.cache = table;
    return table;
  }

  function crc32(bytes) {
    const table = crcTable();
    let crc = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i++) {
      crc = table[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
    }
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }

  function dosDateTime() {
    const now = new Date();
    const year = Math.max(1980, now.getFullYear());
    return {
      time: (now.getHours() << 11) | (now.getMinutes() << 5) | Math.floor(now.getSeconds() / 2),
      date: ((year - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()
    };
  }

  function buildZip(files) {
    const encoder = new TextEncoder();
    const parts = [];
    const central = [];
    let offset = 0;
    const stamp = dosDateTime();

    files.forEach(function (file) {
      const name = encoder.encode(file.name);
      const data = file.data;
      const crc = crc32(data);
      const local = new Uint8Array(30 + name.length);
      const lv = new DataView(local.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);
      lv.setUint16(6, 0x0800, true);
      lv.setUint16(8, 0, true);
      lv.setUint16(10, stamp.time, true);
      lv.setUint16(12, stamp.date, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, data.length, true);
      lv.setUint32(22, data.length, true);
      lv.setUint16(26, name.length, true);
      lv.setUint16(28, 0, true);
      local.set(name, 30);

      const center = new Uint8Array(46 + name.length);
      const cv = new DataView(center.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true);
      cv.setUint16(12, stamp.time, true);
      cv.setUint16(14, stamp.date, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, data.length, true);
      cv.setUint32(24, data.length, true);
      cv.setUint16(28, name.length, true);
      cv.setUint32(42, offset, true);
      center.set(name, 46);

      parts.push(local, data);
      central.push(center);
      offset += local.length + data.length;
    });

    const centralSize = central.reduce(function (sum, item) { return sum + item.length; }, 0);
    const end = new Uint8Array(22);
    const ev = new DataView(end.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, files.length, true);
    ev.setUint16(10, files.length, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, offset, true);

    return new Blob(parts.concat(central, [end]), { type: 'application/zip' });
  }

  async function exportZip() {
    if (docs.length < 2) return;
    const isJpeg = formatSelect.value === 'jpeg';
    const type = isJpeg ? 'image/jpeg' : 'image/png';
    const extension = isJpeg ? 'jpg' : 'png';
    const files = [];

    for (let i = 0; i < docs.length; i++) {
      const d = docs[i];
      const output = renderToCanvas(d, outputFactor(d), isJpeg);
      const blob = await canvasToBlob(output, type, 0.92);
      if (blob) {
        files.push({
          name: String(i + 1).padStart(2, '0') + '-' + d.name + '-masked.' + extension,
          data: new Uint8Array(await blob.arrayBuffer())
        });
      }
    }

    files.push({
      name: 'masks.json',
      data: new TextEncoder().encode(JSON.stringify(docs.map(docToJSON), null, 2))
    });

    downloadBlob(buildZip(files), 'masked-images.zip');
    flashStatus('已打包 ' + docs.length + ' 张图片');
  }

  function closeMenus() {
    exportMenu.hidden = true;
    loadMenu.hidden = true;
  }

  exportMenuBtn.addEventListener('click', function (event) {
    event.stopPropagation();
    if (exportMenuBtn.disabled) return;
    const shouldOpen = exportMenu.hidden;
    closeMenus();
    exportMenu.hidden = !shouldOpen;
  });

  loadMenuBtn.addEventListener('click', function (event) {
    event.stopPropagation();
    if (loadMenuBtn.disabled) return;
    const shouldOpen = loadMenu.hidden;
    closeMenus();
    loadMenu.hidden = !shouldOpen;
  });

  exportMenu.querySelectorAll('button').forEach(function (button) {
    button.addEventListener('click', closeMenus);
  });

  loadMenu.querySelectorAll('button').forEach(function (button) {
    button.addEventListener('click', closeMenus);
  });

  document.addEventListener('click', function (event) {
    if (!exportMenuWrap.contains(event.target) && !loadMenuWrap.contains(event.target)) {
      closeMenus();
    }
  });

  canvas.addEventListener('pointerdown', function (event) {
    const d = currentDoc();
    if (!d || event.button !== 0) return;

    if (event.pointerType === 'touch') {
      touchPoints.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (!canvas.hasPointerCapture(event.pointerId)) {
        canvas.setPointerCapture(event.pointerId);
      }
      if (touchPoints.size === 2) {
        startPinch(Array.from(touchPoints.keys()));
        return;
      }
      if (touchPoints.size > 2) return;
    }

    if (event.isPrimary === false) return;
    lastPointerType = event.pointerType || 'mouse';
    if (lastPointerType === 'touch') lastTouchAt = performance.now();
    const point = pointFromEvent(event);
    canvas.setPointerCapture(event.pointerId);
    activePointerId = event.pointerId;

    if (tool === 'draw') {
      drawing = { sx: point.x, sy: point.y, cx: point.x, cy: point.y };
      selected.clear();
      render();
      updateUI();
      return;
    }

    const handle = handleAt(point, lastPointerType === 'touch');
    if (handle) {
      const r = selectedRects()[0];
      const startRect = { id: r.id, x: r.x, y: r.y, w: r.w, h: r.h, angle: r.angle || 0, color: r.color };
      const before = snapshot(d.rects);
      if (handle === 'rot') {
        rotating = {
          id: r.id,
          center: rectCenter(r),
          startPointerAngle: Math.atan2(point.y - (r.y + r.h / 2), point.x - (r.x + r.w / 2)),
          startAngle: r.angle || 0,
          before: before
        };
      } else {
        resizing = {
          handle: handle,
          id: r.id,
          start: startRect,
          before: before
        };
      }
      render();
      updateUI();
      return;
    }

    const hit = hitRect(point);
    if (hit) {
      if (event.shiftKey) {
        if (selected.has(hit.id)) selected.delete(hit.id);
        else selected.add(hit.id);
        render();
        updateUI();
        return;
      }
      if (!selected.has(hit.id)) selected = new Set([hit.id]);
      moving = {
        start: point,
        before: snapshot(d.rects),
        origins: d.rects.filter(function (r) { return selected.has(r.id); }).map(function (r) {
          return { id: r.id, x: r.x, y: r.y };
        })
      };
      render();
      updateUI();
      return;
    }

    if (!event.shiftKey) selected.clear();
    render();
    updateUI();
  });

  canvas.addEventListener('pointermove', function (event) {
    const d = currentDoc();
    if (!d) return;

    if (event.pointerType === 'touch' && touchPoints.has(event.pointerId)) {
      touchPoints.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (pinch) {
        updatePinch();
        return;
      }
    }
    if (activePointerId !== null && event.pointerId !== activePointerId) return;
    const point = pointFromEvent(event);

    if (drawing) {
      drawing.cx = point.x;
      drawing.cy = point.y;
      render();
      updateReadouts(normalizeRect(drawing.sx, drawing.sy, drawing.cx, drawing.cy));
      return;
    }

    if (rotating) {
      const delta = Math.atan2(point.y - rotating.center.y, point.x - rotating.center.x) - rotating.startPointerAngle;
      let angle = rotating.startAngle + delta * 180 / Math.PI;
      if (event.shiftKey) angle = Math.round(angle / 15) * 15;
      angle = ((angle % 360) + 360) % 360;
      d.rects = d.rects.map(function (r) {
        if (r.id !== rotating.id) return r;
        return Object.assign({}, r, { angle: angle });
      });
      render();
      const active = d.rects.find(function (r) { return r.id === rotating.id; });
      updateReadouts(active, true);
      return;
    }

    if (resizing) {
      const bounds = resizeRect(resizing.start, resizing.handle, point);
      d.rects = d.rects.map(function (r) {
        if (r.id !== resizing.id) return r;
        return Object.assign({}, r, bounds);
      });
      render();
      updateReadouts(bounds, true);
      return;
    }

    if (moving) {
      const dx = point.x - moving.start.x;
      const dy = point.y - moving.start.y;
      const origins = new Map(moving.origins.map(function (o) { return [o.id, o]; }));
      d.rects = d.rects.map(function (r) {
        const origin = origins.get(r.id);
        if (!origin) return r;
        return Object.assign({}, r, {
          x: clamp(origin.x + dx, 0, canvas.width - r.w),
          y: clamp(origin.y + dy, 0, canvas.height - r.h)
        });
      });
      render();
      const first = d.rects.find(function (r) { return origins.has(r.id); });
      updateReadouts(first);
      return;
    }

    if (tool === 'select') {
      const handle = handleAt(point, event.pointerType === 'touch');
      if (handle) {
        canvas.style.cursor = cursorForHandle(handle);
      } else {
        canvas.style.cursor = hitRect(point) ? 'move' : 'default';
      }
    } else {
      canvas.style.cursor = '';
    }
  });

  canvas.addEventListener('pointerup', function (event) {
    if (event.pointerType === 'touch') {
      if (pinch && pinch.ids.indexOf(event.pointerId) >= 0) pinch = null;
      touchPoints.delete(event.pointerId);
    }
    if (pinch) return;
    if (activePointerId !== null && event.pointerId !== activePointerId) return;
    const d = currentDoc();

    if (drawing) {
      const rect = normalizeRect(drawing.sx, drawing.sy, drawing.cx, drawing.cy);
      drawing = null;
      if (rect.w >= 2 && rect.h >= 2 && d) {
        rect.id = nextId++;
        rect.color = color;
        rect.angle = 0;
        commit(d.rects.concat([rect]));
        selected = new Set([rect.id]);
        updateUI();
        render();
      } else {
        render();
        updateUI();
      }
    }

    if (rotating) {
      const before = rotating.before;
      rotating = null;
      finalizeDirectOperation(before);
    }

    if (resizing) {
      const before = resizing.before;
      resizing = null;
      finalizeDirectOperation(before);
    }

    if (moving) {
      const before = moving.before;
      moving = null;
      finalizeDirectOperation(before);
    }

    if (canvas.hasPointerCapture(event.pointerId)) {
      canvas.releasePointerCapture(event.pointerId);
    }
    activePointerId = null;
  });

  canvas.addEventListener('pointercancel', function (event) {
    if (event.pointerType === 'touch') {
      if (pinch && pinch.ids.indexOf(event.pointerId) >= 0) pinch = null;
      touchPoints.delete(event.pointerId);
    }
    if (pinch) return;
    if (activePointerId !== null && event.pointerId !== activePointerId) return;
    abortActiveOperation();
  });

  canvas.addEventListener('touchstart', function () {
    lastTouchAt = performance.now();
  }, { passive: true });

  window.addEventListener('blur', function () {
    touchPoints.clear();
    pinch = null;
    abortActiveOperation();
  });

  canvas.addEventListener('contextmenu', function (event) {
    event.preventDefault();
    // 手机长按会触发 contextmenu，删除只保留给鼠标右键，避免调整时遮罩被误删。
    // contextmenu 是 MouseEvent，pointerType 不可靠；长按可能超过 1.5 秒，
    // 因此以主输入设备为准，并保留较长时间窗口兜底。
    const source = event.sourceCapabilities;
    const fromTouch = event.pointerType === 'touch'
      || !!(source && source.firesTouchEvents)
      || touchPrimary
      || (lastTouchAt > 0 && performance.now() - lastTouchAt < 8000);
    if (fromTouch || tool !== 'select' || !currentDoc()) return;
    const hit = hitRect(pointFromEvent(event));
    if (hit) {
      selected = new Set([hit.id]);
      deleteSelected();
    }
  });

  stage.addEventListener('wheel', function (event) {
    if (!currentDoc() || !(event.ctrlKey || event.metaKey)) return;
    event.preventDefault();
    const onCanvas = event.target === canvas;
    setZoom(
      scale * (event.deltaY < 0 ? 1.1 : 1 / 1.1),
      onCanvas ? event.clientX : null,
      onCanvas ? event.clientY : null
    );
  }, { passive: false });

  document.addEventListener('keydown', function (event) {
    const tag = event.target.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
    const mod = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();

    if (mod && key === 'z') {
      event.preventDefault();
      if (event.shiftKey) redo(); else undo();
      return;
    }
    if (mod && key === 'y') {
      event.preventDefault();
      redo();
      return;
    }
    if (mod && key === 's') {
      event.preventDefault();
      exportSingle();
      return;
    }
    if (mod && key === 'o') {
      event.preventDefault();
      fileInput.click();
      return;
    }
    if (mod && key === 'c') {
      event.preventDefault();
      duplicateSelected();
      return;
    }
    if (mod && key === 'a') {
      event.preventDefault();
      selectAll();
      return;
    }
    if (mod && event.key === '0') {
      event.preventDefault();
      fitZoom();
      return;
    }
    if (!mod && (event.key === 'Delete' || event.key === 'Backspace')) {
      event.preventDefault();
      deleteSelected();
      return;
    }
    if (!mod && (event.key === 'ArrowLeft' || event.key === 'ArrowRight' || event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      if (!selected.size) return;
      event.preventDefault();
      const step = event.shiftKey ? 10 : 1;
      if (event.key === 'ArrowLeft') nudge(-step, 0);
      if (event.key === 'ArrowRight') nudge(step, 0);
      if (event.key === 'ArrowUp') nudge(0, -step);
      if (event.key === 'ArrowDown') nudge(0, step);
      return;
    }
    if (event.key === 'Escape') {
      closeMenus();
      const d = currentDoc();
      if (d) {
        if (rotating) d.rects = rotating.before;
        if (resizing) d.rects = resizing.before;
        if (moving) d.rects = moving.before;
        if (rotating || resizing || moving) updateThumb(d);
      }
      drawing = null;
      moving = null;
      resizing = null;
      rotating = null;
      if (activePointerId !== null && canvas.hasPointerCapture(activePointerId)) {
        canvas.releasePointerCapture(activePointerId);
      }
      activePointerId = null;
      touchPoints.clear();
      pinch = null;
      selected.clear();
      render();
      updateUI();
    }
  });

  ui.open.addEventListener('click', function () { fileInput.click(); });
  ui.emptyOpen.addEventListener('click', function () { fileInput.click(); });
  ui.save.addEventListener('click', exportSingle);
  ui.copy.addEventListener('click', copyToClipboard);
  ui.zip.addEventListener('click', exportZip);
  ui.undo.addEventListener('click', undo);
  ui.redo.addEventListener('click', redo);
  ui.remove.addEventListener('click', deleteSelected);
  ui.clear.addEventListener('click', function () {
    commit([]);
    selected.clear();
    updateUI();
  });
  ui.draw.addEventListener('click', function () {
    tool = 'draw';
    canvas.style.cursor = '';
    updateUI();
    render();
  });
  ui.select.addEventListener('click', function () {
    tool = 'select';
    updateUI();
    render();
  });
  ui.jsonExport.addEventListener('click', exportJSON);
  ui.jsonImport.addEventListener('click', function () { jsonInput.click(); });
  ui.applyCurrent.addEventListener('click', applyCurrentToAll);
  ui.zoomIn.addEventListener('click', function () { zoomFromCenter(1.25); });
  ui.zoomOut.addEventListener('click', function () { zoomFromCenter(1 / 1.25); });
  ui.fit.addEventListener('click', fitZoom);

  fileInput.addEventListener('change', function () {
    loadFiles(fileInput.files);
    fileInput.value = '';
  });

  jsonInput.addEventListener('change', function () {
    if (jsonInput.files[0]) importJSONFile(jsonInput.files[0]);
    jsonInput.value = '';
  });

  document.querySelectorAll('.swatch').forEach(function (swatch) {
    swatch.addEventListener('click', function () {
      color = swatch.dataset.color;
      document.querySelectorAll('.swatch').forEach(function (item) {
        item.classList.toggle('swatch-active', item === swatch);
      });
    });
  });

  customColor.addEventListener('input', function () {
    color = customColor.value;
    document.querySelectorAll('.swatch').forEach(function (item) {
      item.classList.remove('swatch-active');
    });
  });

  window.addEventListener('dragover', function (event) {
    event.preventDefault();
    stage.classList.add('drag-over');
  });

  window.addEventListener('dragleave', function (event) {
    if (!event.relatedTarget) stage.classList.remove('drag-over');
  });

  window.addEventListener('drop', function (event) {
    event.preventDefault();
    stage.classList.remove('drag-over');
    if (event.dataTransfer && event.dataTransfer.files.length) {
      loadFiles(event.dataTransfer.files);
    }
  });

  document.addEventListener('paste', function (event) {
    const items = event.clipboardData && event.clipboardData.items;
    if (!items) return;
    for (let i = 0; i < items.length; i++) {
      if (items[i].type.indexOf('image/') === 0) {
        const file = items[i].getAsFile();
        if (file) loadFiles([file]);
        break;
      }
    }
  });

  updateUI();
})();
