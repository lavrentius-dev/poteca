function loadSvgText(url) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('GET', url, true);
    xhr.onreadystatechange = function () {
      if (xhr.readyState === 4) {
        // status === 0 is normal for local file:// and Android asset URLs
        if ((xhr.status === 200 || xhr.status === 0) && xhr.responseText) {
          resolve(xhr.responseText);
        } else {
          reject(new Error(`Failed to load ${url} (status: ${xhr.status})`));
        }
      }
    };
    xhr.onerror = () => reject(new Error(`Network/File error loading ${url}`));
    xhr.send();
  });
}

async function initZoomableViewport(viewport) {
  const src = viewport.getAttribute('data-src');
  let svgMarkup = '';

  // 1. Load external SVG via XHR, or fall back to any inline <svg> inside the div
  if (src) {
    try {
      svgMarkup = await loadSvgText(src);
    } catch (err) {
      console.warn(err.message);
      const fallbackSvg = viewport.querySelector('svg');
      if (fallbackSvg) {
        svgMarkup = fallbackSvg.outerHTML;
        fallbackSvg.remove();
      } else {
        viewport.innerHTML = `<div style="padding:16px;color:#666;font-size:13px;">Could not load ${src}</div>`;
        return;
      }
    }
  } else {
    const inlineSvg = viewport.querySelector('svg');
    if (!inlineSvg) return;
    svgMarkup = inlineSvg.outerHTML;
    inlineSvg.remove();
  }

  // 2. Isolate SVG inside Shadow DOM to prevent CSS class & <defs> ID collisions
  const host = document.createElement('div');
  host.style.cssText = 'width:100%; height:100%; pointer-events:none;';
  viewport.appendChild(host);

  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = `
    <style>
      :host { display: block; width: 100%; height: 100%; }
      svg { width: 100%; height: 100%; display: block; pointer-events: none; }
    </style>
    ${svgMarkup}
  `;

  const svg = shadow.querySelector('svg');
  if (!svg) return;

  // 3. Read original viewBox coordinates
  const vbAttr = svg.getAttribute('viewBox');
  let origX = 0, origY = 0, origW = 1000, origH = 1000;

  if (vbAttr) {
    const parts = vbAttr.trim().split(/[\s,]+/).map(Number);
    if (parts.length === 4) {
      [origX, origY, origW, origH] = parts;
    }
  }

  svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  svg.removeAttribute('width');
  svg.removeAttribute('height');

  let curX = origX;
  let curY = origY;
  let curW = origW;
  let curH = origH;
  const maxZoom = 25;

  function screenToSvg(px, py) {
    const rect = viewport.getBoundingClientRect();
    const boxAspect = rect.width / rect.height;
    const vbAspect = curW / curH;

    let renderW = rect.width;
    let renderH = rect.height;
    let offsetX = 0;
    let offsetY = 0;

    if (vbAspect > boxAspect) {
      renderH = rect.width / vbAspect;
      offsetY = (rect.height - renderH) / 2;
    } else {
      renderW = rect.height * vbAspect;
      offsetX = (rect.width - renderW) / 2;
    }

    return {
      x: curX + ((px - offsetX) / renderW) * curW,
      y: curY + ((py - offsetY) / renderH) * curH,
      unitsPerPxX: curW / renderW,
      unitsPerPxY: curH / renderH
    };
  }

  function applyViewBox() {
    if (curW >= origW * 0.99) {
      curX = origX;
      curY = origY;
      curW = origW;
      curH = origH;
    } else {
      curX = Math.max(origX, Math.min(origX + origW - curW, curX));
      curY = Math.max(origY, Math.min(origY + origH - curH, curY));
    }
    svg.setAttribute('viewBox', `${curX} ${curY} ${curW} ${curH}`);
  }

  function zoomAt(factor, centerX, centerY) {
    const minW = origW / maxZoom;
    const nextW = Math.min(origW, Math.max(minW, curW / factor));
    const nextH = nextW * (origH / origW);

    const zoomCenter = screenToSvg(centerX, centerY);
    const ratioW = nextW / curW;
    const ratioH = nextH / curH;

    curX = zoomCenter.x - (zoomCenter.x - curX) * ratioW;
    curY = zoomCenter.y - (zoomCenter.y - curY) * ratioH;
    curW = nextW;
    curH = nextH;

    applyViewBox();
  }

  function resetView() {
    curX = origX;
    curY = origY;
    curW = origW;
    curH = origH;
    applyViewBox();
  }

  // 4. Add On-Screen Controls (+ / - / Reset)
  const controls = document.createElement('div');
  controls.className = 'svg-controls';
  controls.innerHTML = `
    <button type="button" data-action="in" aria-label="Zoom In">+</button>
    <button type="button" data-action="out" aria-label="Zoom Out">&minus;</button>
    <button type="button" data-action="reset" aria-label="Reset Zoom">Reset</button>
  `;

  // Stop clicks/touches on buttons from starting a drag gesture
  controls.addEventListener('mousedown', (e) => e.stopPropagation());
  controls.addEventListener('touchstart', (e) => e.stopPropagation(), { passive: true });

  controls.addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    viewport.focus();
    const cx = viewport.clientWidth / 2;
    const cy = viewport.clientHeight / 2;

    if (btn.dataset.action === 'in') zoomAt(1.35, cx, cy);
    if (btn.dataset.action === 'out') zoomAt(0.75, cx, cy);
    if (btn.dataset.action === 'reset') resetView();
  });

  viewport.appendChild(controls);

  // 5. Mouse Wheel Zoom
  viewport.addEventListener('wheel', (e) => {
    e.preventDefault();
    const rect = viewport.getBoundingClientRect();
    const mouseX = e.clientX - rect.left;
    const mouseY = e.clientY - rect.top;
    zoomAt(e.deltaY < 0 ? 1.2 : 0.8, mouseX, mouseY);
  }, { passive: false });

  // 6. Mouse Click & Drag Pan
  let isDragging = false;
  let startX = 0;
  let startY = 0;

  viewport.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    viewport.focus();
    isDragging = true;
    startX = e.clientX;
    startY = e.clientY;
  });

  window.addEventListener('mousemove', (e) => {
    if (!isDragging) return;
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    startX = e.clientX;
    startY = e.clientY;

    const scaleInfo = screenToSvg(0, 0);
    curX -= dx * scaleInfo.unitsPerPxX;
    curY -= dy * scaleInfo.unitsPerPxY;
    applyViewBox();
  });

  window.addEventListener('mouseup', () => {
    isDragging = false;
  });

  // 7. Keyboard Zoom & Pan
  viewport.addEventListener('keydown', (e) => {
    const cx = viewport.clientWidth / 2;
    const cy = viewport.clientHeight / 2;
    const panStep = curW * 0.1;

    switch (e.key) {
      case '+':
      case '=':
        e.preventDefault();
        zoomAt(1.25, cx, cy);
        break;
      case '-':
      case '_':
        e.preventDefault();
        zoomAt(0.8, cx, cy);
        break;
      case '0':
        e.preventDefault();
        resetView();
        break;
      case 'ArrowLeft':
        e.preventDefault();
        curX -= panStep;
        applyViewBox();
        break;
      case 'ArrowRight':
        e.preventDefault();
        curX += panStep;
        applyViewBox();
        break;
      case 'ArrowUp':
        e.preventDefault();
        curY -= panStep;
        applyViewBox();
        break;
      case 'ArrowDown':
        e.preventDefault();
        curY += panStep;
        applyViewBox();
        break;
    }
  });

  // 8. Android Two-Finger Touch Pan & Zoom
  let prevDist = null;
  let prevMid = null;

  function getDistance(t1, t2) {
    return Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
  }

  function getMidpoint(t1, t2) {
    const rect = viewport.getBoundingClientRect();
    return {
      x: ((t1.clientX + t2.clientX) / 2) - rect.left,
      y: ((t1.clientY + t2.clientY) / 2) - rect.top
    };
  }

  viewport.addEventListener('touchstart', (e) => {
    if (e.touches.length === 2) {
      prevDist = getDistance(e.touches[0], e.touches[1]);
      prevMid = getMidpoint(e.touches[0], e.touches[1]);
    }
  }, { passive: false });

  viewport.addEventListener('touchmove', (e) => {
    if (e.touches.length !== 2) return;
    e.preventDefault();

    const currDist = getDistance(e.touches[0], e.touches[1]);
    const currMid = getMidpoint(e.touches[0], e.touches[1]);

    if (prevDist && prevMid) {
      const svgAnchor = screenToSvg(prevMid.x, prevMid.y);
      const newAnchor = screenToSvg(currMid.x, currMid.y);

      curX -= (newAnchor.x - svgAnchor.x);
      curY -= (newAnchor.y - svgAnchor.y);

      zoomAt(currDist / prevDist, currMid.x, currMid.y);
    }

    prevDist = currDist;
    prevMid = currMid;
  }, { passive: false });

  viewport.addEventListener('touchend', (e) => {
    if (e.touches.length < 2) {
      prevDist = null;
      prevMid = null;
    }
  });

  viewport.addEventListener('touchcancel', () => {
    prevDist = null;
    prevMid = null;
  });
}

document.addEventListener('DOMContentLoaded', () => {
  document.querySelectorAll('.svg-viewport').forEach(initZoomableViewport);
});
