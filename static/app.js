(() => {
  // Leave empty when run.html is served by your Node server (same origin).
  // If testing via VS Code Live Server, set this to e.g. 'http://localhost:3000'.
  const API_BASE = '';

  const appView = document.getElementById('app-view');
  const refreshBtn = document.getElementById('refresh-btn');
  const searchInput = document.getElementById('search-input');
  const filterButtons = document.querySelectorAll('#app-view .filter-btn');
  const statusText = document.getElementById('status-text');
  const appError = document.getElementById('app-error');

  const workspace = document.querySelector('#app-view .workspace');
  const emailListEl = document.getElementById('email-list');
  const emptyListEl = document.getElementById('empty-list');
  const loadMoreWrap = document.getElementById('load-more-wrap');
  const loadMoreBtn = document.getElementById('load-more-btn');
  const detailPlaceholder = document.getElementById('detail-placeholder');
  const detailContent = document.getElementById('detail-content');
  const backBtn = document.getElementById('back-btn');
  const detailSubject = document.getElementById('detail-subject');
  const detailFrom = document.getElementById('detail-from');
  const detailTo = document.getElementById('detail-to');
  const detailDate = document.getElementById('detail-date');
  const detailAttachments = document.getElementById('detail-attachments');
  const detailLoading = document.getElementById('detail-loading');
  const detailHtml = document.getElementById('detail-html');
  const detailText = document.getElementById('detail-text');

  if (!appView || !refreshBtn || !searchInput || !emailListEl || !workspace || !appError || !detailContent) {
    console.warn('Support Emails elements not found on this page.');
    return;
  }

  let allEmails = [];
  let selectedId = null;
  let activeFilter = 'all';
  let currentMailbox = '';
  let nextCursor = null;
  let inboxTotal = null;
  let lastUpdatedText = '';
  let hasLoadedMore = false;
  let usingPreviewData = false;
  let activeDetailController = null;
  const detailCache = new Map();

  // ---- Enlarged Email Popup (Desktop > 768px) ----
  const detailHeader = detailContent.querySelector('.detail-header');

  const popupBackdrop = document.createElement('div');
  popupBackdrop.className = 'detail-popup-backdrop';
  appView.appendChild(popupBackdrop);

  const expandBtn = document.createElement('button');
  expandBtn.type = 'button';
  expandBtn.id = 'expand-detail-btn';
  expandBtn.className = 'btn btn-secondary expand-btn';
  expandBtn.textContent = '⤢ Enlarge';
  if (detailHeader) {
    detailHeader.insertBefore(expandBtn, detailHeader.firstChild);
  }

  function openDetailPopup() {
    if (window.innerWidth > 768 && !detailContent.hidden) {
      appView.classList.add('detail-popup-open');
    }
  }

  function closeDetailPopup() {
    appView.classList.remove('detail-popup-open');
  }

  expandBtn.addEventListener('click', openDetailPopup);
  popupBackdrop.addEventListener('click', closeDetailPopup);

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && appView.classList.contains('detail-popup-open')) {
      closeDetailPopup();
    }
  });

  window.addEventListener('resize', () => {
    if (window.innerWidth <= 768) {
      closeDetailPopup();
    }
  });

  // Used only when clicking "Load sample preview" after an API error
  const SAMPLE_EMAILS = [
    {
      id: 'sample-1',
      subject: 'ROMIL Jewellery – Tally synchronization error',
      fromName: 'Palak Shah',
      fromAddress: 'palak.shah@company.com',
      toAddresses: ['support@asapadvisors.co.in'],
      receivedDateTime: new Date().toISOString(),
      bodyPreview: 'Sync stopped after the latest patch update. Please check database port configuration.',
      bodyType: 'text',
      bodyContent: 'Hi Team,\n\nTally synchronization stopped for ROMIL Jewellery after the latest patch update. Could you please check the database port configuration and confirm?\n\nRegards,\nPalak',
      isRead: false,
      hasAttachments: true,
      attachments: [],
    },
    {
      id: 'sample-2',
      subject: 'BCCB – Monthly GST report export pending',
      fromName: 'Parag Jogi',
      fromAddress: 'parag.jogi@company.com',
      toAddresses: ['support@asapadvisors.co.in'],
      receivedDateTime: new Date(Date.now() - 86400 * 1000).toISOString(),
      bodyPreview: 'GSTR-1 export is showing a timeout when filtering the full quarter.',
      bodyType: 'text',
      bodyContent: 'Hello Support,\n\nThe GSTR-1 export is timing out when selecting the full quarter range. Smaller monthly ranges work fine.\n\nThanks,\nParag',
      isRead: false,
      hasAttachments: false,
      attachments: [],
    },
    {
      id: 'sample-3',
      subject: 'Sheetal Jewellery – License renewal completed',
      fromName: 'Santosh Patil',
      fromAddress: 'santosh.patil@company.com',
      toAddresses: ['support@asapadvisors.co.in'],
      receivedDateTime: new Date(Date.now() - 3 * 86400 * 1000).toISOString(),
      bodyPreview: 'TSS renewal applied and verified on the production server.',
      bodyType: 'text',
      bodyContent: 'Hi,\n\nThe TSS renewal for Sheetal Jewellery has been applied and verified on the production server. Ticket can be marked Completed.\n\nBest,\nSantosh',
      isRead: true,
      hasAttachments: false,
      attachments: [],
    },
  ];

  const ALLOWED_TAGS = new Set([
    'a', 'abbr', 'b', 'blockquote', 'br', 'center', 'code', 'col', 'colgroup',
    'dd', 'del', 'div', 'dl', 'dt', 'em', 'font', 'h1', 'h2', 'h3', 'h4', 'h5',
    'h6', 'hr', 'i', 'img', 'ins', 'li', 'ol', 'p', 'pre', 'q', 's', 'small',
    'span', 'strong', 'sub', 'sup', 'table', 'tbody', 'td', 'tfoot', 'th',
    'thead', 'tr', 'u', 'ul',
  ]);

  const DROP_CONTENT_TAGS = new Set([
    'script', 'style', 'iframe', 'object', 'embed', 'applet', 'form', 'input',
    'button', 'textarea', 'select', 'meta', 'link', 'base', 'title', 'head',
    'svg', 'math', 'noscript', 'template',
  ]);

  const ALLOWED_ATTRS = new Set([
    'href', 'title', 'src', 'alt', 'width', 'height', 'colspan', 'rowspan',
    'align', 'valign', 'border', 'cellpadding', 'cellspacing', 'color', 'size',
    'face', 'style', 'dir',
  ]);

  function apiUrl(path) {
    return `${API_BASE}${path}`;
  }

  function isSafeUrl(value, allowDataImage = false) {
    const trimmed = String(value || '').trim().toLowerCase();
    if (!trimmed) return false;
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://') || trimmed.startsWith('mailto:') || trimmed.startsWith('#')) {
      return true;
    }
    if (allowDataImage && trimmed.startsWith('data:image/')) {
      return true;
    }
    return false;
  }

  function sanitizeStyle(styleValue) {
    const raw = String(styleValue || '');
    if (/expression|url\s*\(|@import|javascript:|vbscript:|behavior\s*:/i.test(raw)) {
      return '';
    }
    return raw
      .split(';')
      .map((part) => part.trim())
      .filter((part) => {
        if (!part) return false;
        const prop = part.split(':')[0].trim().toLowerCase();
        if (['position', 'z-index', 'top', 'left', 'right', 'bottom', 'visibility', 'opacity'].includes(prop)) {
          return false;
        }
        return true;
      })
      .join('; ');
  }

  function sanitizeEmailNode(sourceNode, doc) {
    if (sourceNode.nodeType === Node.TEXT_NODE) {
      return doc.createTextNode(sourceNode.nodeValue || '');
    }
    if (sourceNode.nodeType !== Node.ELEMENT_NODE) {
      return null;
    }

    const tag = sourceNode.tagName.toLowerCase();
    if (DROP_CONTENT_TAGS.has(tag)) {
      return null;
    }

    if (!ALLOWED_TAGS.has(tag)) {
      const frag = doc.createDocumentFragment();
      for (const child of sourceNode.childNodes) {
        const cleanChild = sanitizeEmailNode(child, doc);
        if (cleanChild) frag.appendChild(cleanChild);
      }
      return frag;
    }

    const el = doc.createElement(tag);
    for (const attr of sourceNode.attributes) {
      const name = attr.name.toLowerCase();
      if (name.startsWith('on') || !ALLOWED_ATTRS.has(name)) continue;

      if (name === 'href') {
        if (!isSafeUrl(attr.value, false)) continue;
        el.setAttribute('href', attr.value);
        el.setAttribute('target', '_blank');
        el.setAttribute('rel', 'noopener noreferrer');
      } else if (name === 'src') {
        if (!isSafeUrl(attr.value, true)) continue;
        el.setAttribute('src', attr.value);
        el.setAttribute('referrerpolicy', 'no-referrer');
      } else if (name === 'style') {
        const safe = sanitizeStyle(attr.value);
        if (safe) el.setAttribute('style', safe);
      } else {
        el.setAttribute(name, attr.value);
      }
    }

    for (const child of sourceNode.childNodes) {
      const cleanChild = sanitizeEmailNode(child, doc);
      if (cleanChild) el.appendChild(cleanChild);
    }
    return el;
  }

  function renderSanitizedHtml(htmlContent) {
    detailHtml.replaceChildren();
    const parser = new DOMParser();
    const parsed = parser.parseFromString(String(htmlContent || ''), 'text/html');
    const frag = document.createDocumentFragment();
    for (const child of parsed.body.childNodes) {
      const clean = sanitizeEmailNode(child, document);
      if (clean) frag.appendChild(clean);
    }
    detailHtml.appendChild(frag);
    if (!detailHtml.textContent.trim() && detailHtml.querySelectorAll('img').length === 0) {
      detailHtml.textContent = (parsed.body.textContent || '').trim() || '(Empty message)';
    }
  }

  function showError(message, offerSample = false) {
    appError.replaceChildren();
    if (!message) {
      appError.hidden = true;
      return;
    }

    const msgSpan = document.createElement('span');
    msgSpan.textContent = message;
    appError.appendChild(msgSpan);

    if (offerSample) {
      const sampleBtn = document.createElement('button');
      sampleBtn.type = 'button';
      sampleBtn.className = 'link-btn';
      sampleBtn.style.marginLeft = '8px';
      sampleBtn.textContent = 'Load sample preview';
      sampleBtn.addEventListener('click', loadSamplePreview);
      appError.appendChild(sampleBtn);
    }

    appError.hidden = false;
  }

  async function readJsonSafely(res) {
    const raw = await res.text();
    try {
      return { data: JSON.parse(raw), isJson: true };
    } catch {
      return { data: null, isJson: false };
    }
  }

  function formatFetchHint() {
    if (window.location.protocol === 'file:') {
      return 'run.html was opened directly as a file. Start your Node server and open http://localhost:<PORT>/run.html instead.';
    }
    return `Cannot reach ${apiUrl('/api/it-emails')} from ${window.location.origin}. Make sure your Node server is running with the /api/it-emails route (or set API_BASE in app.js).`;
  }

  function formatShortDate(iso) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    const now = new Date();
    if (date.toDateString() === now.toDateString()) {
      return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    }
    return date.toLocaleDateString([], { month: 'short', day: 'numeric' });
  }

  function formatFullDate(iso) {
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? '' : date.toLocaleString();
  }

  function formatBytes(bytes) {
    const size = Number(bytes) || 0;
    if (size < 1024) return `${size} B`;
    if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
    return `${(size / (1024 * 1024)).toFixed(1)} MB`;
  }

  function updateStatusText() {
    const unreadCount = allEmails.filter((m) => !m.isRead).length;
    const modePart = usingPreviewData ? ' (sample preview)' : '';
    const totalPart = inboxTotal != null ? ` • Inbox total: ${inboxTotal}` : '';
    const updatedPart = lastUpdatedText ? ` • Updated ${lastUpdatedText}` : '';
    statusText.textContent = `${allEmails.length} shown (${unreadCount} unread)${modePart}${totalPart}${updatedPart}`;
    if (loadMoreWrap) {
      loadMoreWrap.hidden = !nextCursor;
    }
  }

  function renderAttachments(messageId, attachments) {
    detailAttachments.replaceChildren();
    if (!Array.isArray(attachments) || attachments.length === 0) {
      detailAttachments.hidden = true;
      return;
    }

    for (const att of attachments) {
      const link = document.createElement('a');
      link.className = 'attachment-link';
      link.href = apiUrl(`/api/it-emails/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(att.id)}`);
      link.download = att.name || 'attachment';

      const nameSpan = document.createElement('span');
      nameSpan.textContent = att.name || 'attachment';

      const sizeSpan = document.createElement('span');
      sizeSpan.className = 'attachment-size';
      sizeSpan.textContent = `(${formatBytes(att.size)})`;

      link.append(nameSpan, sizeSpan);
      detailAttachments.append(link);
    }
    detailAttachments.hidden = false;
  }

  function getFilteredEmails() {
    const query = searchInput.value.trim().toLowerCase();
    return allEmails.filter((mail) => {
      if (activeFilter === 'unread' && mail.isRead) return false;
      if (!query) return true;
      const hay = `${mail.subject} ${mail.fromName} ${mail.fromAddress} ${mail.bodyPreview}`.toLowerCase();
      return hay.includes(query);
    });
  }

  function renderEmailList() {
    const filtered = getFilteredEmails();
    emailListEl.replaceChildren();

    if (filtered.length === 0) {
      emptyListEl.hidden = false;
      return;
    }
    emptyListEl.hidden = true;

    for (const mail of filtered) {
      const li = document.createElement('li');
      li.className = 'email-item';
      if (!mail.isRead) li.classList.add('unread');
      if (mail.id === selectedId) li.classList.add('active');
      li.dataset.id = mail.id;

      const top = document.createElement('div');
      top.className = 'email-item-top';

      const sender = document.createElement('span');
      sender.className = 'email-sender';
      sender.textContent = mail.fromName || mail.fromAddress;

      const time = document.createElement('span');
      time.className = 'email-time';
      time.textContent = formatShortDate(mail.receivedDateTime);

      top.append(sender, time);

      const subjectRow = document.createElement('div');
      subjectRow.className = 'email-subject-row';

      if (!mail.isRead) {
        const dot = document.createElement('span');
        dot.className = 'unread-dot';
        dot.title = 'Unread';
        subjectRow.append(dot);
      }

      const subject = document.createElement('span');
      subject.className = 'email-subject';
      subject.textContent = mail.subject || '(No Subject)';
      subjectRow.append(subject);

      if (mail.hasAttachments) {
        const pill = document.createElement('span');
        pill.className = 'attach-pill';
        pill.textContent = 'Attachment';
        subjectRow.append(pill);
      }

      const preview = document.createElement('div');
      preview.className = 'email-preview';
      preview.textContent = mail.bodyPreview || '';

      li.append(top, subjectRow, preview);
      li.addEventListener('click', () => openEmail(mail));
      emailListEl.append(li);
    }
  }

  function loadSamplePreview() {
    usingPreviewData = true;
    allEmails = SAMPLE_EMAILS.map((m) => ({ ...m }));
    detailCache.clear();
    SAMPLE_EMAILS.forEach((m) => detailCache.set(m.id, { ...m }));
    currentMailbox = 'support@asapadvisors.co.in';
    nextCursor = null;
    inboxTotal = allEmails.length;
    selectedId = null;
    detailContent.hidden = true;
    detailPlaceholder.hidden = false;
    workspace.classList.remove('showing-detail');
    closeDetailPopup();
    lastUpdatedText = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    showError('Viewing local sample preview. Start your Node server with /api/it-emails and click Refresh for live Outlook mail.');
    updateStatusText();
    renderEmailList();
  }

  async function loadEmails(forceRefresh = false) {
    refreshBtn.disabled = true;
    showError('');

    if (window.location.protocol === 'file:' && !API_BASE) {
      showError(formatFetchHint(), true);
      refreshBtn.disabled = false;
      return;
    }

    try {
      const url = apiUrl(forceRefresh ? '/api/it-emails?refresh=1' : '/api/it-emails');
      const res = await fetch(url, { cache: 'no-store' });
      const { data, isJson } = await readJsonSafely(res);

      if (!isJson) {
        showError(`Expected JSON from /api/it-emails (HTTP ${res.status}). Check that this page is served by your Node server with the /api/it-emails route enabled.`, true);
        return;
      }

      if (!res.ok) {
        const msg = data.details ? `${data.error} (${data.details})` : data.error || `Could not load emails (HTTP ${res.status}).`;
        showError(msg, true);
        return;
      }

      usingPreviewData = false;
      allEmails = Array.isArray(data.emails) ? data.emails : [];
      currentMailbox = data.mailbox || '';
      nextCursor = data.nextCursor || null;
      hasLoadedMore = false;
      inboxTotal = data.inboxTotal != null ? data.inboxTotal : allEmails.length;
      lastUpdatedText = data.fetchedAt
        ? new Date(data.fetchedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
        : '';

      if (data.demoMode && Array.isArray(data.missingEnv) && data.missingEnv.length > 0) {
        showError(`Showing sample emails. Add ${data.missingEnv.join(', ')} in .env and restart to load live Outlook mail.`);
      }

      // updateStatusText();
      renderEmailList();
    } catch (err) {
      showError(formatFetchHint(), true);
    } finally {
      refreshBtn.disabled = false;
    }
  }

  async function loadMoreEmails() {
    if (!nextCursor || usingPreviewData) return;
    loadMoreBtn.disabled = true;
    loadMoreBtn.textContent = 'Loading...';
    showError('');

    try {
      const res = await fetch(apiUrl(`/api/it-emails?cursor=${encodeURIComponent(nextCursor)}`), {
        cache: 'no-store',
      });
      const { data, isJson } = await readJsonSafely(res);

      if (!isJson || !res.ok) {
        const msg = data && data.details
          ? `${data.error} (${data.details})`
          : (data && data.error) || `Could not load more emails (HTTP ${res.status}).`;
        showError(msg);
        return;
      }

      const existingIds = new Set(allEmails.map((m) => m.id));
      for (const mail of data.emails || []) {
        if (!existingIds.has(mail.id)) {
          allEmails.push(mail);
          existingIds.add(mail.id);
        }
      }
      nextCursor = data.nextCursor || null;
      hasLoadedMore = true;
      updateStatusText();
      renderEmailList();
    } catch (err) {
      showError('Network error while loading more emails.');
    } finally {
      loadMoreBtn.disabled = false;
      loadMoreBtn.textContent = 'Load more emails';
    }
  }

  function renderEmailDetail(mail) {
    detailSubject.textContent = mail.subject || '(No Subject)';
    detailFrom.textContent = mail.fromName
      ? `${mail.fromName} <${mail.fromAddress}>`
      : mail.fromAddress;
    detailTo.textContent = (mail.toAddresses || []).join(', ') || currentMailbox;
    detailDate.textContent = formatFullDate(mail.receivedDateTime);
    renderAttachments(mail.id, mail.attachments || []);

    detailLoading.hidden = true;

    if (mail.bodyType === 'html') {
      detailText.hidden = true;
      detailText.textContent = '';
      renderSanitizedHtml(mail.bodyContent || '');
      detailHtml.hidden = false;
    } else {
      detailHtml.hidden = true;
      detailHtml.replaceChildren();
      detailText.textContent = mail.bodyContent || '(Empty message)';
      detailText.hidden = false;
    }
  }

  async function openEmail(summary) {
    if (activeDetailController) {
      activeDetailController.abort();
      activeDetailController = null;
    }

    selectedId = summary.id;
    renderEmailList();

    detailPlaceholder.hidden = true;
    detailContent.hidden = false;
    workspace.classList.add('showing-detail');
    openDetailPopup();

    if (detailCache.has(summary.id)) {
      renderEmailDetail(detailCache.get(summary.id));
      return;
    }

    detailSubject.textContent = summary.subject || '(No Subject)';
    detailFrom.textContent = summary.fromName
      ? `${summary.fromName} <${summary.fromAddress}>`
      : summary.fromAddress;
    detailTo.textContent = 'Loading...';
    detailDate.textContent = formatFullDate(summary.receivedDateTime);

    detailLoading.hidden = false;
    detailHtml.hidden = true;
    detailHtml.replaceChildren();
    detailText.hidden = true;
    detailText.textContent = '';
    renderAttachments('', []);

    const controller = new AbortController();
    activeDetailController = controller;

    try {
      const res = await fetch(apiUrl(`/api/it-emails/${encodeURIComponent(summary.id)}`), {
        signal: controller.signal,
        cache: 'no-store',
      });
      const { data: mail, isJson } = await readJsonSafely(res);
      if (selectedId !== summary.id) return;
      if (!isJson || !res.ok) {
        detailLoading.hidden = true;
        detailText.textContent = mail && mail.details
          ? `${mail.error}\n${mail.details}`
          : (mail && mail.error) || `Failed to load message (HTTP ${res.status}).`;
        detailText.hidden = false;
        return;
      }

      detailCache.set(summary.id, mail);
      renderEmailDetail(mail);
    } catch (err) {
      if (err.name === 'AbortError') return;
      detailLoading.hidden = true;
      detailText.textContent = 'Network error while loading email.';
      detailText.hidden = false;
    }
  }

  refreshBtn.addEventListener('click', () => loadEmails(true));
  if (loadMoreBtn) loadMoreBtn.addEventListener('click', loadMoreEmails);
  searchInput.addEventListener('input', renderEmailList);

  for (const btn of filterButtons) {
    btn.addEventListener('click', () => {
      activeFilter = btn.dataset.filter;
      for (const b of filterButtons) b.classList.toggle('active', b === btn);
      renderEmailList();
    });
  }

  if (backBtn) {
    backBtn.addEventListener('click', () => {
      if (appView.classList.contains('detail-popup-open')) {
        closeDetailPopup();
        return;
      }
      workspace.classList.remove('showing-detail');
    });
  }

  loadEmails(false);
  setInterval(() => {
    if (!hasLoadedMore && !usingPreviewData) loadEmails(false);
  }, 60 * 1000);
})();