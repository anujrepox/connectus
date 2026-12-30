// ===== CONFIGURATION =====
const CONFIG = {
  CHUNK_SIZE: 256 * 1024, // 256 KB per chunk
  HIGH_WATER_MARK: 4 * 1024 * 1024, // 4 MB buffer ceiling
  LOW_WATER_MARK: 1 * 1024 * 1024, // resume at 1 MB
  PEER_PREFIX: "qanfo-app-",
  ICE_SERVERS: [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:global.stun.twilio.com:3478" },
  ],
};

const RECEIVE_CONFIG = {
  PROGRESS_INTERVAL_MS: 160,
  STREAM_MIN_BYTES: 50 * 1024 * 1024, // stream large files to disk when supported
  COALESCE_BYTES: 1024 * 1024, // batch small memory chunks before Blob assembly
};

const CTRL_MAGIC = 0x51464331; // "QFC1"
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

// ===== DOM ELEMENTS =====
const tabBtns = document.querySelectorAll(".tab-btn");
const panels = {
  send: document.getElementById("send-panel"),
  receive: document.getElementById("receive-panel"),
};

// Send elements
const dropZone = document.getElementById("drop-zone");
const fileInput = document.getElementById("file-input");
const sendReady = document.getElementById("send-ready");
const sendFileBox = document.getElementById("send-file-box");
const sendFileIcon = document.getElementById("send-file-icon");
const sendFileName = document.getElementById("send-file-name");
const sendExtraCount = document.getElementById("send-extra-count");
const cancelSendBtn = document.getElementById("cancel-send-btn");
const pairingCodeEl = document.getElementById("pairing-code");
const copyCodeBtn = document.getElementById("copy-code-btn");
const qrContainer = document.getElementById("qrcode");
const sendProgressWrap = document.getElementById("send-progress-wrap");
const sendProgressText = document.getElementById("send-progress-text");
const sendSpeed = document.getElementById("send-speed");
const sendProgressFill = document.getElementById("send-progress-fill");
const sendBytes = document.getElementById("send-bytes");

// Files Popup elements
const filesModal = document.getElementById("files-modal");
const filesModalClose = document.getElementById("files-modal-close");
const filesModalList = document.getElementById("files-modal-list");

// QR Popup elements
const qrModal = document.getElementById("qr-modal");
const qrModalClose = document.getElementById("qr-modal-close");
const qrModalCode = document.getElementById("qr-modal-code");
const qrModalPairing = document.getElementById("qr-modal-pairing");

// Receive elements
const codeInput = document.getElementById("code-input");
const connectBtn = document.getElementById("connect-btn");
const receiveProgressWrap = document.getElementById("receive-progress-wrap");
const recvFileName = document.getElementById("recv-file-name");
const recvProgressText = document.getElementById("recv-progress-text");
const recvSpeed = document.getElementById("recv-speed");
const recvProgressFill = document.getElementById("recv-progress-fill");
const recvBytes = document.getElementById("recv-bytes");

// ===== STATE =====
let peer = null;
let selectedFiles = [];
let currentCode = null;
let currentShareUrl = null;
const previewUrls = new Map();

// ===== HELPERS =====
function formatBytes(bytes) {
  if (bytes === 0) return "0 B";
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${(bytes / Math.pow(k, i)).toFixed(2)} ${sizes[i]}`;
}

function generateCode() {
  return Math.floor(100000 + Math.random() * 900000).toString();
}

function getFileNameWithoutExtension(filename) {
  const lastDot = filename.lastIndexOf(".");
  if (lastDot <= 0) return filename;
  return filename.slice(0, lastDot);
}

function getShortFileLabel(filename) {
  const baseName = getFileNameWithoutExtension(filename).trim();
  const words = baseName.split(/[\s_-]+/).filter(Boolean);
  if (words.length <= 2) return baseName;
  return `${words.slice(0, 2).join(" ")}…`;
}

function toArrayBuffer(raw) {
  if (raw instanceof ArrayBuffer) return raw;
  if (ArrayBuffer.isView(raw)) {
    return raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
  }
  return null;
}

function encodeControlFrame(payload) {
  const jsonBytes = textEncoder.encode(JSON.stringify(payload));
  const out = new ArrayBuffer(8 + jsonBytes.byteLength);
  const view = new DataView(out);
  view.setUint32(0, CTRL_MAGIC, false);
  view.setUint32(4, jsonBytes.byteLength, false);
  new Uint8Array(out, 8).set(jsonBytes);
  return out;
}

function decodeControlFrame(buffer) {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < 8) return null;
  const view = new DataView(buffer);
  if (view.getUint32(0, false) !== CTRL_MAGIC) return null;
  const len = view.getUint32(4, false);
  if (buffer.byteLength < 8 + len) return null;
  try {
    return JSON.parse(textDecoder.decode(new Uint8Array(buffer, 8, len)));
  } catch {
    return null;
  }
}

function createPeerInstance(id) {
  const opts = {
    config: { iceServers: CONFIG.ICE_SERVERS },
  };
  return id ? new Peer(id, opts) : new Peer(opts);
}

function switchTab(tabName) {
  tabBtns.forEach((btn) =>
    btn.classList.toggle("active", btn.dataset.tab === tabName)
  );
  Object.keys(panels).forEach((key) =>
    panels[key].classList.toggle("active", key === tabName)
  );
}

function clearPreviewUrls() {
  previewUrls.forEach((url) => URL.revokeObjectURL(url));
  previewUrls.clear();
}

function getPreviewUrl(file) {
  const key = `${file.name}-${file.size}-${file.lastModified}`;
  if (!previewUrls.has(key)) {
    previewUrls.set(key, URL.createObjectURL(file));
  }
  return previewUrls.get(key);
}

function getFileTypeSvg(file) {
  const ext = (file.name.split(".").pop() || "").toLowerCase();
  const mime = (file.type || "").toLowerCase();

  if (mime.startsWith("video/") || ["mp4", "mov", "mkv", "avi", "webm"].includes(ext)) {
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="5" width="14" height="14" rx="2"/><path d="m17 10 4-2.5v9L17 14"/></svg>`;
  }
  if (mime.startsWith("audio/") || ["mp3", "wav", "flac", "ogg", "m4a"].includes(ext)) {
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>`;
  }
  if (mime === "application/pdf" || ext === "pdf") {
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M8 15h8"/></svg>`;
  }
  if (["zip", "rar", "7z", "tar", "gz"].includes(ext)) {
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M21 8v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8"/><path d="M2 4h20v4H2z"/><path d="M10 12h4"/></svg>`;
  }
  if (["js", "ts", "jsx", "tsx", "html", "css", "json", "py", "java", "c", "cpp", "go", "rs"].includes(ext)) {
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="m8 9-4 3 4 3"/><path d="m16 9 4 3-4 3"/><path d="m14 4-4 16"/></svg>`;
  }
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/></svg>`;
}

function buildFileIconElement(file) {
  const wrap = document.createElement("div");
  wrap.className = "file-icon";
  if (file.type && file.type.startsWith("image/")) {
    const img = document.createElement("img");
    img.src = getPreviewUrl(file);
    img.alt = file.name;
    wrap.appendChild(img);
  } else {
    wrap.innerHTML = getFileTypeSvg(file);
  }
  return wrap;
}

function syncSendFileBox() {
  if (selectedFiles.length === 0) return;

  const first = selectedFiles[0];
  sendFileIcon.innerHTML = "";
  const iconContent = buildFileIconElement(first).firstChild;
  if (iconContent) sendFileIcon.appendChild(iconContent.cloneNode(true));
  sendFileName.textContent = getShortFileLabel(first.name);
  sendFileName.title = selectedFiles.map((f) => getFileNameWithoutExtension(f.name)).join(", ");

  const extra = selectedFiles.length - 1;
  if (extra > 0) {
    sendExtraCount.textContent = `+${extra}`;
    sendExtraCount.classList.remove("hidden");
  } else {
    sendExtraCount.classList.add("hidden");
  }
}

// ===== FILES POPUP MODAL =====
function renderFilesModalList() {
  filesModalList.innerHTML = "";
  selectedFiles.forEach((file, index) => {
    const row = document.createElement("div");
    row.className = "file-row-item";

    const icon = buildFileIconElement(file);
    const nameBox = document.createElement("div");
    nameBox.className = "text-box";
    const nameEl = document.createElement("p");
    nameEl.className = "file-name";
    nameEl.textContent = getFileNameWithoutExtension(file.name);
    nameBox.appendChild(nameEl);

    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "file-row-remove";
    removeBtn.textContent = "Remove";
    removeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      selectedFiles.splice(index, 1);
      if (selectedFiles.length === 0) {
        closeFilesModal();
        resetSenderUI();
      } else {
        syncSendFileBox();
        renderFilesModalList();
      }
    });

    row.append(icon, nameBox, removeBtn);
    filesModalList.appendChild(row);
  });
}

function openFilesModal() {
  if (selectedFiles.length === 0) return;
  renderFilesModalList();
  filesModal.classList.remove("hidden");
}

function closeFilesModal() {
  filesModal.classList.add("hidden");
}

sendFileBox.addEventListener("click", openFilesModal);
sendFileBox.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    openFilesModal();
  }
});
filesModalClose.addEventListener("click", closeFilesModal);
filesModal.addEventListener("click", (e) => {
  if (e.target === filesModal) closeFilesModal();
});

// ===== QR POPUP MODAL =====
function openQrModal() {
  if (!currentShareUrl || !currentCode) return;
  qrModalCode.innerHTML = "";
  new QRCode(qrModalCode, {
    text: currentShareUrl,
    width: 240,
    height: 240,
  });
  qrModalPairing.textContent = currentCode;
  qrModal.classList.remove("hidden");
}

function closeQrModal() {
  qrModal.classList.add("hidden");
}

qrContainer.addEventListener("click", openQrModal);
qrContainer.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    openQrModal();
  }
});
qrModalClose.addEventListener("click", closeQrModal);
qrModal.addEventListener("click", (e) => {
  if (e.target === qrModal) closeQrModal();
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if (!filesModal.classList.contains("hidden")) closeFilesModal();
    if (!qrModal.classList.contains("hidden")) closeQrModal();
  }
});

// ===== TAB SWITCHING =====
tabBtns.forEach((btn) => {
  btn.addEventListener("click", () => switchTab(btn.dataset.tab));
});

// ===== SEND FLOW =====
dropZone.addEventListener("click", () => fileInput.click());

dropZone.addEventListener("dragover", (e) => {
  e.preventDefault();
  dropZone.classList.add("dragover");
});

dropZone.addEventListener("dragleave", () => {
  dropZone.classList.remove("dragover");
});

dropZone.addEventListener("drop", (e) => {
  e.preventDefault();
  dropZone.classList.remove("dragover");
  if (e.dataTransfer.files.length > 0) {
    handleFilesSelected(Array.from(e.dataTransfer.files));
  }
});

fileInput.addEventListener("change", () => {
  if (fileInput.files.length > 0) {
    handleFilesSelected(Array.from(fileInput.files));
  }
});

function resetSenderUI() {
  if (peer) {
    peer.destroy();
    peer = null;
  }
  clearPreviewUrls();
  selectedFiles = [];
  currentShareUrl = null;
  fileInput.value = "";
  closeFilesModal();
  closeQrModal();
  sendReady.classList.add("hidden");
  sendProgressWrap.classList.add("hidden");
  sendProgressFill.classList.remove("done");
  sendProgressFill.style.width = "0%";
  dropZone.classList.remove("hidden");
}

cancelSendBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  resetSenderUI();
});

copyCodeBtn.addEventListener("click", () => {
  if (!currentCode) return;
  navigator.clipboard.writeText(currentCode);
  copyCodeBtn.textContent = "Copied!";
  setTimeout(() => (copyCodeBtn.textContent = "Copy"), 1500);
});

function handleFilesSelected(files) {
  selectedFiles = files;
  syncSendFileBox();

  dropZone.classList.add("hidden");
  sendReady.classList.remove("hidden");
  sendProgressWrap.classList.add("hidden");
  sendProgressFill.classList.remove("done");
  sendProgressFill.style.width = "0%";

  initSenderPeer();
}

function initSenderPeer() {
  if (peer) peer.destroy();

  currentCode = generateCode();
  const peerId = CONFIG.PEER_PREFIX + currentCode;
  pairingCodeEl.textContent = currentCode;

  currentShareUrl = `${window.location.origin}${window.location.pathname}?code=${currentCode}`;
  qrContainer.innerHTML = "";
  new QRCode(qrContainer, {
    text: currentShareUrl,
    width: 148,
    height: 148,
  });

  peer = createPeerInstance(peerId);

  peer.on("connection", (conn) => {
    conn.on("open", () => {
      streamFilesQueue(conn, [...selectedFiles]);
    });
  });
}

function getRawChannel(conn) {
  const dc = conn && conn._dc;
  if (dc && typeof dc.send === "function") {
    dc.binaryType = "arraybuffer";
    dc.bufferedAmountLowThreshold = CONFIG.LOW_WATER_MARK;
    return dc;
  }
  return null;
}

function waitForDrain(dc) {
  return new Promise((resolve) => {
    if (!dc || dc.bufferedAmount <= CONFIG.LOW_WATER_MARK) return resolve();
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      dc.removeEventListener("bufferedamountlow", done);
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(done, 250);
    dc.addEventListener("bufferedamountlow", done);
  });
}

function sendControl(conn, dc, payload) {
  if (dc && dc.readyState === "open") {
    dc.send(encodeControlFrame(payload));
  } else {
    conn.send(payload);
  }
}

async function streamFilesQueue(conn, queue) {
  const dc = getRawChannel(conn);
  const totalBytesAll = queue.reduce((sum, f) => sum + f.size, 0);
  let sentBeforeCurrent = 0;
  const startTime = performance.now();
  let lastUiUpdate = 0;

  sendProgressWrap.classList.remove("hidden");

  for (let i = 0; i < queue.length; i++) {
    const file = queue[i];
    sendProgressText.textContent = `Sending ${i + 1}/${queue.length}...`;

    sendControl(conn, dc, {
      type: "meta",
      name: file.name,
      size: file.size,
      mime: file.type || "application/octet-stream",
    });

    let offset = 0;
    while (offset < file.size) {
      if (dc && dc.bufferedAmount >= CONFIG.HIGH_WATER_MARK) {
        await waitForDrain(dc);
      }

      const slice = file.slice(offset, offset + CONFIG.CHUNK_SIZE);
      const buffer = await slice.arrayBuffer();

      if (dc && dc.readyState === "open") {
        dc.send(buffer);
      } else {
        conn.send({ type: "chunk", data: buffer });
      }

      offset += buffer.byteLength;
      const now = performance.now();
      if (now - lastUiUpdate >= RECEIVE_CONFIG.PROGRESS_INTERVAL_MS || offset >= file.size) {
        lastUiUpdate = now;
        updateProgress(
          sentBeforeCurrent + offset,
          totalBytesAll,
          startTime,
          sendProgressFill,
          sendBytes,
          sendSpeed,
          sendProgressText,
          "Sent!"
        );
      }
    }

    if (dc && dc.bufferedAmount > 0) {
      await waitForDrain(dc);
    }
    sendControl(conn, dc, { type: "done" });
    sentBeforeCurrent += file.size;
  }

  if (dc && dc.bufferedAmount > 0) {
    await waitForDrain(dc);
  }
  sendControl(conn, dc, { type: "batch-done" });
  sendProgressFill.classList.add("done");
  sendProgressText.textContent = "Sent!";
}

// ===== RECEIVE FLOW =====
connectBtn.addEventListener("click", () => {
  const code = codeInput.value.trim();
  if (code.length !== 6) {
    codeInput.focus();
    return;
  }
  connectToSender(code);
});

function triggerBlobDownload(chunks, meta) {
  const blob = new Blob(chunks, { type: meta.mime || "application/octet-stream" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = meta.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function createFileSink(meta) {
  const canStreamToDisk =
    typeof window.showSaveFilePicker === "function" &&
    meta.size >= RECEIVE_CONFIG.STREAM_MIN_BYTES;

  const chunks = [];
  let coalescedBytes = 0;

  if (canStreamToDisk) {
    let writablePromise = null;
    let queue = Promise.resolve();

    const ensureWritable = () => {
      if (!writablePromise) {
        writablePromise = window
          .showSaveFilePicker({ suggestedName: meta.name })
          .then((handle) => handle.createWritable())
          .catch(() => null);
      }
      return writablePromise;
    };

    return {
      write(chunk) {
        chunks.push(chunk);
        coalescedBytes += chunk.byteLength;
        if (coalescedBytes < RECEIVE_CONFIG.COALESCE_BYTES) {
          return Promise.resolve();
        }
        const batch = chunks.splice(0, chunks.length);
        coalescedBytes = 0;
        queue = queue.then(async () => {
          const writable = await ensureWritable();
          if (writable) {
            await writable.write(new Blob(batch));
          } else {
            chunks.unshift(...batch);
          }
        });
        return queue;
      },
      async finish() {
        const remaining = chunks.splice(0, chunks.length);
        await queue;
        const writable = await writablePromise;
        if (writable) {
          if (remaining.length > 0) {
            await writable.write(new Blob(remaining));
          }
          await writable.close();
          return;
        }
        triggerBlobDownload(remaining, meta);
      },
      abort() {
        chunks.length = 0;
        if (writablePromise) {
          writablePromise.then((w) => w && w.abort && w.abort()).catch(() => {});
        }
      },
    };
  }

  return {
    write(chunk) {
      chunks.push(chunk);
      return Promise.resolve();
    },
    finish() {
      triggerBlobDownload(chunks, meta);
      chunks.length = 0;
      return Promise.resolve();
    },
    abort() {
      chunks.length = 0;
    },
  };
}

function connectToSender(code) {
  if (peer) peer.destroy();

  connectBtn.textContent = "Connecting...";
  connectBtn.disabled = true;
  peer = createPeerInstance();

  peer.on("open", () => {
    const conn = peer.connect(CONFIG.PEER_PREFIX + code, { reliable: true });
    let incomingMeta = null;
    let sink = null;
    let receivedBytes = 0;
    let startTime = 0;
    let lastUiUpdate = 0;
    let pendingChain = Promise.resolve();

    const flushProgress = (force = false) => {
      if (!incomingMeta) return;
      const now = performance.now();
      if (!force && now - lastUiUpdate < RECEIVE_CONFIG.PROGRESS_INTERVAL_MS) return;
      lastUiUpdate = now;
      updateProgress(
        receivedBytes,
        incomingMeta.size,
        startTime,
        recvProgressFill,
        recvBytes,
        recvSpeed,
        recvProgressText,
        "Downloaded!"
      );
    };

    const handleControl = (msg) => {
      if (!msg || typeof msg !== "object") return;

      if (msg.type === "meta") {
        incomingMeta = msg;
        sink = createFileSink(msg);
        receivedBytes = 0;
        startTime = performance.now();
        lastUiUpdate = 0;
        pendingChain = Promise.resolve();

        recvFileName.textContent = getShortFileLabel(msg.name);
        recvFileName.title = getFileNameWithoutExtension(msg.name);
        receiveProgressWrap.classList.remove("hidden");
        recvProgressFill.classList.remove("done");
        recvProgressText.textContent = "Receiving...";
      } else if (msg.type === "chunk" && msg.data) {
        const buf = toArrayBuffer(msg.data);
        if (!buf || !incomingMeta || !sink) return;
        receivedBytes += buf.byteLength;
        pendingChain = pendingChain.then(() => sink.write(buf));
        flushProgress(false);
      } else if (msg.type === "done" && incomingMeta && sink) {
        const currentSink = sink;
        incomingMeta = null;
        sink = null;
        pendingChain = pendingChain.then(async () => {
          flushProgress(true);
          await currentSink.finish();
        });
      } else if (msg.type === "batch-done") {
        pendingChain = pendingChain.then(() => {
          connectBtn.textContent = "Connect";
          connectBtn.disabled = false;
        });
      }
    };

    conn.on("open", () => {
      connectBtn.textContent = "Connected";
      const dc = getRawChannel(conn);
      if (dc) dc.binaryType = "arraybuffer";
    });

    conn.on("data", (msg) => {
      const buf = toArrayBuffer(msg);
      if (buf) {
        const ctrl = decodeControlFrame(buf);
        if (ctrl) {
          handleControl(ctrl);
          return;
        }
        if (!incomingMeta || !sink) return;
        receivedBytes += buf.byteLength;
        pendingChain = pendingChain.then(() => sink.write(buf));
        flushProgress(false);
        return;
      }

      handleControl(msg);
    });

    conn.on("close", () => {
      if (sink) sink.abort();
    });

    conn.on("error", () => {
      if (sink) sink.abort();
      connectBtn.textContent = "Retry";
      connectBtn.disabled = false;
    });
  });

  peer.on("error", () => {
    connectBtn.textContent = "Retry";
    connectBtn.disabled = false;
  });
}

function updateProgress(
  loaded,
  total,
  startTime,
  fillEl,
  bytesEl,
  speedEl,
  textEl,
  doneLabel
) {
  const percent = total > 0 ? Math.min(100, (loaded / total) * 100) : 100;
  fillEl.style.width = `${percent}%`;
  bytesEl.textContent = `${formatBytes(loaded)} / ${formatBytes(total)}`;

  const elapsedSec = (performance.now() - startTime) / 1000;
  const speed = elapsedSec > 0 ? loaded / elapsedSec : 0;
  speedEl.textContent = `${formatBytes(speed)}/s`;

  if (loaded >= total) {
    fillEl.classList.add("done");
    textEl.textContent = doneLabel;
  }
}

// ===== AUTO-CONNECT FROM QR URL (?code=123456) =====
window.addEventListener("DOMContentLoaded", () => {
  const params = new URLSearchParams(window.location.search);
  const autoCode = params.get("code");
  if (autoCode && autoCode.length === 6) {
    switchTab("receive");
    codeInput.value = autoCode;
    connectToSender(autoCode);
  }
});